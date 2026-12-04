import { RAIL_TABS, type RailTab } from '../../rail';

export const RAIL_TAB_LABELS: Record<RailTab, string> = {
  inbox: '需要你',
  files: '文件',
  changes: '改动',
  tasks: '任务',
  sidechat: '追问'
};

type Props = {
  active: RailTab;
  counts?: Partial<Record<RailTab, number>>;
  onChange: (tab: RailTab) => void;
};

export function RailTabs({ active, counts = {}, onChange }: Props) {
  return <div className="sa-inspector-tabs sa-rail-tabs" role="tablist" aria-label="工作台分类">
    {RAIL_TABS.map(tab => {
      const count = counts[tab] || 0;
      return <button
        key={tab}
        type="button"
        role="tab"
        aria-selected={active === tab}
        className={active === tab ? 'active' : ''}
        onClick={() => onChange(tab)}
      >
        <span className="sa-rail-tab-label">{RAIL_TAB_LABELS[tab]}</span>{count > 0 ? <span className="sa-tab-count">{count}</span> : null}
      </button>;
    })}
  </div>;
}
