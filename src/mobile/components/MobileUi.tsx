import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, RefreshCw, X } from 'lucide-react';

export function Sheet({ title, subtitle, onClose, children, footer, full = false }: {
  title: string;
  subtitle?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  full?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey);
    const frame = requestAnimationFrame(() => ref.current?.querySelector<HTMLElement>('.mob-sheet-head .mob-icon')?.focus());
    return () => {
      cancelAnimationFrame(frame);
      document.body.style.overflow = previous;
      window.removeEventListener('keydown', onKey);
    };
  }, [onClose]);
  return <div className="mob-sheet-layer" role="dialog" aria-modal="true" aria-label={title}>
    <button type="button" className="mob-sheet-backdrop" aria-label="关闭" onClick={onClose} />
    <div className={`mob-sheet${full ? ' mob-sheet-full' : ''}`} ref={ref}>
      <header className="mob-sheet-head">
        <div><strong>{title}</strong>{subtitle && <span>{subtitle}</span>}</div>
        <button type="button" className="mob-icon" aria-label="关闭" onClick={onClose}><X size={18} /></button>
      </header>
      <div className="mob-sheet-body">{children}</div>
      {footer && <footer className="mob-sheet-foot">{footer}</footer>}
    </div>
  </div>;
}

export function ConfirmSheet({ title, message, confirmLabel = '确定', cancelLabel = '取消', danger = false, busy = false, onConfirm, onClose }: {
  title: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  return <Sheet title={title} onClose={onClose} footer={<>
    <button type="button" className={danger ? 'mob-danger' : 'mob-primary'} disabled={busy} onClick={() => void onConfirm()}>{busy ? '正在处理…' : confirmLabel}</button>
    <button type="button" className="mob-secondary" disabled={busy} onClick={onClose}>{cancelLabel}</button>
  </>}>
    <div className="mob-confirm-body"><p>{message}</p></div>
  </Sheet>;
}

export function PromptSheet({ title, label, initialValue = '', placeholder, confirmLabel = '保存', maxLength = 80, onConfirm, onClose }: {
  title: string;
  label: string;
  initialValue?: string;
  placeholder?: string;
  confirmLabel?: string;
  maxLength?: number;
  onConfirm: (value: string) => void | Promise<void>;
  onClose: () => void;
}) {
  const [value, setValue] = useState(initialValue);
  const [busy, setBusy] = useState(false);
  const trimmed = value.trim();
  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!trimmed || busy) return;
    setBusy(true);
    try { await onConfirm(trimmed); } finally { setBusy(false); }
  };
  return <Sheet title={title} onClose={onClose}>
    <form className="mob-routine-form" onSubmit={submit}>
      <label>{label}<input autoFocus value={value} maxLength={maxLength} placeholder={placeholder} onChange={event => setValue(event.target.value)} /></label>
      <div className="mob-routine-form-actions">
        <button type="button" className="mob-secondary" disabled={busy} onClick={onClose}>取消</button>
        <button type="submit" className="mob-primary" disabled={busy || !trimmed}>{busy ? '保存中…' : confirmLabel}</button>
      </div>
    </form>
  </Sheet>;
}

export function EmptyState({ icon, title, description, action }: {
  icon?: React.ReactNode;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return <div className="mob-empty">
    {icon}
    <h2>{title}</h2>
    {description && <p>{description}</p>}
    {action}
  </div>;
}

export function ErrorState({ title = '出错了', message, onRetry, retrying = false }: {
  title?: string;
  message: string;
  onRetry?: () => void;
  retrying?: boolean;
}) {
  return <div className="mob-state" role="alert">
    <AlertTriangle size={22} />
    <h2>{title}</h2>
    <p>{message}</p>
    {onRetry && <button type="button" className="mob-primary" disabled={retrying} onClick={onRetry}>{retrying ? <RefreshCw size={16} className="mob-spin" /> : null}{retrying ? '正在重试…' : '重试'}</button>}
  </div>;
}

export function Skeleton({ count = 2, card = false }: { count?: number; card?: boolean }) {
  return <div className="mob-skeleton" aria-hidden="true">
    {Array.from({ length: count }, (_, index) => card ? <span key={index} className="is-card" /> : <span key={index} />)}
  </div>;
}

export function StatusText({ status, label }: { status: string; label: string }) {
  return <span className={`mob-status mob-status-${status}`}>{label}</span>;
}

export function Switch({ checked, disabled = false, label, onChange }: {
  checked: boolean;
  disabled?: boolean;
  label: string;
  onChange: (next: boolean) => void;
}) {
  return <button
    type="button" className="mob-switch" role="switch" aria-checked={checked} aria-label={label}
    disabled={disabled} onClick={() => onChange(!checked)}
  />;
}

export function Loading({ label }: { label: string }) {
  return <p className="mob-loading"><RefreshCw size={16} className="mob-spin" />{label}</p>;
}
