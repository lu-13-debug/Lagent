# 手机端

Lagent 的手机端由两部分组成：

- **移动页面** `/m`：响应式指挥台（`src/mobile/`），负责配对、工作台、审批、运行、会话与「我的」。它是 PWA，浏览器里可以直接「添加到主屏幕」。
- **Android 外壳** `mobile/android/`：极简 WebView App，加载 `https://lagent.site/m`，负责全屏显示、返回键、外链跳系统、断网重试与系统栏配色。业务逻辑只有 `/m` 这一份。

## 安装到手机

1. 把 `mobile/android/app/build/outputs/apk/release/app-release.apk` 传到手机（数据线、微信文件传输、网盘都行），点开安装。首次需要在系统里允许「安装未知来源应用」。
2. 打开 Lagent，进入「连接你的指挥台」。
3. 在电脑浏览器登录 `https://lagent.site`，在指挥台页面找到「手机指挥」，点「生成配对码」。
4. 把六位配对码填进手机 App，点「连接」。

配对码 5 分钟有效、只能用一次；配对成功后设备凭证 90 天过期，过期需重新配对。

## 信息架构与导航

底部导航固定五个一级入口：**工作台 / 需要你 / 运行 / 会话 / 我的**，分别对应 `?tab=home`（省略）、`needs`、`runs`、`sessions`、`me`；旧的 `?tab=tickets`、`?tab=inbox`、`?tab=settings`、`?focus=needs` 会自动落到新入口并改写地址栏。1.x 的 `?mobile=0` 旧界面已移除，访问时会归一化到新 5 tab 工作台并从 URL 删除 `mobile` 参数。

- **工作台**：落地页顶部是日期、标题「今天要做什么？」与在线状态；等待你处理的事项最多展示 2 条（可「允许一次」或「查看」），下面内嵌输入框（附件、消息、语音、发送；下方一行「单 Agent · 默认模型 · 默认工作区」摘要，点击打开「本次对话设置」Sheet 调整协作方式、协作 Agent、模型与工作文件夹）、模板行与最近 5 条对话；离线时在输入框下方显示离线速记提示与待同步计数。没有会话时也能点右上角「更多操作 → 工具指令」。
- **需要你**：统一收件箱，合并审批中心（`GET /api/mobile/approvals?status=all`）与工单 `attention`，按 ticket 去重并分为待处理/已处理；卡片展示类型、风险、标题、摘要与可展开的「查看依据」。审批中心关闭（404 `APPROVALS_DISABLED`）时回退为任务确认并在页面提示。批准/拒绝/允许一次等提交成功后乐观更新，失败保留卡片并提示错误；401 会让设备失效回配对页。
- **运行**：任务与定时两个分段；任务顶部显示计划进度，列表按日期分组并支持全部 / 需要你 / 已结束 / 进行中筛选；计划步骤上限为 8 步（投影保留 `planStep` 0–7、`planTotal` 2–8），旧计划字段与旧响应不变；手机端已补齐只读计划列表与详情（第 4 批）：任务页上方展示全部计划卡（不再截断 2 条），顶部状态筛选带计数；点击计划卡或 `?tab=runs&plan=<id>` 进入计划详情（头部目标+状态、进度 x/y 与当前步、只读步骤时间线，已完成步骤默认折叠可展开，当前/失败步骤展开显示失败原因与受阻提示，每步可「查看工单」）；工单详情的「计划步骤」显示为可点链接跳所属计划详情；顶部保留「N 个运行中」胶囊点击跳运行页；跨端完成/失败/待审批继续使用现有 toast 机制提示。计划数据来自只读 `GET /api/mobile/plans` 与 `GET /api/mobile/plans/:id`（2–8 步、白名单投影）；`/api/mobile/plans*` 返回 401 时按既有设备失效流程清设备并回到配对页；500 或网络错误不会登出，运行页保留旧计划数据（首次失败为空态）并显示可重试提示，不产生未处理的 Promise rejection。手机端仍不提供计划编辑器。详情页提供吸顶主操作条、时间线、产物、审批操作、停止/重试（重试为主按钮）与已完成/失败工单的「交给另一个 Agent」交接表单（目标执行器 + 补充说明，成功后跳到下一棒工单）。
- **会话**：只读查看电脑上外部 Agent 的本地会话，支持 300ms 防抖搜索、状态/Agent/项目筛选、归档筛选、详情内工具调用折叠与「只看对话」。会话动作默认关闭；服务端开启 `LAGENT_SESSION_ACTIONS=1` 后出现「归档会话 / 取消归档」。消息正文不写入离线缓存。
- **我的**：hub 展示本机设备与入口，子页包括账户与设备、外观（浅色/深色/跟随系统）、通知与推送、Agents、项目与工作区、能力与市场、离线速记、更新、退出登录。子页写入 `?tab=me&page=account` 等 URL，刷新后保持；返回按钮与 Android 返回键先回 hub。Agents 列表与详情只读，可「用它开始」回到工作台并预选协作 Agent。项目与工作区为只读投影：列表来自 `GET /api/mobile/projects`，详情 `?tab=me&page=projects&project=<id>` 展示会话设置（默认执行器、规则文件同步）、Project Bible（未开启 `LAGENT_PROJECT_BIBLE=1` 时提示）与项目记忆；不提供编辑控件，修改仍在电脑端完成。
- **对话抽屉**：只负责对话与工作文件夹——账户区、新对话、最近对话（按工作区分组）、查看全部（`/m?history=1`）、工作文件夹切换与「我的」。切工作文件夹会新开会话并带上项目，不串会话。
- **浏览器/系统返回**：抽屉以 `pushState` 打开，返回键或 Esc 先关抽屉；tab 切换与详情进入写入历史；详情、历史与我的子页返回优先 `history.back()`，直接深链打开时用 `replaceState` 回到来源页。底部导航在对话详情、会话详情、任务详情与我子页自动隐藏。
- **离线速记**：断网发送的消息/速记存本机 `lagent:mobile:offline:v1`，在「我的 → 离线速记」可查看队列、立即同步或丢弃；联网后桌面工作台与对话页会自动续传并提示同步条数。

## 视觉与主题

- 四条规则集中在 `src/mobile/styles/mobile-tokens.css`：间距只用 `--m-space-1..6`（4/8/12/16/24/32px）；字体只有无衬线正文（`--m-font-sans`）与等宽数字（`--m-font-mono` + `.mob-num` 的 `tabular-nums`）；颜色为「海盐蓝灰」——蓝灰/深蓝墨中性底，雾蓝 `--sa-accent` 主操作与选中、海盐绿 `--sa-accent-2nd` 次操作与分类、灰紫 `--sa-accent-3rd` 第三类目，绿/红/黄只用于状态（soft 底 + 同色文字）；页面头部、卡片、列表行与顶栏标题共用 16px 左缘，右侧贴边。令牌只引用 `src/appearance.css` 的全局语义色，不复制色板，手机样式不写裸色值。
- 明暗主题写入 `html[data-theme]`；`theme-color` 浅色 `#F5F7F9`、深色 `#0A1117`。Android 外壳通过 `LagentShell.setTheme('dark'|'light')` 同步状态栏/导航栏图标明暗与底色（浅色蓝灰底深字、深色深蓝墨底浅字）。旧 APK 未重打时没有该 JS 接口，会保持外壳自身的浅色状态栏，页面内容仍跟随主题。
- `public/mobile-manifest.webmanifest` 固定竖屏（`portrait-primary`），背景/主题色为蓝灰 `#F5F7F9`；`public/sw.js` 的离线兜底页使用同一套海盐蓝灰令牌，壳缓存版本升到 `lagent-shell-v4`。
- 配色巡览：`docs/screenshots/mobile-palettes/index.html` 展示当前已上线的海盐蓝灰令牌（浅/深色）与工作台、需要你、运行、任务详情四页在 390px 下的浅/深截图，并附桌面工作台标准/简洁视图截图；旧配色归档在 `archive/`，八套备选方案保留在 `docs/screenshots/palette-options/index.html`。

## 构建

需要 JDK 17 或更高、Android SDK（platform 34 + build-tools 34.0.0）、Gradle 8.9。Gradle 8.9 与签名密钥放在 `mobile/android-build/`（不入库）：`mobile/android-build/gradle-8.9/bin/gradle`、`mobile/android-build/lagent-release.jks`。

```bash
export ANDROID_HOME="$LOCALAPPDATA/Android/Sdk"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
<gradle 目录>/bin/gradle -p mobile/android assembleRelease
```

产物在 `mobile/android/app/build/outputs/apk/release/app-release.apk`。

签名信息放在 `mobile/android/keystore.properties`（已在 `.gitignore` 里），格式：

```properties
storeFile=D:/lagent/lagent-develop/mobile/android-build/lagent-release.jks
storePassword=****
keyAlias=lagent
keyPassword=****
```

没有这个文件时 `assembleRelease` 会产出未签名的包，装不上；`assembleDebug` 可以用调试签名先验证功能。

**这个 keystore 必须长期保存**：Android 只允许用同一个签名覆盖安装，丢了就只能让用户卸载重装、数据全丢。不要把 `.jks` 和 `keystore.properties` 提交进仓库或发到群里。

## 修改服务地址

默认写死在 `mobile/android/app/src/main/java/site/lagent/mobile/MainActivity.java` 的 `HOME_URL`。换域名时改这一处，同时把 `SITE_HOST` 改成新域名的根域（用于判断哪些链接留在 App 内打开）。

## 版本号

改 `mobile/android/app/build.gradle` 里的 `versionCode` 和 `versionName`。`versionCode` 必须是递增整数，否则新包装不上。当前源码外壳版本为 `2.8.2`（versionCode `20802`），仓库内 `mobile/android/app/build/outputs/apk/release/app-release.apk` 已用同一签名密钥重打并通过 v2 签名校验（`apksigner verify`）；设置页显示的「外壳版本」以实际安装的包为准，旧安装包仍会保持浅色状态栏。
