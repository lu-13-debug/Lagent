'use strict';
const { RELEASES } = require('./updater.cjs');
// auto=true 时由启动检查触发：没有更新就安静退出，不弹「已是最新」。
async function runUpdate({ updater, show, open, status = () => {}, auto = false, quit }) {
  try {
    let release = updater.ready?.();
    if (!release) {
      status('正在检查更新…');
      try { release = await updater.check(); }
      catch (error) { if (auto) return; throw error; }
      if (!release) {
        if (auto) return;
        await show({ type: 'info', title: '检查更新', message: '当前已是最新稳定版本。', buttons: ['确定'] });
        return;
      }
      const choice = await show({ type: 'question', title: '发现更新', message: `发现 Lagent ${release.version}`, detail: '下载可能需要几分钟。下载后将验证 SHA256，并提供一键安装或手动安装两种方式。', buttons: ['下载更新', '稍后'], defaultId: 1, cancelId: 1 });
      if (choice.response !== 0) return;
      status('正在下载更新…');
      await updater.download();
    }
    const choice = await show({ type: 'question', title: '更新已下载', message: `Lagent ${release.version} 已通过 SHA256 校验。`, detail: '选择“立即安装”会退出当前程序并启动安装向导，安装完成后重新打开即可，不需要先卸载旧版本。安装或重启可能中断正在进行的任务或会话，请先保存工作。SHA256 只验证一致性，不能证明发布者身份；安装包未签名，Windows SmartScreen 可能提示风险。', buttons: ['立即安装', '显示文件', '稍后'], defaultId: 0, cancelId: 2 });
    if (choice.response === 0) {
      status('正在启动安装…');
      await updater.install();
      if (quit) quit();
    } else if (choice.response === 1) await updater.reveal();
  } catch {
    const result = await show({ type: 'warning', title: '更新未完成', message: '无法检查、下载或验证更新。', detail: '请检查网络后重试，或前往官方发布页面手动下载并校验。安装包尚未签名，Windows SmartScreen 可能提示风险。', buttons: ['打开官方发布页面', '关闭'], defaultId: 1, cancelId: 1 });
    if (result.response === 0) await open(RELEASES);
  } finally { status('检查更新…'); }
}
module.exports = { runUpdate };
