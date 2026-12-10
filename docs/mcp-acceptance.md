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

- `initialize` 握手：`protocolVersion` 为 `2024-11-05`，返回 `capabilities` 与 `serverInfo`。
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

## 已知限制

- fixture 只实现验收需要的子集，不代表完整 MCP 规范一致性。
- `--live` 依赖 npm 网络与 `@modelcontextprotocol/server-everything` 的发布状态；
  不可用时明确 `SKIP`，不能当作「已验证真实第三方服务端」。
- 本次验收只覆盖 stdio 传输；HTTP/SSE 传输不在范围内。
