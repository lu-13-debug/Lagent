import { useAppearance } from '../appearance-context';
import { setUiFlag, useUiFlag } from '../ui-flags';
import type { ThemePreference } from '../appearance';
import { Modal } from './ui';
import type { KeyboardEvent } from 'react';

const themes: { value: ThemePreference; label: string }[] = [
  {value:'system',label:'跟随系统'}, {value:'light',label:'白天'}, {value:'dark',label:'夜间'},
];
function moveSelection(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
  const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
  const index = buttons.indexOf(document.activeElement as HTMLButtonElement);
  if (index < 0 || !buttons.length) return;
  event.preventDefault(); const next = buttons[(index + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length]; next.focus(); next.click();
}
export function AppearanceControls() {
  const appearance = useAppearance();
  const shellV2 = useUiFlag('shellV2');
  const railWorkbench = useUiFlag('railWorkbench');
  const slashCommands = useUiFlag('slashCommands');
  const attachments = useUiFlag('attachments');
  return <div className="appearance-controls">
    <fieldset><legend>主题</legend><div className="segmented appearance-segment" onKeyDown={moveSelection}>{themes.map(item => <button type="button" key={item.value} className={appearance.theme === item.value ? 'selected' : ''} aria-pressed={appearance.theme === item.value} onClick={() => appearance.setTheme(item.value)}>{item.label}</button>)}</div></fieldset>
    <button type="button" className="button secondary" aria-pressed={appearance.railCollapsed} onClick={() => appearance.setRailCollapsed(!appearance.railCollapsed)}>{appearance.railCollapsed ? '展开侧栏' : '折叠侧栏'}</button>
    <fieldset><legend>回退开关</legend><label className="sa-flag-check"><input type="checkbox" checked={shellV2} onChange={event => setUiFlag('shellV2', event.target.checked)} />2.0 全局外壳</label><p>关闭后回到 1.4.9 的「指挥台 / 更多」导航；页面功能不丢。</p><label className="sa-flag-check"><input type="checkbox" checked={railWorkbench} onChange={event => setUiFlag('railWorkbench', event.target.checked)} />右坞工作台</label><p>关闭后回到 1.4.9 的「需要你 / 产物」右栏。</p><label className="sa-flag-check"><input type="checkbox" checked={slashCommands} onChange={event => setUiFlag('slashCommands', event.target.checked)} />斜杠命令</label><p>输入 / 打开技能、插件命令与连接提示；关闭后 / 只当普通字符。</p><label className="sa-flag-check"><input type="checkbox" checked={attachments} onChange={event => setUiFlag('attachments', event.target.checked)} />附件上传</label><p>支持拖拽、粘贴和选择文件；关闭后输入框只接收文字。</p></fieldset>
  </div>;
}
export function AppearanceSettings({ close }: {close: () => void}) {
  return <Modal title="显示设置" subtitle="调整当前账号的主题。" close={close}><div className="modal-body"><AppearanceControls /></div><div className="modal-footer"><span /><button className="button secondary" onClick={close}>关闭</button></div></Modal>;
}
