# 技能与插件来源

「技能与插件」页有两条独立的安装通道。先分清它们，再决定装什么。

| 通道 | 安装位置 | 谁能用 | 适合 |
| --- | --- | --- | --- |
| **技能清单** | 项目或全局 `.claude/skills` | Claude Code 原生 + 内置 Lagent（`read_skill`） | 单个可复用的做法、检查表、模板 |
| **自建插件市场** | 工作区 `.lagent/plugins` + `.claude/skills` | 内置 Lagent + 本机 Claude Code | 官方精选的技能、命令模板、MCP 连接器组合 |
| **Claude Code 插件市场** | 由本机 Claude Code CLI 管理 | Claude Code 插件体系 | 完整 Claude 插件（含 hooks、安装命令） |

技能清单的条目写在 `server/work/skills/catalog.json`，安装时固定记录来源 commit。自建插件市场由 Lagent 服务端托管包与目录，客户端只下载和校验；Claude Code 插件市场只读取 CLI 状态，Lagent 不复制也不执行插件代码。

## 一、内置技能清单

当前 45 条，主要按四类组织；另有数据（1 条）与上下文（2 条）：

| 分类 | 数量 | 代表技能 | 典型触发 |
| --- | --- | --- | --- |
| 设计与视觉 | 9 | 视觉设计基础、设计系统、交互设计、响应式、可访问性、品牌落地页、hallmark | 「页面难看」「做个官网」「别像 AI 做的」 |
| 后端与架构 | 9 | API 设计、架构模式、微服务、Node 后端、TypeScript 进阶、PostgreSQL、FastAPI、OpenAPI | 「加个接口」「怎么建表」 |
| 代码开发与审查 | 12 | TDD、完成前验证、系统化调试、代码审查、JS 测试、写/执行计划 | 「写测试」「不知道哪坏了」「规划一下」 |
| 文档与协作 | 12 | PPT 整体设定、幻灯片规格、视觉资产、质量检查、参考稿分析、ADR | 「做个 PPT」「照这个模板做」 |

清单里的 `description` 是写给模型看的触发说明，安装后中文描述会替换 `SKILL.md` 里的英文描述，并进入内置模型的系统提示。改清单时优先把「用户会怎么说」写进去，而不是只写能力名。

安装位置：

- 默认装到项目 `.claude/skills`，只对当前项目生效。
- 勾选「全局」后装到 `~/.claude/skills`，所有项目可用。
- 低、中风险技能安装后默认启用；高风险技能只登记、默认停用，需要手动启用。

## 二、自建插件市场

界面路径：**技能与插件 → 插件市场**。

插件包是 Lagent 原生扩展包，可包含技能、命令模板和 MCP 连接器配置。包由 Lagent 服务端托管，桌面端默认从 `https://lagent.site` 读取；云端实例直接读共享目录 `data/market`，不依赖本机 Claude Code。

### 发布（只有维护者）

1. 在插件目录写好 `lagent-plugin.json`、`skills/<name>/SKILL.md`、`commands/*.md` 等文件。
2. 本地校验并打包：

   ```bash
   node scripts/market-publish.mjs ./my-plugin --dry-run
   ```

3. 配好服务端 `LAGENT_MARKET_ADMIN_TOKEN` 后正式发布：

   ```bash
   node scripts/market-publish.mjs ./my-plugin \
     --server https://lagent.site \
     --token "$LAGENT_MARKET_ADMIN_TOKEN" \
     --changelog "首个版本"
   ```

同版本号内容不同会被拒绝；改内容必须升版本号。包文件和索引在 `data/market/`，备份与恢复按普通数据目录处理。

### 安装与启用

- 项目级装到 `<项目>/.lagent/plugins/<name>`，账号全局装到 `~/.lagent/plugins/<name>`；云端全局使用该账号自己的 home。
- 技能同时复制到 `.claude/skills`，所以 Claude Code 仍能直接看到；内置模型通过注册表注入索引并用 `read_skill` 读正文。
- 命令模板出现在输入框左侧的「命令」选择器里，插入后仍可修改再发送。
- MCP 连接器安装后**默认停用**，需要在「已安装插件」里点「启用 MCP」；停用插件时其 MCP 会一起停。
- 更新会按新版本重装，旧插件目录备份到 `.lagent/plugin-backups`；卸载会备份技能与插件目录后清理注册表。

### 安全边界

- 每个包有整体 sha256 和逐文件 sha256，安装前校验；不一致直接拒绝。
- 包内只允许普通相对路径，拒绝符号链接、`.env`、私钥、`.git`、`node_modules`。
- MCP 命令只允许 node/npx/python/uvx/bunx 等白名单；环境变量只带键名，值由用户自己填。
- 不执行插件里的脚本，也不执行 Claude Code 插件的 hooks。
- 同名技能冲突时默认拒绝，用户显式选择「覆盖同名技能并安装」才会备份旧目录后覆盖。

## 三、Claude Code 插件市场

界面路径：**技能与插件 → 来源 → 添加 GitHub marketplace**。

1. 填 `owner/repo` 或 `https://github.com/owner/repo`。
2. 点「添加市场」，等待 CLI 返回市场名称。
3. 回到「插件市场」标签，点「刷新市场」，搜索并安装需要的插件。
4. 带安装命令的插件会先显示命令与 `sha256`，确认后才执行。

服务端等价操作是 `claude plugin marketplace add <owner/repo> --json --scope user`，由本机 Claude Code CLI 执行。

### 推荐来源

| 来源 | 地址 | 内容 | 说明 |
| --- | --- | --- | --- |
| 官方社区市场 | `anthropics/claude-plugins-community` | 官方社区插件索引 | Apache-2.0，只读镜像，优先选这个 |
| wshobson 插件集 | `wshobson/agents` | 包含 ui-design、pptx-deck-creation、backend-development 等插件集的 marketplace | MIT；内置清单里的多数技能来自这里 |
| Superpowers 市场 | `obra/superpowers-marketplace` | 开发方法论、TDD、调试、计划类插件 | 与 `obra/superpowers` 技能配套；许可证见仓库 |
| Trail of Bits 精选 | `trailofbits/skills-curated` | 社区审核过的安全与工程插件 | 许可证见仓库 |

添加后市场里的插件并不都适合生产环境。装之前先点「详情」看它包含的 skills、commands、hooks 和安装命令，再决定是否启用。

## 四、安全边界

- 插件可以包含 hooks 和安装命令，安装命令的 `sha256` 必须由人核对；Lagent 不会代签。
- 技能安装只复制文件并读取 `SKILL.md`，**不执行技能里的脚本**。
- 云端的连接器、Webhook 等能力可能不可用，插件市场依赖本机 Claude Code CLI，云端模式下会明确显示不可用。
- 不要按 GitHub star 数排序选插件；优先官方来源和可追溯作者的仓库。

## 五、排错

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 插件市场显示「本机没有可用的 Claude Code CLI」 | 未安装或未登录 Claude Code | 安装并登录后点「刷新市场」 |
| 添加市场失败 | 地址不是 marketplace 仓库 | 确认仓库根目录有 `.claude-plugin/marketplace.json` |
| 技能装完显示「未安装」 | 清单 `name` 与 `SKILL.md` 的 `name` 不一致 | 以预览里显示的真实名称为准，改 `catalog.json` |
| 预览提示超过文件或体积限制 | 整个仓库过大 | 改用仓库内的子目录，或走插件市场 |
| 内置模型没用到技能 | 技能未启用，或已装超过 20 个被截断 | 在「已安装」里启用；装得多时优先保留当前项目要用的 |
