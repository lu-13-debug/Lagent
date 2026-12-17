import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { ChevronRight } from 'lucide-react';
import {
  RAIL_WIDTH_DEFAULT, RAIL_WIDTH_WIDE, RAIL_WIDTH_MIN, RAIL_WIDTH_MAX,
  clampRailWidth, railWidthLimit, readRailState, writeRailState,
  type RailState, type RailTab
} from '../../rail';
import { RAIL_TAB_LABELS, RailTabs } from './RailTabs';
import { RailFiles } from './RailFiles';
import { RailPreview } from './RailPreview';

type Props = {
  taskKey: string;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  counts?: Partial<Record<RailTab, number>>;
  slots: Partial<Record<RailTab, ReactNode>>;
  footer?: ReactNode;
  // 绑定项目后，文件 tab 用 worktree 文件树替换 M1 的产物列表。
  projectId?: string;
  artifacts?: { path: string; at: string }[];
};

// 右坞工作台：tab、宽度与预览状态都在这里，切换 tab 不触发主对话重渲染。
export function RailWorkbench({ taskKey, open, onOpen, onClose, counts = {}, slots, footer, projectId, artifacts = [] }: Props) {
  const [state, setState] = useState<RailState>(() => readRailState(window.localStorage, taskKey));
  const [overlay, setOverlay] = useState(false);
  const asideRef = useRef<HTMLElement>(null);
  const previewOpen = state.tab === 'files' && Boolean(state.previewPath);
  const width = previewOpen ? RAIL_WIDTH_WIDE : state.width;

  const patch = useCallback((next: Partial<RailState>) => {
    setState(current => {
      const merged = { ...current, ...next };
      writeRailState(window.localStorage, taskKey, merged);
      return merged;
    });
  }, [taskKey]);

  const switchTab = useCallback((tab: RailTab) => patch({ tab }), [patch]);

  // 只有「需要你」允许自动抢占：新事项出现时把注意力拉回审批。
  // 首帧数据（含刷新后载入的既有待确认）只建立基线，不覆盖按任务记住的 tab。
  const inboxCount = counts.inbox;
  const previousInbox = useRef<number | null>(null);
  useEffect(() => {
    if (inboxCount === undefined) return;
    if (previousInbox.current !== null && inboxCount > previousInbox.current) patch({ tab: 'inbox' });
    previousInbox.current = inboxCount;
  }, [inboxCount, patch]);

  // 宽度写到 shell 的 CSS 变量；浮层时列宽归零，由浮层自己占 480，主区不被挤压。
  useEffect(() => {
    const shell = asideRef.current?.closest<HTMLElement>('.sa-shell');
    if (!shell) return;
    if (open) shell.style.setProperty('--rail-w', `${overlay ? 0 : width}px`);
    return () => { shell.style.removeProperty('--rail-w'); };
  }, [open, width, overlay]);

  // 预览 480 放不下时改成浮层，避免把对话区挤到 520 以下；布局阶段判断，避免闪一下再跳。
  useLayoutEffect(() => {
    if (!open || !previewOpen) { setOverlay(false); return; }
    const shell = asideRef.current?.closest<HTMLElement>('.sa-shell');
    if (!shell) return;
    const measure = () => {
      const sidebar = shell.querySelector<HTMLElement>('.sa-sidebar');
      // 侧栏宽度已经包含图标轨；再传 0，避免把导航栏重复扣一次。
      setOverlay(railWidthLimit(shell.clientWidth, sidebar?.getBoundingClientRect().width || 0, 0) < RAIL_WIDTH_WIDE);
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open, previewOpen]);

  const limit = () => {
    const shell = asideRef.current?.closest<HTMLElement>('.sa-shell');
    if (!shell) return RAIL_WIDTH_MAX;
    const sidebar = shell.querySelector<HTMLElement>('.sa-sidebar');
    return railWidthLimit(shell.clientWidth, sidebar?.getBoundingClientRect().width || 0, 0);
  };

  const beginResize = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (previewOpen) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = state.width;
    const available = limit();
    const onMove = (move: PointerEvent) => patch({ width: clampRailWidth(startWidth + startX - move.clientX, available) });
    const onUp = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.classList.remove('sa-rail-resizing');
    };
    document.body.classList.add('sa-rail-resizing');
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  const nudge = (delta: number) => {
    if (previewOpen) return;
    patch({ width: clampRailWidth(state.width + delta, limit()) });
  };

  if (!open) {
    return <button type="button" className="sa-inspector-tab sa-workbench-tab" aria-label="展开工作台" title="展开工作台" onClick={onOpen}>工作台</button>;
  }

  const activeLabel = RAIL_TAB_LABELS[state.tab];
  const filesPane = projectId
    ? <div className="sa-rail-files">
        <div className="sa-rail-files-list" style={state.previewPath ? { display: 'none' } : undefined}>
          <RailFiles
            projectId={projectId}
            changedPaths={artifacts.map(item => item.path)}
            selectedPath={state.previewPath}
            onOpen={path => patch({ previewPath: path })}
          />
        </div>
        {state.previewPath && <RailPreview key={state.previewPath} projectId={projectId} path={state.previewPath} onBack={() => patch({ previewPath: null })} />}
      </div>
    : slots.files ?? <p className="sa-inspector-empty">这个会话没有绑定项目文件夹，暂不能浏览文件。</p>;

  return <aside ref={asideRef} className={`sa-workbench${overlay ? ' is-overlay' : ''}`} aria-label="工作台">
    <div
      className="sa-rail-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="拖动调整工作台宽度"
      title={previewOpen ? '预览时固定 480 像素' : '拖动调整宽度，双击复位'}
      aria-valuenow={width}
      aria-valuemin={RAIL_WIDTH_MIN}
      aria-valuemax={RAIL_WIDTH_MAX}
      tabIndex={previewOpen ? -1 : 0}
      onPointerDown={beginResize}
      onDoubleClick={() => { if (!previewOpen) patch({ width: RAIL_WIDTH_DEFAULT }); }}
      onKeyDown={event => {
        if (event.key === 'ArrowLeft') { event.preventDefault(); nudge(16); }
        else if (event.key === 'ArrowRight') { event.preventDefault(); nudge(-16); }
      }}
    />
    <header className="sa-inspector-head">
      <div className="sa-workbench-heading"><span className="sa-workbench-live" aria-hidden="true" /><h2>工作台</h2><span className="sa-workbench-current">{activeLabel}</span></div>
      <button type="button" className="sa-icon" aria-label="收起工作台" title="收起工作台" onClick={onClose}><ChevronRight size={15} /></button>
    </header>
    <RailTabs active={state.tab} counts={counts} onChange={switchTab} />
    <div className="sa-inspector-list sa-rail-pane sa-rail-pane-files" role="tabpanel" aria-label="文件" style={state.tab === 'files' ? undefined : { display: 'none' }}>
      {filesPane}
    </div>
    {state.tab !== 'files' && <div className="sa-inspector-list sa-rail-pane" role="tabpanel" aria-label={activeLabel}>
      {slots[state.tab] ?? <p className="sa-inspector-empty">这里还没有内容。</p>}
    </div>}
    {footer ? <div className="sa-dock-foot">{footer}</div> : null}
  </aside>;
}
