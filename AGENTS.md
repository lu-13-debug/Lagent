# AGENTS.md

给在本仓库工作的 Agent 的工程规则。优先遵守本文件；与其它说明冲突时，以更保守、更小的改动为准。

## 先理解，再动手

- **先复用再重写**。新增实现前，先搜同名能力、现有模块与 `server/application/`、`server/adapter/` 的分层；不建平行实现。
- **先读再改**。改动 `git`、审批、凭据、路径解析、执行器、远程节点时，先读对应文档与测试：`docs/orchestrator.md`、`docs/second-computer.md`、`docs/connectors.md`、`docs/api-contract.md`、`server/work/*.test.js`。
- **保持小步**。一次只做一件事；能用一个函数解决就不要引入新层。不要顺手重构无关代码。

## 代码风格

- 文件名描述内容，禁止 `helpers.js`、`utils.js`、`common.js`、`misc.js`。
- 注释只在代码说不清时写，尽量一行；不写复述代码的注释，也不留大段被注释掉的代码。
- 错误信息面向用户，写清“发生了什么、怎么办”；内部错误用 `code` 区分，不把堆栈或密钥返回给前端。
- 服务端使用 ESM、`node:` 前缀导入；前端沿用现有 React + TypeScript 风格，不新增状态管理库。
- 新增依赖前先证明标准库或现有依赖做不到；CLI 保持零依赖。

## 一等公民

所有改动都要考虑这些场景，不能只在“Windows + git 仓库 + 本机执行器”下成立：

- Windows / macOS / Linux：路径分隔符、大小写、盘符、UNC、编码（Windows 命令输出可能是 GBK）。
- 远程节点：项目可能不在服务器上，远程路径只在该节点执行；不要假设 `fs` 能读到文件。
- 手机 / PWA：窄屏、触摸、无悬停、系统通知权限。
- 非 git 文件夹：git 操作失败要降级，不要让整个项目不可用。
- 云端模式：Webhook、连接器等能力在云端可能明确不可用，返回结构化错误而不是 500。

## 质量闸门

- 提交前运行 `npm run check:changed`（类型 + 架构 + 棘轮 + 测试）；不用 `--no-verify` 绕过。
- `npm run gate:arch` 包含两层：
  - `scripts/check-architecture.mjs`：`server/application/` 不得依赖框架、数据库、子进程、文件系统或网络。
  - `scripts/check-ratchets.mjs`：行数、超大文件数、同步文件操作、越界 `execFileSync` 等只能变好。
- 棘轮不是禁止，而是“不许变差”。确实需要放宽时，在同一处改动里下调 `config/*-baseline.txt` 并在提交说明里写理由。
- 新路由要有契约与测试；改接口时同步 `docs/api-contract.md` 与前端类型。

## 测试规则

- 一个不变量胜过十个例子：测状态转换、安全边界、持久化与并发，而不是按钮文案和类名。
- 测试必须调用真实代码；不要复制实现到测试里再断言副本。
- 期望值硬编码；修复回退时必须让测试失败。
- 新增能力默认关闭或保守默认，并补一条“关闭时行为不变”的测试。
- 涉及路径、审批、凭据的修复，至少覆盖 Windows 路径与越界输入。

## 安全与提交

- 不提交密钥、`.env`、凭据文件、`data/` 下的运行数据；日志与错误信息里不能出现令牌、Cookie、提示词全文。
- 审批仍然是人做的决定；自动化只能提出、不能代签。
- 没有明确要求不要 `commit` / `push`；不要改写他人历史。
- 提交信息写清用户可见的变化与风险；需要时附上 `Co-Authored-By: Claude Code <noreply@anthropic.com>`。
