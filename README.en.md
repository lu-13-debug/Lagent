# Lagent

[English](README.en.md) | [简体中文](README.md)

[![CI](https://github.com/lu-13-debug/Lagent/actions/workflows/ci.yml/badge.svg)](https://github.com/lu-13-debug/Lagent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-green.svg)](LICENSE)
[![Security Policy](https://img.shields.io/badge/security-policy-blue.svg)](SECURITY.md)

Lagent is a multi-agent command console for individuals and small teams. It connects local agents such as Claude Code, Codex, and DeepSeek Harness, breaks a project goal into steps, dispatches work to the right agents, and records each change so any agent can understand what changed and what comes next.

The Windows desktop client can connect either to a deployable cloud account service or to a local service at `http://127.0.0.1:3001`. When connected to the cloud, each account has its own projects, conversations, approvals, and usage records. When connected locally, it works as a local-first workspace.

> **Interface scope**: the main UI is focused on agent orchestration and project collaboration. Legacy analysis/report/quota pages are no longer exposed in the main UI, while their server APIs remain available for API callers and tests.

## Highlights

- **Multi-agent orchestration**: single-agent, relay, and multi-agent modes with explicit budgets, approvals, and handoff contracts.
- **Attention inbox**: one place for approvals, questions, reviews, failures, and budget warnings. Batch approval is limited to low-risk, non-command approvals; high-impact or command actions always require individual confirmation.
- **Memory ledger** (`LAGENT_MEMORY_LEDGER=1`): append-only event log as the source of truth, query-time FTS5 search with optional vector reranking, curated notes with provenance/expiry/supersession/deletion propagation, and decision memory that defaults to `suggest`.
- **Domain expert packs** (`LAGENT_DOMAIN_PACKS=1`): built-in office and research packs with rules → classifier → LLM arbitration routing, one pack at a time, planner context injection, and QA checks.
- **Cost guard and cache engineering** (`LAGENT_COST_GUARD=1`): budget checks, confirmation overrides, cache-breakpoint waste analysis, stable prompt prefix planning, and stage model routing.
- **OS sandbox profiles and node capabilities** (`LAGENT_SANDBOX_PROFILES=1`): Windows AppContainer/restricted token/WSL, macOS seatbelt, Linux bwrap/Landlock constraints with network deny-by-default, domain allowlist, and secret environment isolation. Capability routing falls back to the built-in model or reports an explicit unavailable reason.
- **Mobile companion and PWA**: responsive `/m` console with pairing, conversations, approvals, routines, push notifications, offline capture queue (`LAGENT_MOBILE_OFFLINE=1`), voice input where supported, and an offline app shell that never caches `/api`.
- **Public evaluation baseline** (`LAGENT_EVAL_BASELINE=1`): 40 real-world tasks across code, docs, spreadsheets, and retrieval, same-budget comparison across single/relay/multi modes, per-capability invariants, and a release gate.

High-risk features are disabled by default; when disabled, existing behavior is unchanged and write/action endpoints return 403.

## Quick start

```powershell
npm.cmd ci
npm.cmd run build
npm.cmd run cloud
```

Open the address from the log (default `http://127.0.0.1:3002`), or let the desktop client connect to it. For production deployment, see the Dockerfile, Compose, Caddy, and deployment docs in `docs/`. Mobile users can open `/m` and add it to the home screen as a PWA.

## Quality gates

```powershell
npm.cmd run check:changed   # typecheck + architecture gate + unit tests
npm.cmd run eval:criteria
npm.cmd run eval:golden
npm.cmd run gate:release
```

## Trust and release

- License: [MIT](LICENSE)
- Security policy: [SECURITY.md](SECURITY.md)
- Code signing guide: [docs/code-signing.md](docs/code-signing.md)
- Evaluation baseline: [docs/eval-baseline.md](docs/eval-baseline.md)
- API contract: [docs/api-contract.md](docs/api-contract.md)

For full documentation in Chinese, see [README.md](README.md).
