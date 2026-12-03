import { useEffect, useState } from 'react';
import { AlertTriangle, ArrowLeft, Check, Copy, Download, ExternalLink, RefreshCw } from 'lucide-react';
import { api } from '../../api';
import { FILE_KIND_LABELS, FilePreviewBody, formatFileSize, formatFileTime, useProjectFilePreview } from '../ProjectFilePreview';

type Props = {
  projectId: string;
  path: string;
  onBack: () => void;
};

const isOffline = (message: string) => /节点不在线|那台电脑|离线|NODE_OFFLINE|503|Failed to fetch|NetworkError/i.test(message);

// 坞内预览：头部固定，正文只读复用 ProjectFilePreview；返回不卸载文件树。
export function RailPreview({ projectId, path, onBack }: Props) {
  const [version, setVersion] = useState(0);
  const { preview, loading, error } = useProjectFilePreview(projectId, path, version);
  const [slow, setSlow] = useState(false);
  const [copyState, setCopyState] = useState<'' | 'done' | 'fail'>('');

  useEffect(() => {
    setCopyState('');
    if (!loading) { setSlow(false); return; }
    const timer = window.setTimeout(() => setSlow(true), 150);
    return () => window.clearTimeout(timer);
  }, [loading, path]);

  const copyPath = async () => {
    try {
      await navigator.clipboard.writeText(path);
      setCopyState('done');
      window.setTimeout(() => setCopyState(''), 1600);
    } catch {
      setCopyState('fail');
    }
  };

  const rawUrl = api.workProjectFileUrl(projectId, path);
  const downloadUrl = api.workProjectFileUrl(projectId, path, true);
  const name = path.split(/[\\/]/).pop() || path;
  const offline = Boolean(error) && isOffline(error);

  return <section className="sa-rail-preview" aria-label="文件预览">
    <header className="sa-rail-preview-head">
      <button type="button" className="sa-rail-icon-button" aria-label="返回文件列表" title="返回文件列表" onClick={onBack}><ArrowLeft size={15} /></button>
      <div className="sa-rail-preview-title">
        <strong title={path}>{name}</strong>
        <span title={path}>{path}</span>
      </div>
      <div className="sa-rail-preview-actions">
        <button type="button" className="sa-rail-icon-button" aria-label={copyState === 'done' ? '已复制路径' : '复制路径'} title={copyState === 'fail' ? '复制失败' : '复制路径'} onClick={() => void copyPath()}>
          {copyState === 'done' ? <Check size={14} /> : <Copy size={14} />}
        </button>
        <a className="sa-rail-icon-button" href={rawUrl} target="_blank" rel="noreferrer" aria-label="在浏览器打开" title="在浏览器打开"><ExternalLink size={14} /></a>
        <a className="sa-rail-icon-button" href={downloadUrl} download aria-label="下载文件" title="下载文件"><Download size={14} /></a>
      </div>
    </header>
    {preview && <p className="sa-rail-preview-meta">
      {FILE_KIND_LABELS[preview.kind] || preview.kind} · {formatFileSize(preview.size)}{preview.modifiedAt ? ` · ${formatFileTime(preview.modifiedAt)}` : ''}{preview.truncated ? ' · 已截断' : ''}
    </p>}
    <div className="sa-rail-preview-body">
      {error
        ? <div className={`sa-rail-preview-state${offline ? ' is-offline' : ''}`} role="alert">
            <AlertTriangle size={22} />
            <strong>{offline ? '那台电脑不在线' : '预览失败'}</strong>
            <span>{error}</span>
            {offline
              ? <span className="sa-rail-preview-hint">在那台电脑上打开 Lagent 后，再回到这里重试。</span>
              : <button type="button" className="sa-rail-retry" onClick={() => setVersion(value => value + 1)}><RefreshCw size={13} />重试</button>}
          </div>
        : loading
          ? (slow ? <div className="sa-rail-skeleton" aria-label="正在读取文件">
              <span /><span /><span /><span />
            </div> : <div className="sa-rail-preview-blank" aria-busy="true" />)
          : preview
            ? <FilePreviewBody projectId={projectId} preview={preview} />
            : null}
    </div>
  </section>;
}
