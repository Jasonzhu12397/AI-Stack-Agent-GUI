"""Idempotently install and expose the local Ollama CPU runtime.

This is an inference-only runtime. Ollama cannot train or fine-tune a model;
CPU training of a useful LLM is technically possible but not practical on the
control-plane host, so this script never claims to train anything.
"""

from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ENV_FILE = Path(os.environ.get("AIAGENT_ENV_FILE", "/etc/aiagent-v2.env"))
MODEL = os.environ.get("OLLAMA_MODEL", "qwen2.5:1.5b")
CONTAINER = "ollama"
ENDPOINT = "http://127.0.0.1:11434"


def run(command: list[str], check: bool = True) -> subprocess.CompletedProcess[str]:
    completed = subprocess.run(command, capture_output=True, text=True)
    if check and completed.returncode != 0:
        raise SystemExit(
            f"command failed ({completed.returncode}): {' '.join(command)}\n"
            f"{completed.stdout}\n{completed.stderr}"
        )
    return completed


def docker_available() -> None:
    if shutil.which("docker") is None:
        raise SystemExit("DOCKER_NOT_INSTALLED")
    run(["docker", "info"])


def apply_container() -> None:
    run(["docker", "rm", "-f", CONTAINER], check=False)
    run([
        "docker", "run", "-d",
        "--name", CONTAINER,
        "--restart", "unless-stopped",
        "-p", "127.0.0.1:11434:11434",
        "-v", "/opt/ollama:/root/.ollama",
        "-e", "OLLAMA_KEEP_ALIVE=5m",
        "-e", "OLLAMA_NUM_PARALLEL=1",
        "-e", "OLLAMA_MAX_LOADED_MODELS=1",
        "-e", "OLLAMA_CONTEXT_LENGTH=4096",
        "ollama/ollama:latest",
    ])


def container_logs() -> str:
    return run(["docker", "logs", "--tail", "40", CONTAINER], check=False).stdout


def wait_ready(timeout_seconds: int = 120) -> dict:
    deadline = time.time() + timeout_seconds
    last_error = ""
    while time.time() < deadline:
        try:
            with urllib.request.urlopen(f"{ENDPOINT}/api/tags", timeout=5) as response:
                return json.loads(response.read().decode("utf-8"))
        except Exception as exc:  # urllib can surface raw connection resets.
            last_error = str(exc)
            status = run(["docker", "inspect", "-f", "{{.State.Status}}", CONTAINER], check=False).stdout.strip()
            if status == "exited":
                raise SystemExit(f"OLLAMA_CONTAINER_EXITED\n{container_logs()}")
            time.sleep(3)
    raise SystemExit(f"OLLAMA_NOT_READY: {last_error}\n{container_logs()}")


def ensure_model() -> None:
    completed = run(["docker", "exec", CONTAINER, "ollama", "pull", MODEL], check=False)
    if completed.returncode != 0:
        raise SystemExit(f"OLLAMA_MODEL_PULL_FAILED: {MODEL}\n{completed.stderr}")
    print(completed.stdout.strip())


def update_env() -> None:
    if not ENV_FILE.is_file():
        raise SystemExit(f"ENV_FILE_NOT_FOUND: {ENV_FILE}")
    lines = ENV_FILE.read_text(encoding="utf-8").splitlines()
    keep = [line for line in lines if not line.startswith(("OLLAMA_BASE_URL=", "OLLAMA_MODEL="))]
    keep.extend([
        "OLLAMA_BASE_URL=http://127.0.0.1:11434/v1",
        f"OLLAMA_MODEL={MODEL}",
    ])
    ENV_FILE.write_text("\n".join(keep) + "\n", encoding="utf-8")


def restart_control_plane() -> None:
    if shutil.which("systemctl") is None:
        return
    run(["systemctl", "restart", "aiagent-v2.service"], check=False)


def main() -> None:
    docker_available()
    apply_container()
    before = wait_ready()
    ensure_model()
    after = wait_ready()
    update_env()
    restart_control_plane()
    print("OLLAMA_DEPLOY_RESULT=" + json.dumps({
        "status": "ready",
        "endpoint": ENDPOINT,
        "model": MODEL,
        "models_before": [item.get("name") for item in before.get("models", [])],
        "models_after": [item.get("name") for item in after.get("models", [])],
        "training": "not_supported_by_ollama",
    }, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    sys.exit(main())
