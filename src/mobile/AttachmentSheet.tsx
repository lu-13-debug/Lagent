import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, Camera, ChevronLeft, ChevronRight, FileText, Image as ImageIcon, Loader2, Paperclip, RefreshCw, Trash2, X } from 'lucide-react';
import { formatAttachmentSize, newAttachmentTaskId, validateAttachmentFile } from '../attachments';
import type { WorkAttachment } from '../superagent';
import { MOBILE_ATTACHMENT_MAX, moveAttachment, type MobileAttachmentDraft, type MobileAttachmentSource } from './attachment-model';

export { MOBILE_ATTACHMENT_MAX, attachmentsMatchProject } from './attachment-model';
export type { MobileAttachmentDraft, MobileAttachmentSource } from './attachment-model';

const isImage = (item: MobileAttachmentDraft) => item.mime.startsWith('image/') || item.kind === 'image';
const statusText = (item: MobileAttachmentDraft) => {
  if (item.status === 'uploading') return `上传中 ${item.progress}%`;
  if (item.status === 'queued') return item.error || '等待联网';
  if (item.status === 'failed') return item.needsConfirm ? '可执行文件，需要确认' : item.error || '上传失败';
  return `${isImage(item) ? '图片' : '文件'} · ${formatAttachmentSize(item.size)}`;
};

// 后端只收附件 id，本地路径不上传；图片预览用 object URL，离开时统一释放。
function uploadMobileAttachment(draft: MobileAttachmentDraft, token: string, xhr: XMLHttpRequest) {
  xhr.open('POST', '/api/mobile/attachments');
  xhr.setRequestHeader('Content-Type', 'application/octet-stream');
  xhr.setRequestHeader('Authorization', `Bearer ${token}`);
  xhr.setRequestHeader('X-Attachment-Name', encodeURIComponent(draft.name));
  xhr.setRequestHeader('X-Attachment-Mime', draft.mime || 'application/octet-stream');
  xhr.setRequestHeader('X-Attachment-Task', draft.taskId);
  xhr.setRequestHeader('X-Attachment-Project', draft.projectId || '');
  xhr.setRequestHeader('X-Attachment-Source', draft.source === 'camera' ? 'camera' : draft.source === 'album' ? 'album' : 'picker');
}

export function useMobileAttachments({ token, projectId, onToast }: {
  token: string;
  projectId: string;
  onToast: (message: string) => void;
}) {
  const [items, setItems] = useState<MobileAttachmentDraft[]>([]);
  const itemsRef = useRef(items);
  const uploads = useRef<Record<string, XMLHttpRequest>>({});
  const taskId = useRef(newAttachmentTaskId());
  useEffect(() => { itemsRef.current = items; }, [items]);

  const patch = useCallback((key: string, next: Partial<MobileAttachmentDraft>) => {
    setItems(previous => previous.map(item => item.key === key ? { ...item, ...next } : item));
  }, []);

  const start = useCallback((draft: MobileAttachmentDraft, confirmExecutable = false) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      patch(draft.key, { status: 'queued', progress: 0, error: '离线，联网后自动上传' });
      return;
    }
    const xhr = new XMLHttpRequest();
    uploads.current[draft.key]?.abort();
    uploads.current[draft.key] = xhr;
    patch(draft.key, { status: 'uploading', progress: 0, error: undefined, needsConfirm: false });
    uploadMobileAttachment(draft, token, xhr);
    if (confirmExecutable) xhr.setRequestHeader('X-Attachment-Confirm', '1');
    xhr.upload.onprogress = event => {
      if (!event.lengthComputable || uploads.current[draft.key] !== xhr) return;
      patch(draft.key, { progress: Math.min(99, Math.round(event.loaded / event.total * 100)) });
    };
    xhr.onload = () => {
      if (uploads.current[draft.key] !== xhr) return;
      delete uploads.current[draft.key];
      let body: { attachment?: WorkAttachment; error?: string; code?: string } = {};
      try { body = JSON.parse(xhr.responseText || '{}'); } catch { /* 非 JSON 响应按失败处理。 */ }
      if (xhr.status >= 200 && xhr.status < 300 && body.attachment) {
        patch(draft.key, { status: 'ready', progress: 100, id: body.attachment.id, kind: body.attachment.kind, error: undefined });
        return;
      }
      patch(draft.key, {
        status: 'failed', progress: 0, error: body.error || `上传失败（${xhr.status}）`,
        needsConfirm: body.code === 'ATTACHMENT_EXECUTABLE_CONFIRM'
      });
    };
    xhr.onerror = () => {
      if (uploads.current[draft.key] !== xhr) return;
      delete uploads.current[draft.key];
      patch(draft.key, { status: 'queued', progress: 0, error: '网络中断，联网后自动重试' });
    };
    xhr.onabort = () => {
      if (uploads.current[draft.key] !== xhr) return;
      delete uploads.current[draft.key];
      patch(draft.key, { status: 'failed', progress: 0, error: '已取消上传' });
    };
    xhr.send(draft.file);
  }, [patch, token]);

  const addFiles = useCallback((files: File[], source: MobileAttachmentSource) => {
    if (!files.length) return;
    const existing = itemsRef.current;
    const room = MOBILE_ATTACHMENT_MAX - existing.length;
    if (room <= 0) { onToast(`一次最多 ${MOBILE_ATTACHMENT_MAX} 个附件`); return; }
    if (files.length > room) onToast(`一次最多 ${MOBILE_ATTACHMENT_MAX} 个附件，已忽略多出的 ${files.length - room} 个`);
    const drafts: MobileAttachmentDraft[] = [];
    for (const original of files.slice(0, room)) {
      // 部分相机/微信 WebView 不给文件名，补一个可读名字再走统一校验。
      const file = original.name ? original : new File([original], original.type.startsWith('image/') ? '拍照.png' : '附件', { type: original.type || 'application/octet-stream' });
      const invalid = validateAttachmentFile(file);
      if (invalid) { onToast(invalid); continue; }
      drafts.push({
        key: `${taskId.current}:${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
        file, name: file.name, size: file.size, mime: file.type || 'application/octet-stream',
        source, status: 'queued', progress: 0, projectId, taskId: taskId.current,
        ...(file.type.startsWith('image/') && !/\.hei[cf]$/i.test(file.name) && !/hei[cf]/i.test(file.type) ? { previewUrl: URL.createObjectURL(file) } : {})
      });
    }
    if (!drafts.length) return;
    setItems(previous => [...previous, ...drafts]);
    for (const draft of drafts) start(draft);
  }, [onToast, projectId, start]);

  const retry = useCallback((key: string, confirmExecutable = false) => {
    const draft = itemsRef.current.find(item => item.key === key);
    if (draft) start(draft, confirmExecutable);
  }, [start]);

  const remove = useCallback((key: string) => {
    uploads.current[key]?.abort();
    delete uploads.current[key];
    setItems(previous => {
      const found = previous.find(item => item.key === key);
      if (found?.previewUrl) URL.revokeObjectURL(found.previewUrl);
      return previous.filter(item => item.key !== key);
    });
    const found = itemsRef.current.find(item => item.key === key);
    if (found?.id) {
      void fetch(`/api/mobile/attachments/${encodeURIComponent(found.id)}`, {
        method: 'DELETE', headers: { Authorization: `Bearer ${token}` }
      }).catch(() => undefined);
    }
  }, [token]);

  // 取消即移除：中止请求、释放预览并删掉本地条目，失败仍可重试。
  const cancel = useCallback((key: string) => remove(key), [remove]);

  const move = useCallback((key: string, delta: number) => {
    setItems(previous => moveAttachment(previous, key, delta));
  }, []);

  const clear = useCallback(() => {
    for (const xhr of Object.values(uploads.current)) xhr.abort();
    uploads.current = {};
    setItems(previous => {
      for (const item of previous) if (item.previewUrl) URL.revokeObjectURL(item.previewUrl);
      return [];
    });
    taskId.current = newAttachmentTaskId();
  }, []);

  // 网络恢复：排队中的附件自动续传；离开页面时中止未完成请求，避免悬挂。
  useEffect(() => {
    const onOnline = () => {
      for (const item of itemsRef.current) if (item.status === 'queued') start(item);
    };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [start]);
  useEffect(() => () => { for (const xhr of Object.values(uploads.current)) xhr.abort(); }, []);

  const readyIds = useMemo(() => items.filter(item => item.status === 'ready' && item.id).map(item => item.id!), [items]);
  const pendingCount = useMemo(() => items.filter(item => item.status !== 'ready').length, [items]);
  return { items, readyIds, pendingCount, addFiles, cancel, retry, remove, move, clear };
}

export function MobileAttachmentStrip({ items, onOpen }: { items: MobileAttachmentDraft[]; onOpen: () => void }) {
  if (!items.length) return null;
  const ready = items.filter(item => item.status === 'ready').length;
  return <button type="button" className="mob-attach-strip" onClick={onOpen} aria-label={`已添加 ${items.length} 个附件，${ready} 个已就绪`}>
    {items.map(item => <span key={item.key} className={`mob-attach-mini is-${item.status}`}>
      {item.previewUrl ? <img src={item.previewUrl} alt="" /> : <FileText size={14} />}
      {item.status === 'uploading' && <i className="mob-attach-mini-progress" style={{ width: `${item.progress}%` }} />}
      {item.status === 'failed' && <AlertTriangle size={10} className="mob-attach-mini-alert" />}
    </span>)}
    <span className="mob-attach-strip-meta">{ready}/{items.length}</span>
    <Paperclip size={13} />
  </button>;
}

export function AttachmentSheet({ open, items, onAdd, onRemove, onRetry, onCancel, onMove, onConfirm, onClose }: {
  open: boolean;
  items: MobileAttachmentDraft[];
  onAdd: (files: File[], source: MobileAttachmentSource) => void;
  onRemove: (key: string) => void;
  onRetry: (key: string) => void;
  onCancel: (key: string) => void;
  onMove: (key: string, delta: number) => void;
  onConfirm: (key: string) => void;
  onClose: () => void;
}) {
  const [previewKey, setPreviewKey] = useState('');
  const layerRef = useRef<HTMLDivElement>(null);
  const previousFocus = useRef<Element | null>(null);
  useEffect(() => { if (!open) setPreviewKey(''); }, [open]);
  useEffect(() => {
    if (!open) return;
    previousFocus.current = typeof document === 'undefined' ? null : document.activeElement;
    const frame = requestAnimationFrame(() => {
      layerRef.current?.querySelector<HTMLElement>('.mob-attach-sheet .mob-icon')?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      const previous = previousFocus.current;
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, [open]);
  useEffect(() => {
    if (!previewKey) return;
    requestAnimationFrame(() => document.querySelector<HTMLElement>('.mob-attach-preview-close')?.focus());
  }, [previewKey]);
  // Esc 先关预览，再关面板；焦点回到打开它的按钮。
  useEffect(() => {
    if (!open) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      if (previewKey) setPreviewKey('');
      else onClose();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [open, previewKey, onClose]);
  if (!open) return null;
  const preview = items.find(item => item.key === previewKey);
  const previewIndex = preview ? items.findIndex(item => item.key === preview.key) : -1;
  const offline = typeof navigator !== 'undefined' && navigator.onLine === false;
  const wechat = typeof navigator !== 'undefined' && /MicroMessenger/i.test(navigator.userAgent);
  const pick = (event: React.ChangeEvent<HTMLInputElement>, source: MobileAttachmentSource) => {
    const files = Array.from(event.target.files || []);
    // iOS 选择同一张照片不会触发 change，读完后立刻清空，下次仍能选中。
    event.target.value = '';
    if (files.length) onAdd(files, source);
  };
  return <div className="mob-sheet-layer" role="dialog" aria-modal="true" aria-label="附件" ref={layerRef}>
    <button type="button" className="mob-sheet-backdrop" aria-label="关闭附件" onClick={onClose} />
    <div className="mob-sheet mob-attach-sheet">
      <header className="mob-sheet-head">
        <div><strong>附件</strong><span>{items.length}/{MOBILE_ATTACHMENT_MAX} · 图片自动压缩预览，保留原图</span></div>
        <button type="button" className="mob-icon" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="mob-sheet-body">
        {offline && <p className="mob-attach-note"><AlertTriangle size={13} />当前离线，文件会先排队，联网后自动上传。</p>}
        {wechat && <p className="mob-attach-note">微信内无法调用相机时，点右上角「…」→ 在浏览器打开。</p>}
        <div className="mob-attach-sources">
          <label className="mob-attach-source">
            <Camera size={18} /><span>拍照</span>
            <input type="file" accept="image/*" capture="environment" onClick={event => { event.currentTarget.value = ''; }} onChange={event => pick(event, 'camera')} />
          </label>
          <label className="mob-attach-source">
            <ImageIcon size={18} /><span>相册</span>
            <input type="file" accept="image/*" multiple onClick={event => { event.currentTarget.value = ''; }} onChange={event => pick(event, 'album')} />
          </label>
          <label className="mob-attach-source">
            <FileText size={18} /><span>文件</span>
            <input type="file" multiple onClick={event => { event.currentTarget.value = ''; }} onChange={event => pick(event, 'file')} />
          </label>
        </div>
        {!items.length && <p className="mob-attach-empty">还没有附件。最多 {MOBILE_ATTACHMENT_MAX} 个，单个不超过 100 MB。</p>}
        <div className="mob-attach-grid">
          {items.map(item => <div key={item.key} className={`mob-attach-cell is-${item.status}`}>
            <button type="button" className="mob-attach-open" aria-label={`预览 ${item.name}`} onClick={() => setPreviewKey(item.key)}>
              {item.previewUrl ? <img src={item.previewUrl} alt="" /> : <FileText size={22} />}
              {item.status === 'uploading' && <span className="mob-attach-spin"><Loader2 size={16} className="mob-spin" /><small>{item.progress}%</small></span>}
              {item.status === 'queued' && <span className="mob-attach-badge">等待联网</span>}
              {item.status === 'failed' && <span className="mob-attach-badge is-error">{item.needsConfirm ? '待确认' : '失败'}</span>}
            </button>
            <span className="mob-attach-name" title={item.name}>{item.name}</span>
            <span className="mob-attach-meta">{statusText(item)}</span>
            <div className="mob-attach-actions">
              {item.status === 'uploading' && <button type="button" className="mob-attach-action" aria-label={`取消上传 ${item.name}`} onClick={() => onCancel(item.key)}><X size={13} /></button>}
              {(item.status === 'failed' || item.status === 'queued') && !item.needsConfirm && <button type="button" className="mob-attach-action" aria-label={`重试上传 ${item.name}`} onClick={() => onRetry(item.key)}><RefreshCw size={13} /></button>}
              {item.needsConfirm && <button type="button" className="mob-attach-confirm" onClick={() => onConfirm(item.key)}>确认上传</button>}
              <button type="button" className="mob-attach-action is-danger" aria-label={`移除 ${item.name}`} onClick={() => onRemove(item.key)}><Trash2 size={13} /></button>
            </div>
          </div>)}
        </div>
      </div>
    </div>

    {preview && <div className="mob-attach-preview" role="dialog" aria-modal="true" aria-label={`预览 ${preview.name}`}>
      <button type="button" className="mob-attach-preview-backdrop" aria-label="关闭预览背景" onClick={() => setPreviewKey('')} />
      <div className="mob-attach-preview-card">
        <button type="button" className="mob-icon mob-attach-preview-close" aria-label="关闭预览" onClick={() => setPreviewKey('')}><X size={18} /></button>
        {preview.previewUrl ? <img src={preview.previewUrl} alt={preview.name} /> : <div className="mob-attach-preview-file"><FileText size={40} /><span>{preview.name}</span></div>}
        <div className="mob-attach-preview-actions">
          <button type="button" className="mob-secondary" aria-label="前移" disabled={previewIndex <= 0} onClick={() => onMove(preview.key, -1)}><ChevronLeft size={15} />前移</button>
          <button type="button" className="mob-secondary" aria-label="后移" disabled={previewIndex < 0 || previewIndex >= items.length - 1} onClick={() => onMove(preview.key, 1)}>后移<ChevronRight size={15} /></button>
          <button type="button" className="mob-secondary" aria-label={`移除 ${preview.name}`} onClick={() => { onRemove(preview.key); setPreviewKey(''); }}><Trash2 size={15} />移除</button>
        </div>
      </div>
    </div>}
  </div>;
}
