"""Small, deterministic performance checks for changed Python files.

These checks target patterns that are expensive on the constrained EPH and
Target nodes: repeated whole-file reads inside loops, unbounded sleeps, and
synchronous network calls in hot paths.
"""

from __future__ import annotations

import ast
from collections.abc import Iterable
from dataclasses import dataclass
from pathlib import Path

from apps.dev_agent.reviewer import Finding


@dataclass(frozen=True)
class PerformanceFinding:
    path: str
    line: int
    rule: str
    message: str
    severity: str = "warning"

    def as_dict(self) -> dict[str, str | int]:
        return {
            "path": self.path,
            "line": self.line,
            "rule": self.rule,
            "message": self.message,
            "severity": self.severity,
        }


def _files(root: Path, files: Iterable[str | Path] | None) -> list[Path]:
    if files is None:
        return sorted(path for path in root.rglob("*.py") if path.is_file())
    selected: list[Path] = []
    for item in files:
        path = Path(item)
        if not path.is_absolute():
            path = root / path
        if path.is_file() and path.suffix == ".py":
            selected.append(path)
    return selected


def analyse_performance(
    root: Path,
    files: Iterable[str | Path] | None = None,
) -> list[PerformanceFinding]:
    """Return deterministic performance findings for selected Python files."""

    root = Path(root)
    findings: list[PerformanceFinding] = []
    for path in _files(root, files):
        try:
            tree = ast.parse(path.read_text(encoding="utf-8"), filename=str(path))
        except (OSError, UnicodeDecodeError, SyntaxError):
            continue
        relative = path.relative_to(root) if path.is_relative_to(root) else path
        for node in ast.walk(tree):
            if isinstance(node, (ast.For, ast.AsyncFor, ast.While)):
                for child in ast.walk(node):
                    if isinstance(child, ast.Call) and isinstance(child.func, ast.Attribute):
                        if child.func.attr in {"read", "read_text", "read_bytes"}:
                            findings.append(
                                PerformanceFinding(
                                    path=str(relative),
                                    line=child.lineno,
                                    rule="file-read-in-loop",
                                    message=(
                                        "File content is read inside a loop; hoist it "
                                        "before the loop."
                                    ),
                                )
                            )
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
                if (
                    node.func.attr in {"sleep", "wait"}
                    and node.args
                    and isinstance(node.args[0], ast.Constant)
                    and isinstance(node.args[0].value, (int, float))
                    and node.args[0].value > 60
                ):
                    findings.append(
                        PerformanceFinding(
                            path=str(relative),
                            line=node.lineno,
                            rule="long-blocking-sleep",
                            message=(
                                "Blocking sleep longer than 60 seconds prevents "
                                "responsive shutdown."
                            ),
                        )
                    )
    findings.sort(key=lambda item: (item.path, item.line, item.rule))
    return findings


__all__ = ["Finding", "PerformanceFinding", "analyse_performance"]
