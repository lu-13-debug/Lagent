# Lagent 自建插件市场设计

日期：2026-12-02
状态：第一期已实现

## 目标

给 Lagent 一个不依赖本机 Claude Code CLI 的插件市场：

- 官方精选目录，插件包托管在 Lagent 服务端。
- 插件是 Lagent 原生扩展包，可包含技能、命令/提示词模板、MCP 连接器配置。
- 桌面端与云端都能浏览、安装、启停、更新、卸载。
- 内置 Lagent 引擎直接消费插件内容；技能同时落到 `.claude/skills`，Claude Code 仍可使用。
- 安装前校验包摘要与逐文件哈希；MCP 连接器默认停用，由用户手动启用。

## 非目标（第一期）

- 不做第三方上传、评分、下载量、支付。
- 不执行插件里的任意脚本或 hooks。
- 不做工作流模板组件。
- 不为 Codex、OpenCode、DSH 生成适配配置。

## 总体架构

```text
发布脚本 scripts/market-publish.mjs
  → POST /api/market/publish（管理员令牌）
  → server/work/market 校验、打包摘要、落库

市场服务端（现有 server，新增 server/work/market/）
  ├─ manifest.js  清单校验、名称/版本/路径规则
  ├─ package.js   确定性 zip 打包、安全解压、哈希
  ├─ store.js     共享目录 data/market/index.json + packages/
  └─ service.js   目录、安装、启停、更新、卸载、命令与 MCP 接入

客户端（桌面本地 server / 云端 per-user server）
  ├─ /api/market/*       目录与包（桌面转发到 LAGENT_PLUGIN_MARKET_URL）
  └─ /api/work/market/*  安装生命周期（写当前账号/项目工作区）
```

桌面端默认从 `https://lagent.site` 读取插件市场；云端实例直接读共享的 `data/market`。
安装记录写各自的 SQLite（`work-plugin`、`work-command`），插件文件写工作区。

## 包格式

```text
example-pack/
  lagent-plugin.json
  skills/<name>/SKILL.md
  commands/<name>.md
  README.md
  LICENSE
```

```json
{
  "schema": 1,
  "name": "example-pack",
  "version": "1.0.0",
  "displayName": "示例插件包",
  "description": "给模型看的触发说明",
  "author": "lagent",
  "license": "MIT",
  "minLagent": "1.4.0",
  "components": {
    "skills": [{ "name": "demo", "description": "……", "path": "skills/demo" }],
    "commands": [{ "name": "demo", "description": "……", "file": "commands/demo.md" }],
    "mcp": [{ "name": "demo-mcp", "command": "npx", "args": ["-y", "pkg"], "envKeys": ["DEMO_KEY"] }]
  }
}
```

约束：

- 包名 `^[a-z0-9][a-z0-9._-]{1,63}$`，版本 SemVer，许可证必填。
- 包内文件只允许相对路径；拒绝 `..`、绝对路径、盘符、符号链接。
- 单包最大 25MB、1000 个文件、单文件 4MB、解压总计 20MB。
- 拒绝 `.git`、`node_modules`、`.env`、私钥类文件。
- MCP 命令只允许现有白名单（node/npx/python/uvx/bunx 等）；环境变量只允许键名。

## 数据模型

```text
market index.json
  plugins[name] = {
    name, displayName, description, author, license, tags,
    latest, versions[version] = {
      version, digest, size, fileCount, publishedAt, changelog, minLagent,
      manifest, files[{path, sha256, size}]
    }
  }

work-plugin
  id, pluginId, name, displayName, description, version, digest,
  scope: 'project' | 'global', projectId?, ownerId,
  enabled, targetPath,
  components: { skills[{name, description, targetPath, files}],
                commands[{id, name}], mcp[{name, id, enabled}] },
  source: { type: 'market', url }, files, installedAt, updatedAt, missing?

work-command
  id, pluginId, name, description, body, scope, projectId?, ownerId,
  enabled, createdAt, updatedAt
```

插件文件落盘：

- 项目级：`<项目>/.lagent/plugins/<name>/`
- 账号级：`~/.lagent/plugins/<name>/`（云端是账号自己的 home）
- 技能同时复制到 `<项目或 home>/.claude/skills/<skill>/`，供 Claude Code 与内置模型读取。
- 云端账号的 global 作用域使用 per-user `data/cloud/users/<id>/home`，避免跨账号共享。

## API

```text
GET    /api/market/plugins?q=           目录
GET    /api/market/plugins/:name        插件详情（含版本与组件）
GET    /api/market/packages/:name/:version.zip
POST   /api/market/publish              发布（Authorization: Bearer <token>，application/zip）

GET    /api/work/market/installed
POST   /api/work/market/install         { name, version?, scope, projectId?, onConflict? }
POST   /api/work/market/:id/enable
POST   /api/work/market/:id/disable
POST   /api/work/market/:id/update
POST   /api/work/market/:id/mcp         { enabled }
DELETE /api/work/market/:id
GET    /api/work/commands?projectId=
```

## 安装流程

1. 按名称取版本元数据；校验 `minLagent`。
2. 下载或读取 zip，校验整体 sha256。
3. 安全解压到临时目录，校验逐文件 sha256 与清单。
4. 检查技能目标冲突：已有非本插件技能时，返回 `plugin_skill_exists`，要求先卸载或显式覆盖。
5. 原子安装插件目录；技能复制到 `.claude/skills`；命令写 `work-command`；MCP 写 `mcp-servers-v1:<ownerId>`，默认停用。
6. 写 `work-plugin` 注册表；失败时回滚本次新建的技能目录与插件目录。
7. 更新等同于按最新版本重装；旧版本目录备份到 `.lagent/plugin-backups`。

## 运行时

- 内置模型技能索引：`skillService.enabledForProject` + 市场服务 `enabledSkillsForProject`，去重后最多 20 条。
- `read_skill` 继续使用 `.claude/skills` 路径，因此模型限制不变。
- 命令模板通过 `/api/work/commands` 提供给输入框旁的「命令」选择器，插入正文后由用户确认发送。
- MCP 只在用户启用后进入 `loadMcpServers`，与现有客户端能力一致。

## 安全

- 发布接口必须配置 `LAGENT_MARKET_ADMIN_TOKEN`，否则 403。
- 目录只读；包下载附带 `X-Lagent-Digest`。
- 不执行插件内容；MCP 默认停用；安装时展示命令与摘要。
- 云端安装受账号隔离与现有请求限流约束；单账号最多安装 50 个插件。
- 路径校验与 zip 解压沿用技能安装器的边界规则。

## 测试

- 清单：非法名称、版本、路径穿越、MCP 命令白名单。
- 打包：确定性 digest、逐文件哈希、zip 路径穿越/符号链接拒绝。
- 安装：项目级、全局、冲突、更新、卸载、缺失标记、MCP 默认停用。
- 路由：发布鉴权、目录、安装、命令列表。
- 手工：桌面安装后 Claude Code 可见技能；内置模型能 `read_skill`。

## 分期

- 第一期（本次）：上述全部。
- 第二期：第三方上传与审核、签名、Codex/OpenCode 适配、自动更新策略。
