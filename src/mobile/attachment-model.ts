import type { WorkAttachment } from '../superagent';

export const MOBILE_ATTACHMENT_MAX = 9;

export type MobileAttachmentSource = 'camera' | 'album' | 'file';
export type MobileAttachmentStatus = 'queued' | 'uploading' | 'ready' | 'failed';

export interface MobileAttachmentDraft {
  key: string;
  file: File;
  name: string;
  size: number;
  mime: string;
  source: MobileAttachmentSource;
  status: MobileAttachmentStatus;
  progress: number;
  id?: string;
  kind?: string;
  projectId: string;
  taskId: string;
  error?: string;
  needsConfirm?: boolean;
  previewUrl?: string;
}

export type MobileAttachmentRecord = WorkAttachment;

// 附件带项目作用域；切换工作文件夹后旧附件不能再发，避免跨项目读取。
export const attachmentsMatchProject = (items: Pick<MobileAttachmentDraft, 'projectId'>[], projectId: string) =>
  items.every(item => (item.projectId || '') === (projectId || ''));

// 9 宫格排序：只交换相邻位置，越界时保持原数组，避免前端把顺序发乱。
export function moveAttachment<T extends { key: string }>(items: T[], key: string, delta: number): T[] {
  const index = items.findIndex(item => item.key === key);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= items.length) return items;
  const next = [...items];
  [next[index], next[target]] = [next[target], next[index]];
  return next;
}
