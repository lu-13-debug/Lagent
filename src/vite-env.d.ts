/// <reference types="vite/client" />

// 由 vite.config.ts 在构建时注入，值为 package.json 的 version。
declare const __APP_VERSION__: string;
// Android 外壳版本与安装包地址，取自 mobile/android/app/build.gradle；非 Android 构建时为空。
declare const __MOBILE_VERSION__: string;
declare const __MOBILE_APK_URL__: string;

// Android 外壳通过 addJavascriptInterface 注入；旧外壳没有这个对象。
interface Window {
  LagentShell?: { version?: () => string; setTheme?: (theme: 'light' | 'dark') => void };
}
