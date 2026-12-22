import type { ReactNode } from 'react';

export function ListRow({ title, meta, leading, trailing, onClick, selected = false, className = '', ariaLabel }: {
  title: ReactNode;
  meta?: ReactNode;
  leading?: ReactNode;
  trailing?: ReactNode;
  onClick?: () => void;
  selected?: boolean;
  className?: string;
  ariaLabel?: string;
}) {
  const content = <>
    {leading ? <span className="ui-list-row-leading">{leading}</span> : null}
    <span className="ui-list-row-main">
      <strong className="ui-list-row-title">{title}</strong>
      {meta ? <span className="ui-list-row-meta">{meta}</span> : null}
    </span>
    {trailing ? <span className="ui-list-row-trailing">{trailing}</span> : null}
  </>;
  if (onClick) {
    return <button type="button" className={`ui-list-row is-button ${selected ? 'is-selected' : ''} ${className}`.trim()} aria-label={ariaLabel} onClick={onClick}>{content}</button>;
  }
  return <div className={`ui-list-row ${selected ? 'is-selected' : ''} ${className}`.trim()}>{content}</div>;
}
