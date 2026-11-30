# 手机后台通知（Web Push）

P1-3 给手机端 PWA 加了 Web Push：任务进入「需要你 / 完成 / 失败」时，即使浏览器在后台也能收到系统通知。默认不订阅；用户必须在手机设置里主动开启。

实现不依赖第三方包：使用 `node:crypto` 完成 RFC 8291（aes128gcm）载荷加密与 RFC 8292（VAPID）鉴权。

## 开关与密钥

| 环境变量 | 作用 |
| --- | --- |
| `LAGENT_WEB_PUSH=0` | 关闭 Web Push。配置接口仍可用但 `enabled=false`，订阅返回 `503 PUSH_DISABLED`。 |
| `LAGENT_VAPID_SUBJECT` | VAPID 联系人，`mailto:` 或 `https:`；默认 `mailto:lagent@localhost`。 |
| `LAGENT_VAPID_PRIVATE_KEY` | 可选，base64url 的 PKCS8 P-256 私钥。不设置时自动生成并保存到数据目录。 |

不设置 `LAGENT_VAPID_PRIVATE_KEY` 时，服务端首次读取配置会生成 VAPID 密钥并写入 `data/web-push-vapid.json`（权限 0600）。换机迁移时把该文件一起带走，否则旧订阅会因公钥变化而失效。

## 接口

全部走设备凭证（`Authorization: Bearer <deviceToken>`），并纳入云端移动接口白名单。

```http
GET  /api/mobile/push/config
POST /api/mobile/push/subscribe
POST /api/mobile/push/unsubscribe
```

`GET /config`：

```json
{ "enabled": true, "publicKey": "<base64url 65 字节 P-256 公钥>", "subscriptions": 1 }
```

`POST /subscribe`：

```json
{ "subscription": { "endpoint": "https://…", "keys": { "p256dh": "…", "auth": "…" } } }
```

- `endpoint` 必须是 HTTPS，最长 2048；`p256dh` 必须解码为 65 字节且以 `0x04` 开头；`auth` 必须是 16 字节。
- 每个账号/工作区最多 20 个订阅，超出时清理最久未更新的。
- 同一端点重复提交是幂等的，更新密钥但不新增记录。

`POST /unsubscribe`：`{ "endpoint": "https://…" }`，只删除当前归属的订阅。

## 发送规则

- 只在注意力事件带 `notify: true` 时发送，即「需要你 / 完成 / 失败」；静音、安静时段、30 秒完成合并等规则沿用桌面通知设置。
- 推送内容：`title`、`body`、`url`、`threadId`。`url` 优先 `/m?ticket=<ticketId>`，没有工单时退回 `/m?tab=inbox`；`threadId` 只用于合并同一线程的通知。
- 不发送提示词、命令、文件内容、执行日志或密钥；开启「只显示通用文案」后，`body` 使用通用文案。
- 载荷上限按 3800 字节检查，超出时缩短正文。
- 推送响应 404/410 立即删除订阅；其它失败累计 5 次后删除；网络异常只记日志，不影响注意力记录。

加密与鉴权：

- 每次发送生成一次性 P-256 ECDH 密钥，按 RFC 8291 派生 CEK/NONCE，AES-128-GCM 加密并附加 16 字节认证标签。
- 请求头 `Authorization: vapid t=<ES256 JWT>, k=<公钥>`；JWT 的 `aud` 是推送端点 origin，`exp` 12 小时，`sub` 来自 `LAGENT_VAPID_SUBJECT`。
- 请求体按 RFC 8188 组织：`salt(16) | rs=4096(4) | idlen=65(1) | 临时公钥(65) | 密文`。

## Service Worker 与界面

- `public/sw.js` 只处理 `push` 与 `notificationclick`，不拦截页面请求、不做离线缓存。
- 同线程通知使用固定 `tag`（`lagent-thread-<id>`），避免「需要你 → 完成」堆一屏；点击通知会复用已打开的同源窗口并导航到深链。
- 手机「设置 → 后台通知」按钮请求通知权限、注册 `/sw.js`、用服务端公钥订阅并把订阅提交给服务端；关闭时先在服务端退订再取消浏览器订阅。
- iPhone 需要先把 Lagent「添加到主屏幕」，从主屏幕打开后再开启；iOS 16.4 以下不支持 Web Push。
- 通知权限被浏览器拒绝时，界面提示去浏览器设置放行，不反复弹窗。

## 云端说明

云端使用账号级工作区，每个工作区各自生成 VAPID 密钥与订阅记录。用户在多个云端账号之间切换时，浏览器订阅会绑定第一次订阅时的公钥；切换账号后需要先关闭再重新开启后台通知。后续若需要多账号共用，应把 VAPID 密钥提升为部署级配置。

## 测试

```bash
node --test server/web-push.test.js server/push-routes.test.js server/push-attention.test.js
```

覆盖：

- 订阅校验（HTTPS、65 字节公钥、16 字节 auth）、上限与退订归属。
- 按 RFC 8291 在测试端解密，核对加密结果；验证 VAPID JWT 的 ES256 签名与 `aud`。
- 404/410 清理、连续失败上限、关闭时不发请求。
- 路由的设备认证、配置、订阅/退订与 `LAGENT_WEB_PUSH=0`。
- 注意力通知只推送需提醒状态、URL 深链、静音与完成合并。
