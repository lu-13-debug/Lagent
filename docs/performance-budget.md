# 性能预算、灰度与回退

本页把「性能」从口头要求变成可检查的预算，并规定超预算时怎么灰度、怎么回退。数值是桌面端（Electron，Windows 11，中端独显/集显）的目标值，不是硬性基准；每次大改在 `npm run check:changed` 之外至少测一次。

## 一、预算

| 指标 | 预算 | 测量方式 |
| --- | --- | --- |
| 冷启动到可输入 | ≤ 2.5s（本地服务已就绪） | 启动计时；主窗口 `did-finish-load` 到输入框可聚焦 |
| 一级导航切换 | ≤ 120ms | React Profiler 或 Performance 面板，工作台 / 项目 / 运行 / 产物 / Agents 互切 |
| 会话首屏（100 条事件） | ≤ 300ms | 打开已有会话，时间线首帧 |
| 事件增量渲染 | ≤ 16ms / 批 | 运行中追加事件，长任务列表用 `VirtualRows` |
| 右坞切换 tab | ≤ 50ms | 需要你 / 文件 / 任务 / 改动 / 追问互切 |
| 设置页打开 | ≤ 150ms | 从导航进入设置 |
| 内存（空闲 10 分钟后） | ≤ 450MB 渲染进程 | 任务管理器或 `process.memoryUsage()` |
| 后端 `/api/work/bootstrap` | ≤ 400ms（本地，1000 工单） | `curl -w '%{time_total}'` |
| 评测报告列表 | ≤ 500ms（1000 条记录） | 评测页首屏 |

超过预算 20% 视为回归；超过 50% 阻断合并。

## 二、测量入口

- 前端：Chrome DevTools Performance / React Profiler；Electron 里用 `Ctrl+Shift+I`。
- 后端：`server/work/telemetry.js` 的快照与 `/api/metrics`；慢请求看日志里的 `durationMs`。
- 事件流：`GET /api/work/events` 的 SSE 帧间隔；前端 `seq` 续传是否造成重复渲染。
- 列表：`VirtualRows` 只渲染可视区；新增长列表必须复用它，或在 PR 说明为什么不用。

## 三、灰度

1. 新能力默认挂在现有开关后：`ui.shellV2`、`ui.railWorkbench`、`ui.slashCommands`、`ui.attachments`；新增开关放 `src/ui-flags.ts`，默认关闭。
2. 服务端行为用环境变量分层：`LAGENT_*` 开关默认保持旧行为；需要数据迁移的先双写再切换读路径。
3. 先在本机与一台远程节点跑一周；没有 P1 问题再默认打开。
4. 灰度期间保留旧路径至少一个版本，不删除旧 API 字段与旧 URL 参数。

## 四、回退

| 变化 | 回退方式 | 数据影响 |
| --- | --- | --- |
| 2.0 外壳 | URL 加 `?ui.shellV2=0` | 无，旧导航恢复 |
| 右坞 | `?ui.railWorkbench=0` | 无，主区功能仍在 |
| 斜杠命令 | `?ui.slashCommands=0` | 无，输入按普通文本发送 |
| 附件 | `?ui.attachments=0` | 已上传附件仍保留 |
| 新服务端能力 | 关掉对应 `LAGENT_*` 开关并重启 | 迁移列保留，读路径回旧字段 |
| 坏版本 | 安装上一版安装包；数据目录不降级 | 新列/新表保留，旧版忽略 |

回退后必须确认：登录态、项目列表、最近会话、审批队列、附件与产物仍可打开；不能只看首页。

## 五、PR 检查清单

- [ ] 新增长列表使用 `VirtualRows` 或说明豁免理由。
- [ ] 新增全局状态不放在每次事件都重渲染的组件顶层。
- [ ] 新增接口有分页或上限；没有上限的查询不允许进主路径。
- [ ] 新增开关默认关闭，并在本页「回退」表补一行。
- [ ] 大改附一次性能测量结果（截图或数字），不写「感觉更快」。

## 关联

- `src/ui-flags.ts` — 前端开关
- `server/work/telemetry.js` — 后端遥测
- `src/components/VirtualRows.tsx` — 长列表窗口化
- `docs/lagent-2.0.md` — 2.0 开关与回退
