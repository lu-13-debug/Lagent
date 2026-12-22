import type { ReactNode } from 'react';

export function PageHeader({ eyebrow, title, description, actions, className = '' }: {
  eyebrow?: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  return <header className={`ui-page-header ${className}`.trim()}>
    <div className="ui-page-header-copy">
      {eyebrow ? <p className="ui-page-eyebrow">{eyebrow}</p> : null}
      <h1>{title}</h1>
      {description ? <p className="ui-page-desc">{description}</p> : null}
    </div>
    {actions ? <div className="ui-page-actions">{actions}</div> : null}
  </header>;
}
