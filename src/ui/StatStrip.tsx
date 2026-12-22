import type { ReactNode } from 'react';

export type StatTone = 'neutral' | 'accent' | 'success' | 'warning' | 'danger';

export function StatCell({ label, value, note, tone = 'neutral', mono = true, icon }: {
  label: ReactNode;
  value: ReactNode;
  note?: ReactNode;
  tone?: StatTone;
  mono?: boolean;
  icon?: ReactNode;
}) {
  return <div className={`ui-stat-cell is-${tone}`}>
    {icon ? <span className="ui-stat-icon" aria-hidden="true">{icon}</span> : null}
    <span className="ui-stat-label">{label}</span>
    <strong className={`ui-stat-value${mono ? ' ui-num' : ''}`}>{value}</strong>
    {note ? <span className="ui-stat-note">{note}</span> : null}
  </div>;
}

export function StatStrip({ children, items, label, className = '' }: {
  children?: ReactNode;
  items?: { label: ReactNode; value: ReactNode; note?: ReactNode; tone?: StatTone; icon?: ReactNode }[];
  label?: string;
  className?: string;
}) {
  return <div className={`ui-stat-strip ${className}`.trim()} role="group" aria-label={label}>
    {items?.map((item, index) => <StatCell key={index} {...item} />)}
    {children}
  </div>;
}
