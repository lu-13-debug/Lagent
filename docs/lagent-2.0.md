# Lagent 2.0：斜杠命令、附件与移动端上传

本文件说明 1.5 开发周期里 M3–M6 的用户可见变化、开关、存储与回退方式。协议细节以 `docs/api-contract.md` 为准。

## 功能开关

四个开关都在 `src/ui-flags.ts`，默认打开：

| 开关 | 默认 | 作用 |
| --- | --- | --- |
| `ui.shellV2` | 开 | 2.0 全局外壳：工作台 / 项目 / 运行 / 产物 / Agents，设置在左下 |
| `ui.railWorkbench` | 开 | 右侧工作坞：任务、改动、文件、预览 |
| `ui.slashCommands` | 开 | 输入 `/` 打开命令面板；命令五类来源 |
| `ui.attachments` | 开 | 桌面附件上传、拖拽、粘贴与消息附件 |

回退一个版本时不需要改代码：URL 加 `?ui.shellV2=0`、`?ui.slashCommands=0`、`?ui.attachments=0` 可临时关闭；外观设置里也有对应开关，会写入本地偏好。服务端不做开关判断，旧客户端忽略新字段即可。

## 全局外壳（M7）

- 一级导航只放工作对象：工作台、项目、运行、产物、Agents；设置固定在左下。
- 工具、技能与插件、记忆收进 Agents 的「执行者 / 工具 / 技能 / 记忆」二级 tab；Ctrl+K 仍可直接搜到。
- 术语：会话内页签「当前运行」统一叫「运行」；原来的「报告」页叫「产物」，仍是产物/报告中心。`?view=reports`、`?view=tickets`、`?view=memory` 等旧链接继续可用。完整术语与旧名别名见 `docs/glossary.md`。
- 左栏默认 224px，可折到 56px；小于 1024px 改为抽屉。
- 首页只保留输入框、模板 chip、「需要你」最多 2 条与最近任务最多 5 条；没有数据时整块隐藏。
- 回退：`?ui.shellV2=0` 恢复 1.4.9 的「指挥台 / 更多」导航与旧页面标题，页面功能不复制、不丢失。

## 斜杠命令（M3）

- 输入 `/` 或 `/关键字` 打开面板，分组来源：内置命令、技能、插件命令、MCP 提示、项目 `.lagent/commands/*.md`。
- `↑/↓` 选择，`Tab` 补全为 `/命令 `，`Enter` 执行，`Esc` 关闭并回到输入框。
- 输入 `\/` 发送字面量 `/`；未知命令提示一次后按普通文本发送，不丢消息。
- 技能命令把技能内容作为“指令参考”注入本轮，时间线出现 `skill_invoked` 事件；高风险技能要求单 Agent，并按既有审批规则处理。
- 服务端入口：`GET /api/work/command-palette`；客户端注册表在 `src/commands/registry.ts`，与插件命令选择器共用。

## 附件（M4）

- 入口：输入框回形针、整页拖拽、粘贴；chips 显示进度、失败重试、移除。
- 上传 `POST /api/work/attachments`，二进制请求体，命名/类型/来源放在 `X-Attachment-*` 头。单文件 100 MB，单任务 1 GB，单任务最多 30 个。
- 存储：项目任务落到 `<项目>/.lagent/attachments/<taskId>/`；非项目或远程项目落到 `data/` 下。项目初始化会写 `.git/info/exclude`，附件不会出现在 `git status`。
- 去重：相同 sha256 只存一份 blob，列表保留多个记录；同名文件自动加序号。
- 安全：扩展名 + MIME + 文件头三重校验；可执行文件需二次确认且永不执行；HTML/SVG 以附件或沙箱方式返回。
- Agent 只拿名称、类型、大小、相对路径和文本前 200 行；二进制内容不进提示词。
- 事件：`attachment.added`、`attachment.removed`。
- 只读预览：图片生成本地 webp 预览与缩略图；zip 只列目录；文本给前 200 行。

## 手机上传（M5）

- 手机端 `/m` 的附件面板支持拍照（`capture="environment"`）、相册、文件；9 宫格预览、删除、前移/后移排序。
- 上传走设备令牌：`/api/mobile/attachments`，复用同一附件服务与配额。手机发消息只传附件 id，不传本地路径。
- 后台队列：离线先排队，联网自动续传；上传中可取消，失败可重试；IOS 选择同一文件后清空 input，可重复选择。
- 图片服务端旋转校正、生成 2048 宽 webp 预览、保留原图、剥离 EXIF/GPS；HEIC 通过 `heic-convert` 解码（`worker_threads`，5s 超时），AVIF 由 sharp 处理。
- HEIC 预览限制：单文件超过 30MB 不转码，直接显示「原图 + 元数据」卡；转码失败或超时同样降级。服务端可设 `LAGENT_HEIC_PREVIEW=0` 全局关闭 HEIC 预览，上传与发送不受影响；原图始终保留。
- 微信内置浏览器无法调起相机时提示改用系统浏览器打开。

## 上传取消（D4）

- 桌面上传中可点「取消上传」，手机端「取消上传」同样立即移除 chip；请求中止、预览 URL 释放，未完成的附件不会进入消息。
- 服务端收到中止信号后丢弃本次新建的 blob 与预览文件，不写索引；被其它附件共享的 blob 不会被误删。
- 失败仍保留「重试 / 移除」；取消不是失败，不提供重试。

## 遥测（M6 / D4）

`GET /api/work/telemetry` 返回聚合计数（历史 + 本次进程）：

```json
{
  "startedAt": "2026-12-04T00:00:00.000Z",
  "uptimeMs": 123456,
  "commands": { "ok:skill": 3, "fail:mcp:COMMAND_KIND_INVALID": 1 },
  "attachments": { "upload:ok": 4, "preview:ok": 2 },
  "previews": { "ok": 9, "fail:FILE_NOT_FOUND": 1 }
}
```

只记命令类型、成败与错误码，附件动作与成败，预览成败；不记用户、项目、任务、附件 id、文件名、路径、提示词或任何原文。

事件同时追加写入应用数据目录的 `telemetry/events-YYYY-MM.jsonl`，每行 `{ts,name,props}`；单文件超过 20MB 滚动到 `events-YYYY-MM.1.jsonl`，重启后回放历史再继续计数。事件文件只含 `kind/action/ok/code`，可直接检查或删除；服务不做上报。

## 迁移与回退

- 升级：无数据库迁移；附件目录首次上传时自动创建，`.git/info/exclude` 自动补齐。
- 回退到 1.4.x：旧版本忽略 `attachments`、`command` 字段，消息照常发送，已上传附件留在磁盘，手动删除 `.lagent/attachments/` 即可清理。
- 只回退某个能力：用 URL 参数或外观设置关闭 `ui.slashCommands` / `ui.attachments`，不需要回滚服务端。
- 已知限制：HEIC 预览依赖 `heic-convert`（新增依赖，仅 HEIC 时加载）；超过 30MB 或转码失败只显示元数据卡；远程项目与无项目会话的附件保存在服务端 data 目录，不随项目移动；手机端未在真机验证相机调起，建议发布前补一次真机冒烟。
