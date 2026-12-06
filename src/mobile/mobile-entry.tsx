import { MobileApp } from './MobileApp';
// 手机只带一档等宽字体，正文用系统字体；桌面字体与样式不进入这个包。
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '../appearance.css';
import './mobile.css';
import './mobile-chat.css';
import './mobile-ia.css';

export default function MobileEntry() {
  return <MobileApp />;
}
