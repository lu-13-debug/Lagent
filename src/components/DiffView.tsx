import type { WorkDiff, WorkDiffFile } from '../superagent';

const FILE_STATUS: Record<string, string> = { added: '新增', deleted: '删除', renamed: '重命名', modified: '修改' };

function FileBlock({ file }: { file: WorkDiffFile }) {
  return <section className="ws-diff-file">
    <header className="ws-diff-file-head">
      <code title={file.oldPath && file.oldPath !== file.path ? `${file.oldPath} → ${file.path}` : file.path}>{file.path}</code>
      <span className="ws-diff-file-meta">
        <em className={`ws-diff-status is-${file.status}`}>{FILE_STATUS[file.status] || file.status}</em>
        {file.additions > 0 && <span className="ws-diff-add">+{file.additions}</span>}
        {file.deletions > 0 && <span className="ws-diff-del">-{file.deletions}</span>}
      </span>
    </header>
    {file.binary
      ? <p className="ws-diff-note">二进制文件，无法逐行显示。</p>
      : file.hunks.map((hunk, hunkIndex) => <div className="ws-diff-hunk" key={`${file.path}-${hunkIndex}`}>
        <div className="ws-diff-hunk-head">{hunk.header}</div>
        <table className="ws-diff-table">
          <tbody>
            {hunk.lines.map((line, lineIndex) => <tr key={lineIndex} className={`ws-diff-line is-${line.kind}`}>
              <td className="ws-diff-num">{line.oldLine ?? ''}</td>
              <td className="ws-diff-num">{line.newLine ?? ''}</td>
              <td className="ws-diff-mark">{line.kind === 'add' ? '+' : line.kind === 'del' ? '-' : ' '}</td>
              <td className="ws-diff-text"><span>{line.text || ' '}</span>{line.noNewline ? <em className="ws-diff-eof">（文件末尾无换行）</em> : null}</td>
            </tr>)}
          </tbody>
        </table>
      </div>)}
    {file.truncated && <p className="ws-diff-note">文件改动过长，仅显示前一部分。</p>}
  </section>;
}

export function DiffView({ diff, loading = false, error = '', emptyText = '没有改动。' }: {
  diff: WorkDiff | null;
  loading?: boolean;
  error?: string;
  emptyText?: string;
}) {
  if (loading) return <p className="pj-empty">正在读取 diff…</p>;
  if (error) return <p className="pj-empty pj-error">{error}</p>;
  if (!diff || !diff.files.length) return <p className="pj-empty">{emptyText}</p>;
  return <div className="ws-diff">
    <p className="ws-diff-summary">{diff.files.length} 个文件 · <span className="ws-diff-add">+{diff.additions}</span> <span className="ws-diff-del">-{diff.deletions}</span>{diff.truncated ? ' · 内容过长已截断' : ''}</p>
    {diff.files.map(file => <FileBlock key={file.path} file={file} />)}
  </div>;
}
