@echo off
chcp 65001 >nul
cd /d "%~dp0"
title Lagent - Agent 工作台
where node >nul 2>nul
if errorlevel 1 (
  echo 请先安装 Node.js 24 或更高版本。
  pause
  exit /b 1
)
if not exist "node_modules\vite\package.json" (
  echo 正在安装项目依赖...
  call npm.cmd install --no-fund --no-audit
  if errorlevel 1 (
    pause
    exit /b 1
  )
)
echo 正在准备 Lagent...
call npm.cmd run build
if errorlevel 1 (
  pause
  exit /b 1
)
rem 接入本机/外部 CLI Agent（Claude Code、Codex、DSH…）时要开 LAGENT_ALLOW_EXTERNAL_EXECUTORS，
rem 否则点「交叉复核」会被策略挡回 403。
rem LAGENT_WORK_OUTBOX 让 Agent 超出并发上限时排队，而不是把第三路直接顶回「排队中」。
set LAGENT_WORK_ENABLED=1
set LAGENT_ALLOW_EXTERNAL_EXECUTORS=1
set LAGENT_WORK_OUTBOX=1
rem 外部 Agent 会话只读、模型接入引导与注意力收件箱页默认关闭，本机启动时一并打开。
set LAGENT_EXTERNAL_SESSIONS=1
set LAGENT_MODEL_ACCESS=1
set LAGENT_INBOX=1
echo.
echo 启动后请打开 http://127.0.0.1:3001
echo 按 Ctrl+C 停止服务。
echo.
call npm.cmd start
if errorlevel 1 pause
