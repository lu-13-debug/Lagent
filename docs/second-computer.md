# 第二台电脑（本机执行节点）

P1-4 让 Lagent 可以用另一台电脑上的 CLI 执行项目任务：那台电脑运行 `desktop/node-host.mjs`，扫描本机的 Claude Code / Codex 等 Agent，长轮询领取任务并在本地执行，过程与结果回传主电脑或云端。默认不启用，必须在设置页生成配对码并在那台电脑上手动启动。

## 接入流程

1. 在主电脑「设置 → 第二台电脑」点「生成配对码」。配对码 10 分钟有效，最多可注册 5 次。
2. 在第二台电脑的 Lagent 源码目录运行：

   ```bash
   LAGENT_NODE_URL=https://lagent.site \
   LAGENT_NODE_PAIRING_CODE=ABCD2345 \
   node desktop/node-host.mjs
   ```

   也可以把配对码写入 `<stateDir>/pairing-code.txt`；注册成功后节点会自动删除该文件。`LAGENT_NODE_STATE` 默认是 `~/.lagent-node`。
3. 节点注册成功后拿到长期令牌并写入 `node-state.json`（0600）。之后重启、断网重连都优先用令牌续注册，保持同一个 `nodeId`，不需要重新配对。
4. 回到主电脑刷新「已连接的电脑」，那台电脑上的 Agent 会以执行器出现在执行器列表里；项目可以绑定到该节点上的目录。

云端模式下，首次注册也可以用已登录的 Cookie（`LAGENT_NODE_COOKIE` 或 `<stateDir>/session-cookie.txt`）代替配对码。

## 工作目录白名单

节点注册时上报允许的目录：

| 环境变量 | 作用 |
| --- | --- |
| `LAGENT_NODE_WORKSPACE` | 默认工作目录，默认 `~/Lagent Workspace` |
| `LAGENT_NODE_WORKSPACES` | 额外目录，按系统路径分隔符拆开（Windows 为 `;`，macOS/Linux 为 `:`） |
| `LAGENT_NODE_PAIRING_CODE` | 首次注册的配对码 |

- 声明目录本身及其子目录可以执行；其它路径返回 `403 NODE_WORKSPACE_NOT_MAPPED`，Agent 任务与文件预览/下载都会被拒绝。
- 桌面端导入文件夹时，用户在系统对话框里选中的目录会自动追加到白名单（写入 `<stateDir>/workspaces.json` 并通知服务端），终端用户不需要手动配置环境变量；环境变量仍可用于预置或批量配置。
- 未上报任何目录的旧节点保持原有兼容行为（不限制）；新版节点应尽量显式上报。
- 最多 20 个目录，每个最长 500 字符；重复与空值会被忽略。

## 离线与重连

| 环境变量 | 默认 | 作用 |
| --- | --- | --- |
| `LAGENT_NODE_OFFLINE_GRACE_MS` | `300000`（5 分钟） | 节点掉线后排队任务的保留时长；设为 `0` 恢复「掉线立即失败」 |

- 节点 90 秒没有心跳视为离线；排队中的任务保留，等待同一 `nodeId` 重连。
- 重连后任务按原顺序接回队列，已经执行中的任务不受影响。
- 宽限期结束仍未重连，任务标为 `failed`，错误为「本机节点离线超时，任务未执行」。
- 节点进程重启后，上一进程遗留的「运行中」任务在第一次注册时标为失败（「本机节点已重启，原任务中断」），不会永远转圈；同一进程因令牌刷新重连不受影响。
- 服务正常关闭时也保留排队任务，节点重连后继续。

## 项目与远程路径

- 导入远程项目：`POST /api/work/projects`，body 为 `{ "nodeId": "...", "path": "D:\\work\\demo", "name": "可选" }`。服务器不校验该路径是否存在，只要求是绝对路径。
- 绑定现有项目：`PUT /api/work/projects/:id/remote`，body 为 `{ "nodeId": "...", "path": "D:\\work\\demo" }`。可通过 `DELETE` 解除绑定；纯远程导入的项目不能只解除绑定，需删除后重新导入。
- 派发给该节点上的执行器时，`executorInput.workspace` 自动使用 `nodePath`；本机执行器仍使用项目原来的本地路径。远程导入的项目只能由该节点上的执行器执行，选本机执行器会返回 409。
- 远程项目不在服务器上，项目文件列表/预览返回 `409 PROJECT_REMOTE`，请在拥有文件的那台电脑上查看。
- 受管回合（Lagent 主控）在远程项目里只把执行步骤绑定到项目工作区；主控的拆解与汇总不读写文件，不挂服务器侧工作区，避免服务器拿远程路径在本机执行。
- 远程项目暂不支持自动的 git 工作树隔离；需要隔离时请在那台电脑上自行使用 `git worktree`。

## 管理接口

```http
POST /api/node/pair                 # 生成配对码，需要登录
POST /api/node/register             # 配对码 / 节点令牌 / 登录会话三选一
POST /api/node/workspaces           # 节点用自身令牌追加用户选中的允许目录
GET  /api/node/next?wait=25&kind=agent|file
POST /api/node/jobs/:id
POST /api/node/files/:id
GET  /api/work/nodes                # 节点清单、在线状态、Agent 与允许目录
```

节点令牌 180 天有效，由 `LAGENT_NODE_SECRET` 或数据目录的 `node-secret` 文件签名；轮换密钥会让所有节点令牌失效，需要重新配对或重新登录注册。

## 安全边界

- 配对码只在内存里保存，10 分钟过期、最多 5 次，生成接口必须先通过身份校验。
- 节点只能领取自己账号工作区的任务；服务器不向节点下发密钥、Cookie 或其它项目的内容。
- 文件回传落盘到临时目录，只能领取一次，过期或重复上传返回 404。
- 远程路径只用于该节点执行器；不要把未声明目录填进绑定，节点会直接拒绝。
- 远程项目的文件浏览（列目录、搜索、预览）也由节点执行：节点收到 `{op:'list'|'search'|'preview', workspace, path|query}`，路径按项目根目录校验后返回 JSON；节点在线才能浏览，1.4.7 起注册时上报 `features:['files','files-list']`。
- 远程项目里的 Lagent 主控不读写那台电脑上的文件，只负责拆解、派活和汇总；真正的文件操作由该节点上的执行器完成。

## 测试

```bash
node --test server/work-node-remote.test.js server/work-node.test.js
```

覆盖：配对码生成/过期/次数、令牌续注册、工作区白名单（Agent 与文件请求）、离线宽限与超时失败、重连接回排队、远程项目导入与绑定路径映射、远程文件列表/搜索/预览与节点离线提示、远程项目里主控的只读边界。