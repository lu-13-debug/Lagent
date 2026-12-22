import type { ReactNode } from 'react';

export function Card({ children, className = '', tone = 'plain', ...rest }: {
  children: ReactNode;
  className?: string;
  tone?: 'plain' | 'accent' | 'muted';
} & { 'aria-label'?: string; 'aria-labelledby'?: string; role?: string }) {
  return <article className={`ui-card is-${tone} ${className}`.trim()} {...rest}>{children}</article>;
}

export function SectionCard({ title, description, actions, children, className = '', tone = 'plain' }: {
  title?: ReactNode;
  description?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  className?: string;
  tone?: 'plain' | 'accent' | 'muted';
}) {
  return <section className={`ui-card ui-section-card is-${tone} ${className}`.trim()}>
    {title || actions ? <header className="ui-card-head">
      <div className="ui-card-heading">
        {title ? <h2>{title}</h2> : null}
        {description ? <p>{description}</p> : null}
      </div>
      {actions ? <div className="ui-card-actions">{actions}</div> : null}
    </header> : null}
    <div className="ui-card-body">{children}</div>
  </section>;
}
