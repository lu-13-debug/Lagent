import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import os from 'node:os';

// 备份/恢复会直接替换 SQLite 文件，表结构必须在一个地方定义，恢复后重新初始化。
const SCHEMA = `PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS entities (kind TEXT NOT NULL, id TEXT NOT NULL, body TEXT NOT NULL, PRIMARY KEY(kind,id));
      CREATE TABLE IF NOT EXISTS config (key TEXT PRIMARY KEY, body TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS wallet (id INTEGER PRIMARY KEY CHECK(id=1), balance INTEGER NOT NULL, frozen INTEGER NOT NULL, spent INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS reservations (task_id TEXT PRIMARY KEY, state TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS transactions (id TEXT PRIMARY KEY, type TEXT NOT NULL, amount INTEGER NOT NULL, task_id TEXT, description TEXT NOT NULL, created_at TEXT NOT NULL);
      CREATE UNIQUE INDEX IF NOT EXISTS unique_task_transaction ON transactions(task_id,type) WHERE task_id IS NOT NULL;
      CREATE UNIQUE INDEX IF NOT EXISTS unique_task_request ON entities(json_extract(body,'$.clientRequestId'))
        WHERE kind='task' AND json_extract(body,'$.clientRequestId') IS NOT NULL;
      CREATE INDEX IF NOT EXISTS task_status ON entities(kind,json_extract(body,'$.status'));
      CREATE TABLE IF NOT EXISTS event_seq (id INTEGER PRIMARY KEY CHECK(id=1), value INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS run_event_seq ON entities(json_extract(body,'$.seq')) WHERE kind='run-event';
      CREATE INDEX IF NOT EXISTS run_event_thread ON entities(json_extract(body,'$.threadId'),json_extract(body,'$.seq')) WHERE kind='run-event';
      CREATE INDEX IF NOT EXISTS run_event_owner ON entities(json_extract(body,'$.ownerId'),json_extract(body,'$.seq')) WHERE kind='run-event';
      CREATE INDEX IF NOT EXISTS decision_events_scope ON entities(json_extract(body,'$.ownerId'),json_extract(body,'$.projectId'),json_extract(body,'$.kind'),json_extract(body,'$.createdAt')) WHERE kind='decision-event';
      INSERT OR IGNORE INTO event_seq VALUES(1,(SELECT COALESCE(MAX(json_extract(body,'$.seq')),0) FROM entities WHERE kind='run-event'));
      CREATE TABLE IF NOT EXISTS memory_notes (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        scope TEXT NOT NULL DEFAULT 'project',
        scope_key TEXT NOT NULL DEFAULT '',
        kind TEXT NOT NULL,
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        provenance_run_id TEXT NOT NULL,
        provenance_thread_id TEXT,
        provenance_event_from INTEGER NOT NULL,
        provenance_event_to INTEGER NOT NULL,
        artifact_ids TEXT NOT NULL DEFAULT '[]',
        confidence REAL NOT NULL DEFAULT 0.8,
        source_trust TEXT NOT NULL DEFAULT 'internal',
        status TEXT NOT NULL DEFAULT 'candidate',
        valid_from TEXT,
        valid_to TEXT,
        last_verified_at TEXT,
        last_approved_at TEXT,
        stale_checks INTEGER NOT NULL DEFAULT 0,
        supersedes_id TEXT,
        content_hash TEXT NOT NULL,
        owner TEXT NOT NULL DEFAULT 'local',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS memory_notes_project ON memory_notes(project_id,status,updated_at);
      CREATE INDEX IF NOT EXISTS memory_notes_hash ON memory_notes(project_id,content_hash);
      CREATE TABLE IF NOT EXISTS injected_snapshots (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        compiled_at TEXT NOT NULL,
        note_ids TEXT NOT NULL,
        page_ids TEXT NOT NULL DEFAULT '[]',
        bytes INTEGER NOT NULL,
        hash TEXT NOT NULL,
        previous_snapshot_id TEXT,
        pinned INTEGER NOT NULL DEFAULT 0,
        content TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS injected_snapshots_project ON injected_snapshots(project_id,compiled_at);
      CREATE TABLE IF NOT EXISTS dream_runs (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        trigger TEXT NOT NULL,
        input_note_ids TEXT NOT NULL DEFAULT '[]',
        token_cost INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL,
        diff_path TEXT,
        report_json TEXT,
        started_at TEXT NOT NULL,
        ended_at TEXT
      );
      CREATE INDEX IF NOT EXISTS dream_runs_project ON dream_runs(project_id,started_at);
      CREATE TABLE IF NOT EXISTS memory_pages (
        id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        owner TEXT NOT NULL DEFAULT 'local',
        title TEXT NOT NULL,
        body TEXT NOT NULL,
        links_json TEXT NOT NULL DEFAULT '[]',
        note_ids_json TEXT NOT NULL DEFAULT '[]',
        writer TEXT NOT NULL,
        version INTEGER NOT NULL DEFAULT 1,
        content_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE UNIQUE INDEX IF NOT EXISTS memory_pages_title ON memory_pages(project_id,owner,title);
      CREATE INDEX IF NOT EXISTS memory_pages_project ON memory_pages(project_id,updated_at);`;

export function assertId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id)) {
    const error = new Error('无效的资源 ID'); error.status = 400; throw error;
  }
}

// 记忆层在 2.2 之后补过列；旧库不会重新执行 CREATE TABLE，只能在这里幂等补列。
function ensureMemoryColumns(db) {
  const columnsOf = table => new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
  const add = (table, name, ddl) => {
    if (!columnsOf(table).has(name)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${name} ${ddl}`);
  };
  add('memory_notes', 'last_approved_at', 'TEXT');
  add('memory_notes', 'stale_checks', 'INTEGER NOT NULL DEFAULT 0');
  add('memory_notes', 'source_trust', "TEXT NOT NULL DEFAULT 'internal'");
  add('memory_notes', 'scope_key', "TEXT NOT NULL DEFAULT ''");
  add('injected_snapshots', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
  add('dream_runs', 'report_json', 'TEXT');
}

export class Store {
  constructor(dataDir) {
    this.listeners = new Set(); this.inTransaction = false; this.pendingChange = false; this.version = 0;
    // User supplied resource IDs are SQL parameters; never used to form filesystem paths.
    const root = path.resolve(dataDir);
    mkdirSync(root, { recursive: true });
    this.dbPath = path.join(root, 'lagent.sqlite');
    this.db = new DatabaseSync(this.dbPath);
    this.db.exec(SCHEMA);
    ensureMemoryColumns(this.db);
    if (!this.db.prepare('SELECT 1 FROM wallet').get()) this.atomic(() => {
      this.db.prepare('INSERT INTO wallet VALUES(1,500,0,0)').run();
      this.transaction('grant', 500, undefined, '本地试用额度赠送');
    });
  }
  atomic(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    this.inTransaction = true; this.pendingChange = false;
    try {
      const result = fn(); this.db.exec('COMMIT'); this.inTransaction = false;
      const changed = this.pendingChange; this.pendingChange = false; if (changed) this.changed();
      return result;
    }
    catch (error) { this.db.exec('ROLLBACK'); this.inTransaction = false; this.pendingChange = false; throw error; }
  }
  subscribe(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }
  changed() {
    if (this.inTransaction) { this.pendingChange = true; return; }
    this.version++;
    for (const listener of this.listeners) { try { listener(this.version); } catch { /* A disconnected observer must not roll back committed work. */ } }
  }
  get(kind, id) { assertId(id); const row = this.db.prepare('SELECT body FROM entities WHERE kind=? AND id=?').get(kind, id); return row ? JSON.parse(row.body) : null; }
  list(kind) { return this.db.prepare('SELECT body FROM entities WHERE kind=? ORDER BY rowid DESC').all(kind).map(x => JSON.parse(x.body)); }
  // 只要最新一页时别把整类数据的正文都反序列化。
  listRecent(kind, limit = 30, offset = 0) {
    const size = Number.isSafeInteger(limit) && limit > 0 ? Math.min(limit, 500) : 30;
    const skip = Number.isSafeInteger(offset) && offset > 0 ? offset : 0;
    return this.db.prepare('SELECT body FROM entities WHERE kind=? ORDER BY rowid DESC LIMIT ? OFFSET ?')
      .all(kind, size, skip).map(row => JSON.parse(row.body));
  }
  put(kind, value) { assertId(value.id); this.db.prepare('INSERT INTO entities(kind,id,body) VALUES(?,?,?) ON CONFLICT(kind,id) DO UPDATE SET body=excluded.body').run(kind, value.id, JSON.stringify(value)); if (kind === 'task') this.changed(); return value; }
  delete(kind, id) { assertId(id); this.db.prepare('DELETE FROM entities WHERE kind=? AND id=?').run(kind, id); if (kind === 'task') this.changed(); }
  // 只保留最新 keep 条。清理日志类数据时不必把每条 body 都 JSON.parse 一遍。
  prune(kind, keep) {
    const limit = Number.isSafeInteger(keep) && keep > 0 ? keep : 0;
    if (!limit) return 0;
    return this.db.prepare('DELETE FROM entities WHERE kind=? AND rowid NOT IN (SELECT rowid FROM entities WHERE kind=? ORDER BY rowid DESC LIMIT ?)')
      .run(kind, kind, limit).changes;
  }
  // 按 body 顶层字段过滤。字段名只允许标识符，取值走参数绑定。
  listWhere(kind, field, values) {
    if (typeof field !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(field)) throw new Error('无效的字段名');
    const list = [...new Set((Array.isArray(values) ? values : [values]).filter(value => typeof value === 'string' || typeof value === 'number'))];
    if (!list.length) return [];
    // SQLite 的绑定参数数量有上限（旧版本 999），大列表分批查，再按插入顺序合并。
    const rows = [];
    for (let index = 0; index < list.length; index += 500) {
      const chunk = list.slice(index, index + 500);
      const holes = chunk.map(() => '?').join(',');
      rows.push(...this.db.prepare(`SELECT rowid AS _rowid, body FROM entities WHERE kind=? AND json_extract(body, ?) IN (${holes}) ORDER BY rowid DESC`)
        .all(kind, `$.${field}`, ...chunk));
    }
    return rows.sort((left, right) => right._rowid - left._rowid).map(row => JSON.parse(row.body));
  }
  monitorTasks(limit = 100) {
    // Drop large payloads in SQLite before allocating any JS report/message objects.
    return this.db.prepare(`SELECT json_remove(body,'$.report','$.messages','$.events','$.goal','$._analysis') AS body FROM entities
      WHERE kind='task' AND id IN
        (SELECT id FROM (SELECT id FROM entities WHERE kind='task' ORDER BY rowid DESC LIMIT ?)
          UNION SELECT id FROM entities WHERE kind='task' AND json_extract(body,'$.status') IN ('running','awaiting_approval'))
      ORDER BY rowid DESC`).all(limit).map(row => JSON.parse(row.body));
  }
  taskByRequestId(id) { const row = this.db.prepare("SELECT body FROM entities WHERE kind='task' AND json_extract(body,'$.clientRequestId')=? LIMIT 1").get(id); return row ? JSON.parse(row.body) : null; }
  // 并发/忙碌判定只关心状态：走 SQL 计数，避免把历史任务的完整报告全部 JSON.parse 一遍。
  busyTaskCount() { return this.db.prepare("SELECT COUNT(*) AS n FROM entities WHERE kind='task' AND json_extract(body,'$.status') IN ('running','awaiting_approval')").get().n; }
  config(key, value) {
    if (value === undefined) { const row = this.db.prepare('SELECT body FROM config WHERE key=?').get(key); return row ? JSON.parse(row.body) : null; }
    this.db.prepare('INSERT INTO config VALUES(?,?) ON CONFLICT(key) DO UPDATE SET body=excluded.body').run(key, JSON.stringify(value));
    return value;
  }
  wallet() { const row = this.db.prepare('SELECT balance,frozen,spent FROM wallet WHERE id=1').get(); return { ...row }; }
  walletVersion() { return this.db.prepare('SELECT COALESCE(MAX(rowid),0) AS version FROM transactions').get().version; }
  walletSnapshot() {
    // One SQLite read snapshot binds the counters to the latest committed ledger entry.
    const { walletVersion, ...wallet } = this.db.prepare(`SELECT balance,frozen,spent,
      (SELECT COALESCE(MAX(rowid),0) FROM transactions) AS walletVersion FROM wallet WHERE id=1`).get();
    return { wallet, walletVersion };
  }
  transactions() { return this.db.prepare('SELECT * FROM transactions ORDER BY rowid DESC').all().map(x => ({ id: x.id, type: x.type, amount: x.amount, ...(x.task_id ? { taskId: x.task_id } : {}), description: x.description, createdAt: x.created_at })); }
  transaction(type, amount, taskId, description) { this.db.prepare('INSERT INTO transactions VALUES(?,?,?,?,?,?)').run(randomUUID(), type, amount, taskId || null, description, new Date().toISOString()); }
  createTask(task) {
    return this.atomic(() => {
      if (task.clientRequestId) {
        const previous = this.taskByRequestId(task.clientRequestId);
        if (previous) {
          if (previous._requestFingerprint !== task._requestFingerprint) throw Object.assign(new Error('此请求编号已用于不同输入，请使用新的 clientRequestId'), { status: 409 });
          return previous;
        }
      }
      const updated = this.db.prepare('UPDATE wallet SET balance=balance-20,frozen=frozen+20 WHERE id=1 AND balance>=20').run();
      if (!updated.changes) { const error = new Error('可用试用额度不足，每次任务需要 20 额度'); error.status = 402; throw error; }
      this.db.prepare('INSERT INTO reservations VALUES(?,?)').run(task.id, 'frozen');
      this.transaction('freeze', 20, task.id, '分析任务冻结 20 试用额度');
      this.put('task', task); return task;
    });
  }
  finish(task, success) {
    return this.atomic(() => {
      const reservation = this.db.prepare('SELECT state FROM reservations WHERE task_id=?').get(task.id);
      if (reservation?.state === 'frozen') {
        this.db.prepare('UPDATE reservations SET state=? WHERE task_id=?').run(success ? 'settled' : 'released', task.id);
        if (success) this.db.prepare('UPDATE wallet SET frozen=frozen-20,spent=spent+20 WHERE id=1').run();
        else this.db.prepare('UPDATE wallet SET frozen=frozen-20,balance=balance+20 WHERE id=1').run();
        this.transaction(success ? 'settle' : 'release', 20, task.id, success ? '任务成功，结算 20 试用额度' : '任务未完成，释放 20 试用额度');
      }
      this.put('task', task); return task;
    });
  }
  // 一致性快照：VACUUM INTO 会生成一个已提交的 SQLite 文件，不包含 WAL 里的半截事务。
  exportDatabase() {
    const target = path.join(os.tmpdir(), `lagent-backup-${randomUUID()}.sqlite`);
    try {
      this.db.exec(`VACUUM INTO '${target.replace(/'/g, "''")}'`);
      return readFileSync(target);
    } finally {
      try { if (existsSync(target)) unlinkSync(target); } catch { /* 临时文件清理失败不影响备份结果。 */ }
    }
  }

  // 恢复时先验证文件确实是 Lagent 的 SQLite，再替换当前库；替换后重新建表，兼容旧备份缺列的情况。
  replaceDatabase(bytes) {
    if (!Buffer.isBuffer(bytes) || bytes.length < 100 || bytes.subarray(0, 16).toString('utf8') !== 'SQLite format 3\0') {
      throw Object.assign(new Error('备份文件不是有效的 SQLite 数据库'), { status: 400 });
    }
    const temp = path.join(os.tmpdir(), `lagent-restore-${randomUUID()}.sqlite`);
    try {
      writeFileSync(temp, bytes);
      const probe = new DatabaseSync(temp);
      try {
        probe.prepare('SELECT COUNT(*) AS n FROM entities').get();
        probe.prepare('SELECT COUNT(*) AS n FROM config').get();
      } finally { probe.close(); }
      this.db.close();
      try { rmSync(`${this.dbPath}-wal`, { force: true }); rmSync(`${this.dbPath}-shm`, { force: true }); } catch { /* 旧 WAL 可以忽略。 */ }
      copyFileSync(temp, this.dbPath);
      this.db = new DatabaseSync(this.dbPath);
      this.db.exec(SCHEMA);
      ensureMemoryColumns(this.db);
      this.inTransaction = false; this.pendingChange = false;
      this.changed();
      return { ok: true };
    } finally {
      try { if (existsSync(temp)) unlinkSync(temp); } catch { /* 临时文件清理失败不影响恢复结果。 */ }
    }
  }

  stats() {
    const kinds = {};
    for (const row of this.db.prepare('SELECT kind, COUNT(*) AS n FROM entities GROUP BY kind ORDER BY kind').all()) kinds[row.kind] = row.n;
    const configKeys = this.db.prepare('SELECT key FROM config ORDER BY key').all().map(row => row.key);
    let bytes = 0;
    try { bytes = statSync(this.dbPath).size; } catch { /* 文件统计失败时返回 0。 */ }
    return { kinds, configKeys, bytes, dbPath: path.basename(this.dbPath) };
  }

  close() { this.listeners.clear(); this.db.close(); }
}
