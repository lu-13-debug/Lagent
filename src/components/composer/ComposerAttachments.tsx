import { AlertTriangle, Ban, FileArchive, FileText, Image as ImageIcon, Paperclip, RefreshCw, X } from 'lucide-react';
import type { AttachmentSource } from '../../attachments';
import { formatAttachmentSize } from '../../attachments';

export interface ComposerFile {
  key: string;
  file: File;
  name: string;
  size: number;
  mime: string;
  source: AttachmentSource;
  status: 'uploading' | 'ready' | 'failed' | 'canceled';
  progress: number;
  id?: string;
  kind?: string;
  executable?: boolean;
  error?: string;
  errorCode?: string;
  needsConfirm?: boolean;
  previewable?: boolean;
  projectId?: string;
}

const KIND_LABEL: Record<string, string> = {
  image: '图片', text: '文本', pdf: 'PDF', office: '文档', sheet: '表格', archive: '压缩包', binary: '文件'
};

const KindIcon = ({ kind }: { kind?: string }) => {
  if (kind === 'image') return <ImageIcon size={15} />;
  if (kind === 'archive') return <FileArchive size={15} />;
  return <FileText size={15} />;
};

/** 输入框上方的附件 chip：上传进度、失败重试、可执行文件二次确认与移除都在原位完成。 */
export function ComposerAttachments({ items, disabled, onRemove, onRetry, onConfirm, onCancel }: {
  items: ComposerFile[];
  disabled?: boolean;
  onRemove: (item: ComposerFile) => void;
  onRetry: (item: ComposerFile) => void;
  onConfirm: (item: ComposerFile) => void;
  onCancel: (item: ComposerFile) => void;
}) {
  if (!items.length) return null;
  return <ul className="sa-attachments" aria-label="附件">
    {items.map(item => {
      const ready = item.status === 'ready';
      const meta = item.status === 'uploading' ? `上传中 ${item.progress}%`
        : item.status === 'failed' ? item.error || '上传失败'
        : item.status === 'canceled' ? '已取消上传'
        : `${KIND_LABEL[item.kind || ''] || '文件'} · ${formatAttachmentSize(item.size)}${item.executable ? ' · 可执行文件（不会运行）' : ''}`;
      return <li key={item.key} className={`sa-attachment is-${item.status}${item.needsConfirm ? ' needs-confirm' : ''}`}>
        {ready && item.kind === 'image' && item.id && item.previewable
          ? <img className="sa-attachment-thumb" src={`/api/work/attachments/${encodeURIComponent(item.id)}/preview?thumb=1`} alt="" loading="lazy" />
          : <span className="sa-attachment-icon" aria-hidden="true">{item.status === 'failed' ? <AlertTriangle size={15} /> : <KindIcon kind={item.kind} />}</span>}
        <span className="sa-attachment-body">
          <span className="sa-attachment-name" title={item.name}>{item.name}</span>
          <span className="sa-attachment-meta">{meta}</span>
          {item.status === 'uploading' && <span className="sa-attachment-progress" role="progressbar" aria-valuenow={item.progress} aria-valuemin={0} aria-valuemax={100}><span style={{ width: `${item.progress}%` }} /></span>}
          {ready && item.kind === 'archive' && <span className="sa-attachment-meta">只读取目录，不解压</span>}
        </span>
        {item.status === 'failed' && (item.needsConfirm
          ? <button type="button" className="sa-attachment-action" disabled={disabled} onClick={() => onConfirm(item)}>确认上传</button>
          : <button type="button" className="sa-attachment-action" disabled={disabled} aria-label={`重试上传 ${item.name}`} title="重试上传" onClick={() => onRetry(item)}><RefreshCw size={13} /></button>)}
        {item.status === 'uploading'
          ? <button type="button" className="sa-attachment-remove" disabled={disabled} aria-label={`取消上传 ${item.name}`} title="取消上传" onClick={() => onCancel(item)}><Ban size={13} /></button>
          : <button type="button" className="sa-attachment-remove" disabled={disabled} aria-label={`移除 ${item.name}`} title="移除" onClick={() => onRemove(item)}><X size={13} /></button>}
      </li>;
    })}
  </ul>;
}

export function AttachmentDropOverlay({ active }: { active: boolean }) {
  if (!active) return null;
  return <div className="sa-attachment-drop" role="presentation">
    <Paperclip size={20} />
    <strong>松开添加附件</strong>
    <span>图片、文本、PDF、压缩包都可以；可执行文件需要二次确认</span>
  </div>;
}
