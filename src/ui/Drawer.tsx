import { useEffect, useRef } from 'react';
import type { ReactNode } from 'react';
import { X } from 'lucide-react';

export function Drawer({ open, title, onClose, children, footer, width = 'standard', side = 'right' }: {
  open: boolean;
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: 'narrow' | 'standard' | 'wide';
  side?: 'right' | 'bottom';
}) {
  const panelRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closeRef.current(); };
    document.addEventListener('keydown', onKey);
    panelRef.current?.focus();
    return () => document.removeEventListener('keydown', onKey);
  }, [open]);
  if (!open) return null;
  return <div className="ui-drawer-shade" onMouseDown={event => { if (event.target === event.currentTarget) onClose(); }}>
    <div ref={panelRef} tabIndex={-1} role="dialog" aria-modal="true" className={`ui-drawer is-${side} is-${width}`}>
      <header className="ui-drawer-head">
        <h2>{title}</h2>
        <button type="button" className="ui-icon-button" aria-label="关闭" onClick={onClose}><X size={16} /></button>
      </header>
      <div className="ui-drawer-body">{children}</div>
      {footer ? <footer className="ui-drawer-foot">{footer}</footer> : null}
    </div>
  </div>;
}

export function Sheet(props: Omit<Parameters<typeof Drawer>[0], 'side'>) {
  return <Drawer {...props} side="bottom" />;
}
