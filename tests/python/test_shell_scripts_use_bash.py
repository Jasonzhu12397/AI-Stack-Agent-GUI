from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
ALLOWED = {"#!/usr/bin/env bash", "#!/bin/bash"}


def test_every_shell_script_uses_a_bash_shebang():
    offenders = []
    scripts = [
        path
        for path in ROOT.rglob("*.sh")
        if ".git" not in path.parts and "node_modules" not in path.parts
    ]
    assert scripts
    for path in scripts:
        first = path.read_text(encoding="utf-8", errors="ignore").splitlines()[0]
        if first.strip() not in ALLOWED:
            offenders.append(f"{path.relative_to(ROOT)}: {first!r}")
    assert not offenders, "Shell scripts must use bash, not sh:\n" + "\n".join(offenders)


def test_repository_scripts_do_not_invoke_sh_explicitly():
    offenders = []
    for suffix in ("*.py", "*.sh", "*.go"):
        for path in ROOT.rglob(suffix):
            if (
                ".git" in path.parts
                or "node_modules" in path.parts
                or "dist" in path.parts
                or path.name == "test_shell_scripts_use_bash.py"
            ):
                continue
            text = path.read_text(encoding="utf-8", errors="ignore")
            for needle in ('"/bin/sh"', "'/bin/sh'", '["sh",', "['sh',"):
                if needle in text:
                    offenders.append(f"{path.relative_to(ROOT)}: {needle}")
    assert not offenders, "Explicit sh invocation found:\n" + "\n".join(offenders)
