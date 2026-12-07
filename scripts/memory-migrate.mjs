#!/usr/bin/env node
// 记忆层表结构的显式检查与回滚。
// 正常启动时 server/store.js 的 SCHEMA 会幂等建表；这个脚本用于上线前核对和停服后的清理。
// 用法：node scripts/memory-migrate.mjs [--verify|--down] [--db <path>]
import { DatabaseSync } from 'node:sqlite';
import { existsSync } from 'node:fs';
import path from 'node:path';

const argv = process.argv.slice(2);
const flag = name => argv.includes(name);
const option = (name, fallback = '') => {
  const index = argv.indexOf(name);
  if (index < 0) return fallback;
  const value = argv[index + 1];
  return value && !value.startsWith('--') ? value : fallback;
};

const TABLES = ['memory_notes', 'injected_snapshots', 'dream_runs'];
const INDEXES = ['memory_notes_project', 'memory_notes_hash', 'injected_snapshots_project', 'dream_runs_project'];
const COLUMNS = {
  memory_notes: ['last_approved_at', 'stale_checks'],
  injected_snapshots: ['pinned']
};
const defaultDb = process.env.LAGENT_DATA_DIR
  ? path.join(process.env.LAGENT_DATA_DIR, 'lagent.sqlite')
  : path.join('data', 'lagent.sqlite');
const dbPath = path.resolve(option('--db', defaultDb));

if (flag('--help') || flag('-h') || (!flag('--verify') && !flag('--down'))) {
  console.log('用法：node scripts/memory-migrate.mjs --verify|--down [--db <path>]');
  process.exit(flag('--help') || flag('-h') ? 0 : 2);
}
if (!existsSync(dbPath)) {
  console.error(`数据库不存在：${dbPath}`);
  process.exit(1);
}

const db = new DatabaseSync(dbPath);
try {
  if (flag('--down')) {
    // 必须先回退代码再执行，否则服务下次启动会被 SCHEMA 重新建表。
    for (const table of TABLES) db.exec(`DROP TABLE IF EXISTS ${table}`);
    console.log(`已删除记忆层表：${TABLES.join('、')}`);
  } else {
    const rows = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    const names = new Set(rows.map(row => row.name));
    const indexes = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='index'").all().map(row => row.name));
    const missingTables = TABLES.filter(table => !names.has(table));
    const missingIndexes = INDEXES.filter(index => !indexes.has(index));
    const missingColumns = [];
    for (const [table, columns] of Object.entries(COLUMNS)) {
      if (!names.has(table)) continue;
      const present = new Set(db.prepare(`PRAGMA table_info(${table})`).all().map(row => row.name));
      for (const column of columns) if (!present.has(column)) missingColumns.push(`${table}.${column}`);
    }
    if (missingTables.length || missingIndexes.length || missingColumns.length) {
      console.error(`缺少表：${missingTables.join('、') || '无'}`);
      console.error(`缺少索引：${missingIndexes.join('、') || '无'}`);
      console.error(`缺少列：${missingColumns.join('、') || '无'}`);
      process.exitCode = 1;
    } else {
      for (const table of TABLES) {
        const count = db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get().n;
        console.log(`${table}: ${count} 行`);
      }
      console.log('记忆层表结构完整');
    }
  }
} finally {
  db.close();
}
