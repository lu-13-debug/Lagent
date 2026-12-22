import type { ReactNode } from 'react';

export type PillTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger' | 'muted';

export function StatusPill({ tone = 'neutral', dot = false, children, className = '' }: {
  tone?: PillTone;
  dot?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return <span className={`ui-pill is-${tone} ${className}`.trim()}>
    {dot ? <i className="ui-pill-dot" aria-hidden="true" /> : null}
    {children}
  </span>;
}
