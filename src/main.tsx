import React from 'react';
import ReactDOM from 'react-dom/client';
import { AppErrorBoundary } from './components/AppErrorBoundary';

const mobilePath = /^\/m\/?$/.test(window.location.pathname);
// 两个分支分开写：三元表达式会让 Vite 把桌面分块也放进预加载表。
let entry: Promise<{ default: React.ComponentType }>;
if (mobilePath) entry = import('./mobile/mobile-entry');
else entry = import('./desktop-entry');
const root = ReactDOM.createRoot(document.getElementById('root')!);

void entry.then(module => {
  const Page = module.default;
  root.render(<React.StrictMode><AppErrorBoundary><Page /></AppErrorBoundary></React.StrictMode>);
}).catch(cause => {
  // 动态分块加载失败时给出可重试的提示，而不是空白页。
  root.render(<main className="mob-pair"><p className="mob-error" role="alert">界面加载失败：{(cause as Error).message}</p><button type="button" className="mob-primary" onClick={() => window.location.reload()}>重新载入</button></main>);
});
