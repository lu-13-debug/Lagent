import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';

export function EmptyState({ icon: Icon, title, description, action, className = '' }: {
  icon?: LucideIcon;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return <div className={`ui-empty ${className}`.trim()} role="status">
    {Icon ? <span className="ui-empty-icon" aria-hidden="true"><Icon size={20} /></span> : null}
    <strong className="ui-empty-title">{title}</strong>
    {description ? <p className="ui-empty-desc">{description}</p> : null}
    {action ? <div className="ui-empty-action">{action}</div> : null}
  </div>;
}
