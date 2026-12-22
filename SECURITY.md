# 安全策略 / Security Policy

## 支持版本 / Supported versions

| 版本 / Version | 是否接收安全修复 / Security fixes |
| --- | --- |
| 2.x（当前 / current） | 是 / Yes |
| < 2.0 | 否 / No |

## 报告漏洞 / Reporting a vulnerability

请**不要**在公开 Issue 里贴出可利用细节、真实密钥、用户数据或绕过步骤。
Please **do not** publish exploit details, real credentials, user data, or bypass steps in public issues.

- 推荐 / Preferred: GitHub Security Advisories（私密报告 / private report）：
  https://github.com/lu-13-debug/Lagent/security/advisories/new
- 报告中请尽量包含 / Please include: 受影响版本、操作系统、最小复现步骤、影响范围、是否涉及密钥或跨账号数据。版本、OS、minimal reproduction、impact、whether credentials or cross-account data are involved.

## 处理流程 / Process

1. 收到报告后确认并在私密 Advisory 中沟通（通常 3 个工作日内）。
2. 评估严重级别并准备修复与回归测试。
3. 发布修复版本后按需公开说明，避免在修复前披露可利用细节。

We aim to acknowledge reports within 3 business days, prepare a fix with regression tests, and coordinate disclosure after a fixed release is available.

## 范围 / Scope

- 服务端认证、会话/设备令牌、审批与权限边界、路径遍历、命令注入、SSRF、密钥意外落盘或进入沙箱/日志。
- 云端计量、模型白名单、节点令牌、跨账号数据隔离。
- 不接收：依赖上游未修复且本项目未暴露的问题、仅影响本地开发调试且无安全影响的配置差异、社会工程。

## 设计约束 / Design commitments

- 默认关闭的高风险能力（如离线队列、领域包、记忆底座、沙箱配置）关闭时不应改变既有行为。
- 密钥不进入沙箱子进程环境变量，不写入离线队列或评测基线；删除记忆支持硬删除原始事件并传播到精选笔记。
- 不静默修改 `~/.claude/settings.json` 或 `~/.codex/config.toml`；模型接入相关页面只提供用户手动复制的配置片段。
- 远程节点默认按登记的工作区目录白名单执行；能力缺失时回退内置模型或明示不可用。
