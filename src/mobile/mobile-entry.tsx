import { MobileApp } from './MobileApp';
// 手机只带一档等宽字体，正文用系统字体；桌面字体与样式不进入这个包。
import '@fontsource/ibm-plex-mono/400.css';
import '@fontsource/ibm-plex-mono/500.css';
import '../appearance.css';
import './styles/mobile-tokens.css';
import './styles/mobile-base.css';
import './styles/mobile-shell.css';
import './styles/mobile-pages.css';
import './styles/mobile-media.css';

export default function MobileEntry() {
  return <MobileApp />;
}
