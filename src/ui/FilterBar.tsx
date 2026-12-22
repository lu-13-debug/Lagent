import type { ReactNode } from 'react';

export type FilterOption<T extends string> = { value: T; label: ReactNode; count?: number };

export function FilterBar<T extends string>({ options, value, onChange, label, className = '', children }: {
  options: FilterOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label?: string;
  className?: string;
  children?: ReactNode;
}) {
  return <div className={`ui-filter-bar ${className}`.trim()} role="group" aria-label={label}>
    <div className="ui-filter-options">
      {options.map(option => <button
        key={option.value}
        type="button"
        className={`ui-filter-option ${option.value === value ? 'is-active' : ''}`}
        aria-pressed={option.value === value}
        onClick={() => onChange(option.value)}
      >
        {option.label}
        {typeof option.count === 'number' ? <span className="ui-filter-count ui-num">{option.count}</span> : null}
      </button>)}
    </div>
    {children ? <div className="ui-filter-extra">{children}</div> : null}
  </div>;
}

export function Tabs<T extends string>({ options, value, onChange, label, className = '' }: {
  options: FilterOption<T>[];
  value: T;
  onChange: (value: T) => void;
  label: string;
  className?: string;
}) {
  return <div className={`ui-tabs ${className}`.trim()} role="tablist" aria-label={label}>
    {options.map(option => <button
      key={option.value}
      type="button"
      role="tab"
      aria-selected={option.value === value}
      className={`ui-tab ${option.value === value ? 'is-active' : ''}`}
      onClick={() => onChange(option.value)}
    >
      {option.label}
      {typeof option.count === 'number' ? <span className="ui-tab-count ui-num">{option.count}</span> : null}
    </button>)}
  </div>;
}
