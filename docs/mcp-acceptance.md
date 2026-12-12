# MCP 真实协议验收

用于验证 MCP 客户端与真实 stdio 服务端的协议细节，而不是只靠单元测试里的模拟。
自动化部分不依赖网络；接第三方服务端需要本机有对应命令与网络。

## 自动验收

```bash
npm run mcp:acceptance          # 只跑本地 fixture
npm run mcp:acceptance -- --live  # 额外尝试 @modelcontextprotocol/server-everything
```

输出逐项 `PASS` / `FAIL`；`--live` 连不上时打印 `SKIP`，不算失败。有 `FAIL` 时退出码为 1。

覆盖项：

- `initialize` 握手：客户端依次尝试 `2025-06-18` → `2025-03-26` → `2024-11-05`，服务端拒绝某个版本时自动降级；fixture 返回 `2024-11-05`，仍按服务端返回值记录。返回 `capabilities` 与 `serverInfo`。
- `tools/list`：fixture 返回 `echo` / `fail` / `slow` 三个工具及 inputSchema。
- `tools/call`：文本结果与嵌套参数原样透传。
- `fail` 工具返回 `isError`，客户端抛出 `MCP_TOOL_ERROR`，消息可读。
- `slow` 工具超过 `toolTimeoutMs` 时抛 `MCP_TIMEOUT`。
- 服务端输出非 JSON 行时客户端跳过坏行，后续调用仍可用。
- 服务端在处理请求时退出，挂起请求以 `MCP_CLOSED` 结束，`close()` 能回收。
- 不存在的命令在初始化阶段报「启动失败」。

## 手工验收清单

1. 直接跑 fixture，确认它按行收发 JSON-RPC：

   ```bash
   node scripts/fixtures/mcp-echo-server.mjs
   ```

   在 stdin 逐行输入：

   ```json
   {"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}
   {"jsonrpc":"2.0","method":"notifications/initialized","params":{}}
   {"jsonrpc":"2.0","id":2,"method":"tools/list","params":{}}
   {"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"echo","arguments":{"message":"hi"}}}
   {"jsonrpc":"2.0","id":4,"method":"ping","params":{}}
   {"jsonrpc":"2.0","id":5,"method":"unknown/method","params":{}}
   ```

   观察点：`initialize` 返回 `protocolVersion` / `capabilities` / `serverInfo`；
   `notifications/initialized` 不回复；`tools/call` 返回 `content: [{type:"text"}]`；
   `ping` 返回空结果；未知方法返回 `-32601`。

2. 接一个真实第三方服务端：在「工作台 → MCP 服务器」里新增，或直接改配置。
   command/args 指向真实命令（例如 `npx -y @modelcontextprotocol/server-everything`），
   需要环境变量时填 env。保存后点「测试连接」，再在会话里调用一次工具。

   观察点：

   - 首次连接完成初始化握手，握手失败会显示在 `mcpError` 里而不是静默跳过；
   - 工具列表与 `inputSchema` 能展示，白名单过滤前后数量一致可解释；
   - 调用结果透传，`isError` 会变成可读错误；
   - 慢工具按 `toolTimeoutMs` 超时；
   - 关闭会话或删除服务器后子进程被回收（任务管理器里没有残留 node 进程）；
   - 日志与错误信息里不出现 env 值、令牌或 Cookie。

3. 异常路径：

   ```bash
   node scripts/fixtures/mcp-echo-server.mjs --malformed     # 输出非 JSON 行
   node scripts/fixtures/mcp-echo-server.mjs --exit-after-init # 初始化后收到请求即退出
   ```

4. Windows 专用：
   - 配置 `npx` 或 `.cmd` 命令时，客户端会通过 `cmd.exe /d /s /c` 启动；参数里出现 `"`、`%`、`!` 或换行会被拒绝，避免破坏引号或触发展开。
   - 可用一个临时 `.cmd` 包一层 `node server.cjs` 验证；Windows 之外的平台不会走这条路径。
5. 图片结果：MCP 返回 `type: "image"` 时，内置模型 Agent 会把图片写到 `<dataDir>/mcp-images/`，工具结果里返回保存路径；没有配置目录时仍显示“图片结果已省略”。
6. Streamable HTTP：
   - 在「工作台 → MCP 服务器」把传输切到 `Streamable HTTP`，填 `https://…/mcp` 或本机 `http://127.0.0.1:…`；外部明文 http 会被拒绝。
   - 请求头一行一个 `Key: Value`，只保存在本地配置里，接口只回显键名；编辑时留空表示沿用已保存的请求头。
   - 首次 `initialize` 后服务端返回的 `Mcp-Session-Id` 会带到后续请求与 `DELETE` 关闭会话；响应既可以是 `application/json`，也可以是 `text/event-stream`。
   - 网络白名单开启时，HTTP 目标主机必须在白名单内（本机回环除外）。

## 已知限制

- fixture 只实现验收需要的子集，不代表完整 MCP 规范一致性。
- `--live` 依赖 npm 网络与 `@modelcontextprotocol/server-everything` 的发布状态；
  不可用时明确 `SKIP`，不能当作「已验证真实第三方服务端」。
- 本次验收覆盖 stdio 与 Streamable HTTP；旧版 HTTP+SSE 双端点传输不在范围内。
- HTTP 传输不做 OAuth 授权流程；需要认证时由用户自行配置请求头。
