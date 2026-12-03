import { useEffect, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import { ChevronRight, Lock, RefreshCw } from 'lucide-react';
import { api } from '../../api';
import type { WorkProjectFileEntry } from '../../superagent';
import { FileKindIcon, fileKindFromPath } from '../ProjectFilePreview';

type Props = {
  projectId: string;
  changedPaths: string[];
  selectedPath: string | null;
  onOpen: (path: string) => void;
};

const toPosix = (value: string) => value.replace(/\\/g, '/');
const parentDirs = (value: string) => {
  const dirs: string[] = [];
  const parts = toPosix(value).split('/').filter(Boolean);
  parts.pop();
  let current = '';
  for (const part of parts) {
    current = current ? `${current}/${part}` : part;
    dirs.push(current);
  }
  return dirs;
};

// 文件 tab：本轮产物 + worktree 文件树。目录懒加载，敏感文件只显示名称。
export function RailFiles({ projectId, changedPaths, selectedPath, onOpen }: Props) {
  const [tree, setTree] = useState<Record<string, WorkProjectFileEntry[]>>({});
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [loadingDir, setLoadingDir] = useState('');
  const [error, setError] = useState('');
  const [lockedNotice, setLockedNotice] = useState('');
  const [version, setVersion] = useState(0);

  const changed = useMemo(() => new Set(changedPaths.map(toPosix)), [changedPaths]);
  const changedDirs = useMemo(() => {
    const dirs = new Set<string>();
    for (const path of changedPaths) for (const dir of parentDirs(path)) dirs.add(dir);
    return dirs;
  }, [changedPaths]);

  useEffect(() => {
    let alive = true;
    setTree({});
    setExpanded(new Set());
    setError('');
    setLockedNotice('');
    setLoadingDir('');
    void api.workProjectFiles(projectId, '')
      .then(result => { if (alive) setTree({ '': result.entries }); })
      .catch((cause: Error) => { if (alive) { setTree({ '': [] }); setError(cause.message); } });
    return () => { alive = false; };
  }, [projectId, version]);

  const loadDir = async (dir: string) => {
    if (loadingDir === dir) return;
    setLoadingDir(dir);
    try {
      const result = await api.workProjectFiles(projectId, dir);
      setTree(current => ({ ...current, [dir]: result.entries }));
    } catch (cause) {
      setError((cause as Error).message);
      setTree(current => ({ ...current, [dir]: [] }));
    } finally {
      setLoadingDir(current => current === dir ? '' : current);
    }
  };

  const toggleDir = (entry: WorkProjectFileEntry) => {
    setExpanded(current => {
      const next = new Set(current);
      if (next.has(entry.path)) next.delete(entry.path);
      else next.add(entry.path);
      return next;
    });
    if (!tree[entry.path]) void loadDir(entry.path);
  };

  const openEntry = (entry: WorkProjectFileEntry) => {
    if (entry.type === 'dir') { toggleDir(entry); return; }
    if (entry.locked) {
      setLockedNotice(`这是敏感文件，不提供预览：${entry.path}`);
      return;
    }
    setLockedNotice('');
    onOpen(entry.path);
  };

  const renderTree = (dir: string, depth: number): ReactNode => (tree[dir] || []).map(entry => {
    const open = entry.type === 'dir' && expanded.has(entry.path);
    const isChanged = changed.has(toPosix(entry.path)) || (entry.type === 'dir' && changedDirs.has(toPosix(entry.path)));
    return <div className="sa-rail-branch" key={entry.path}>
      <button
        type="button"
        role="treeitem"
        aria-expanded={entry.type === 'dir' ? open : undefined}
        className={`sa-rail-file${selectedPath === entry.path ? ' is-active' : ''}${entry.locked ? ' is-locked' : ''}`}
        style={{ paddingLeft: `${8 + depth * 14}px` }}
        title={entry.locked ? `${entry.path}（敏感文件，不提供预览）` : entry.path}
        onClick={() => openEntry(entry)}
      >
        {entry.type === 'dir'
          ? <ChevronRight size={12} className={`pjf-caret${open ? ' is-open' : ''}`} />
          : <span className="pjf-caret-space" />}
        <span className={`pjf-icon kind-${entry.kind}`}><FileKindIcon kind={entry.kind} open={open} /></span>
        <span className="sa-rail-file-name">{entry.name}</span>
        {isChanged && <span className="sa-rail-changed-dot" title="本轮改动" />}
        {entry.locked && <Lock size={11} className="pjf-lock" />}
        {entry.type === 'dir' && loadingDir === entry.path && <span className="pjf-spinner" />}
      </button>
      {open && <div>
        {tree[entry.path]
          ? renderTree(entry.path, depth + 1)
          : <p className="sa-rail-tree-empty" style={{ paddingLeft: `${30 + depth * 14}px` }}>{loadingDir === entry.path ? '读取中…' : '空文件夹'}</p>}
      </div>}
    </div>;
  });

  const rootLoading = tree[''] === undefined;

  return <div className="sa-rail-files-root">
    <div className="sa-rail-files-scroll">
      {changedPaths.length > 0 && <section className="sa-rail-group" aria-label="本轮产物">
        <header className="sa-rail-group-head"><span>本轮产物</span><span className="sa-rail-group-count">{changedPaths.length}</span></header>
        {changedPaths.slice(0, 50).map(path => <button
          type="button"
          key={path}
          className={`sa-rail-file${selectedPath === path ? ' is-active' : ''}`}
          title={`预览 ${path}`}
          onClick={() => { setLockedNotice(''); onOpen(path); }}
        >
          <span className="pjf-caret-space" />
          <span className="pjf-icon"><FileKindIcon kind={fileKindFromPath(path)} /></span>
          <span className="sa-rail-file-name">{path}</span>
          <span className="sa-rail-changed-dot" />
        </button>)}
      </section>}

      <section className="sa-rail-group" aria-label="项目文件">
        <header className="sa-rail-group-head">
          <span>项目文件</span>
          <button type="button" className="sa-rail-icon-button" aria-label="刷新文件列表" title="刷新文件列表" onClick={() => setVersion(value => value + 1)}>
            <RefreshCw size={13} />
          </button>
        </header>
        {lockedNotice && <p className="sa-rail-notice" role="status">{lockedNotice}</p>}
        {error && <p className="sa-rail-error" role="alert">{error}</p>}
        <div role="tree" aria-label="项目文件树">
          {rootLoading
            ? <p className="sa-rail-tree-empty">正在读取项目文件…</p>
            : (tree[''] || []).length
              ? renderTree('', 0)
              : <p className="sa-rail-tree-empty">这个项目还没有文件。</p>}
        </div>
      </section>
    </div>
  </div>;
}
