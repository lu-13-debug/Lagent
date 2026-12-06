#!/usr/bin/env python3
"""用 mini-swe-agent 跑一条 Lagent 评测任务，结果写入 JSON 供 Node 侧判分。

用法：python eval-miniswe.py <request.json>
request: {task, workdir, output, model, apiBase, apiKey, stepLimit, timeLimit, bash}

这里只负责「执行 + 采集」：任务是否通过仍由 server/eval/live.js 的 expect 与
server/work/verify.js 判定，避免把自评当成绩。Windows 下 mini 默认走 cmd.exe，
而它的提示词按 bash 写命令；所以这里显式用 Git Bash 执行，保证两边对照的是同一类命令。
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

import yaml
from minisweagent import package_dir
from minisweagent.agents.default import DefaultAgent
from minisweagent.environments.local import LocalEnvironment
from minisweagent.models.litellm_textbased_model import LitellmTextbasedModel
import minisweagent.environments.local as local_env


def bash_run(command, cwd, env, timeout):
    bash = env.get("MINISWE_BASH") or "C:\\Program Files\\Git\\bin\\bash.exe"
    process = subprocess.Popen(
        [bash, "--noprofile", "--norc", "-c", command],
        cwd=cwd,
        env=env,
        text=True,
        encoding="utf-8",
        errors="replace",
        stdout=subprocess.PIPE,
        stderr=subprocess.STDOUT,
    )
    try:
        stdout, _ = process.communicate(timeout=timeout)
    except subprocess.TimeoutExpired:
        process.kill()
        stdout, _ = process.communicate()
        raise subprocess.TimeoutExpired(command, timeout, output=stdout)
    return subprocess.CompletedProcess(command, process.returncode, stdout=stdout)


def usage_of(messages):
    tokens = 0
    usd = 0.0
    for message in messages:
        response = (message.get("extra") or {}).get("response") or {}
        usage = response.get("usage") or {}
        tokens += int(usage.get("total_tokens") or 0)
        cost = usage.get("cost")
        if not cost:
            cost = (usage.get("opencode") or {}).get("list_cost")
        usd += float(cost or 0)
    return tokens, round(usd, 6)


def main():
    request = json.loads(Path(sys.argv[1]).read_text(encoding="utf-8"))
    workdir = request["workdir"]
    output = request["output"]
    local_env._run = bash_run
    os.environ["MSWEA_COST_TRACKING"] = "ignore_errors"

    config = yaml.safe_load((Path(package_dir) / "config" / "default.yaml").read_text())["agent"]
    config.update(
        step_limit=int(request.get("stepLimit") or 12),
        cost_limit=0,
        wall_time_limit_seconds=int(request.get("timeLimit") or 180),
    )
    model = LitellmTextbasedModel(
        model_name=request["model"],
        model_kwargs={
            "api_base": request["apiBase"],
            "api_key": os.environ.get("MINISWE_API_KEY") or request.get("apiKey", ""),
            "drop_params": True,
        },
        cost_tracking="ignore_errors",
    )
    agent = DefaultAgent(
        model,
        LocalEnvironment(cwd=workdir, timeout=30),
        **config,
    )
    started = time.time()
    result = {"exitStatus": "error", "submission": "", "error": ""}
    try:
        result = agent.run(request["task"])
    except Exception as caught:  # 记录异常，任务按失败计入，不中断整批
        result = {
            "exitStatus": type(caught).__name__,
            "submission": "",
            "error": str(caught)[:500],
        }
    tokens, usd = usage_of(agent.messages)
    payload = {
        "exitStatus": result.get("exit_status", "error"),
        "submission": str(result.get("submission") or "")[:2000],
        "error": result.get("error", ""),
        "steps": len([m for m in agent.messages if m.get("role") == "assistant"]),
        "tokens": tokens,
        "usd": usd,
        "seconds": round(time.time() - started, 2),
    }
    Path(output).write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(payload, ensure_ascii=False))


if __name__ == "__main__":
    main()
