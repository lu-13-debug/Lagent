import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const { version } = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as { version: string };
// Android 外壳版本以 build.gradle 为准；前端随包发布时把它带进页面，旧外壳才能知道该装哪个安装包。
const gradle = (() => { try { return readFileSync(new URL('./mobile/android/app/build.gradle', import.meta.url), 'utf8'); } catch { return ''; } })();
const mobileVersion = /versionName\s+'(\d+\.\d+\.\d+)'/.exec(gradle)?.[1] ?? '';
const mobileApk = mobileVersion ? `https://github.com/lu-13-debug/Lagent/releases/download/v${mobileVersion}/Lagent-android-${mobileVersion}.apk` : '';

export default defineConfig({
  plugins: [react()],
  // 构建时写入版本号：手机端用它和 /api/runtime 比较，发现新前端时提示刷新。
  define: {
    __APP_VERSION__: JSON.stringify(version),
    __MOBILE_VERSION__: JSON.stringify(mobileVersion),
    __MOBILE_APK_URL__: JSON.stringify(mobileApk)
  },
  server: { host: '127.0.0.1', port: 5173, strictPort: true, proxy: { '/api': 'http://127.0.0.1:3001' } },
  build: { outDir: 'dist' },
});
