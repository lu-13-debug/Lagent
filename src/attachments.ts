import type { WorkAttachment } from './superagent';

export const ATTACHMENT_MAX_BYTES = 100 * 1024 * 1024;
export const ATTACHMENT_TASK_MAX_BYTES = 1024 * 1024 * 1024;
export const ATTACHMENT_MAX_FILES = 30;

export type AttachmentSource = 'drag' | 'picker' | 'paste' | 'camera' | 'album';

export interface UploadOptions {
  file: File;
  taskId: string;
  projectId?: string;
  source: AttachmentSource;
  confirmExecutable?: boolean;
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
}

const random = () => {
  try { return crypto.randomUUID(); } catch { return `${Date.now()}-${Math.random().toString(36).slice(2)}`; }
};

export const newAttachmentTaskId = () => `draft-${random()}`;

export function validateAttachmentFile(file: File): string | null {
  if (!file.name) return '文件没有名字，无法上传。';
  if (!file.size) return `「${file.name}」是空文件，没有可上传的内容。`;
  if (file.size > ATTACHMENT_MAX_BYTES) return `单个文件不能超过 100 MB，「${file.name}」有 ${(file.size / 1024 / 1024).toFixed(1)} MB。`;
  return null;
}

export function formatAttachmentSize(size: number): string {
  if (!Number.isFinite(size) || size <= 0) return '0 KB';
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(size / 1024))} KB`;
}

// 上传用 XHR：fetch 拿不到上传进度；取消时 abort，服务端会丢弃未完成的请求。
export function uploadAttachment({ file, taskId, projectId = '', source, confirmExecutable = false, signal, onProgress }: UploadOptions): Promise<WorkAttachment> {
  const invalid = validateAttachmentFile(file);
  if (invalid) return Promise.reject(Object.assign(new Error(invalid), { code: 'ATTACHMENT_TOO_LARGE' }));
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(new Error('上传已取消。'), { code: 'ATTACHMENT_ABORTED' }));
    const xhr = new XMLHttpRequest();
    xhr.open('POST', '/api/work/attachments');
    xhr.setRequestHeader('Content-Type', 'application/octet-stream');
    xhr.setRequestHeader('X-Attachment-Name', encodeURIComponent(file.name));
    xhr.setRequestHeader('X-Attachment-Mime', file.type || 'application/octet-stream');
    xhr.setRequestHeader('X-Attachment-Task', taskId);
    if (projectId) xhr.setRequestHeader('X-Attachment-Project', projectId);
    xhr.setRequestHeader('X-Attachment-Source', source);
    if (confirmExecutable) xhr.setRequestHeader('X-Attachment-Confirm', '1');
    const abort = () => xhr.abort();
    signal?.addEventListener('abort', abort, { once: true });
    const cleanup = () => signal?.removeEventListener('abort', abort);
    xhr.upload.onprogress = event => { if (event.lengthComputable) onProgress?.(Math.min(99, Math.round(event.loaded / event.total * 100))); };
    xhr.onerror = () => { cleanup(); reject(Object.assign(new Error('上传失败，请检查网络后重试。'), { code: 'ATTACHMENT_UPLOAD_FAILED' })); };
    xhr.onabort = () => { cleanup(); reject(Object.assign(new Error('上传已取消。'), { code: 'ATTACHMENT_ABORTED' })); };
    xhr.onload = () => {
      cleanup();
      let body: { attachment?: WorkAttachment; error?: string; code?: string } = {};
      try { body = JSON.parse(xhr.responseText || '{}'); } catch { /* 非 JSON 响应按失败处理。 */ }
      if (xhr.status >= 200 && xhr.status < 300 && body.attachment) {
        onProgress?.(100);
        resolve(body.attachment);
        return;
      }
      reject(Object.assign(new Error(body.error || `上传失败（${xhr.status}），请重试。`), { code: body.code, status: xhr.status }));
    };
    xhr.send(file);
  });
}
