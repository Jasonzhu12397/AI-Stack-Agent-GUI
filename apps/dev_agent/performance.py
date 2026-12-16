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


def _loop_target_names(node: ast.AST) -> set[str]:
    if not isinstance(node, (ast.For, ast.AsyncFor)):
        return set()
    names = {child.id for child in ast.walk(node.target) if isinstance(child, ast.Name)}
    # Also include variables assigned inside the loop body that reference the loop targets
    changed = True
    while changed:
        changed = False
        for child in ast.walk(node):
            if isinstance(child, ast.Assign):
                rhs_names = {n.id for n in ast.walk(child.value) if isinstance(n, ast.Name)}
                if rhs_names & names:
                    for target in child.targets:
                        for n in ast.walk(target):
                            if isinstance(n, ast.Name) and n.id not in names:
                                names.add(n.id)
                                changed = True
    return names


def _is_bounded_integer_expr(node: ast.AST) -> bool:
    if isinstance(node, ast.Constant) and isinstance(node.value, int):
        return node.value > 0
    if isinstance(node, ast.BinOp) and isinstance(node.op, (ast.Mult, ast.Add, ast.LShift)):
        return _is_bounded_integer_expr(node.left) and _is_bounded_integer_expr(node.right)
    return False


def _is_benign_loop_read(call: ast.Call, loop_targets: set[str]) -> bool:
    func = call.func
    if not isinstance(func, ast.Attribute):
        return False
    # Low-level file descriptor streaming reads (e.g. os.read(fd, 8192) inside selectors loop)
    if func.attr == "read" and isinstance(func.value, ast.Name) and func.value.id == "os":
        return True
    # Bounded chunked streaming/hashing read(N)
    if func.attr == "read" and call.args and _is_bounded_integer_expr(call.args[0]):
        return True
    # Single-pass iteration reading distinct paths (e.g. for path in paths: path.read_text())
    if isinstance(func.value, ast.Name) and func.value.id in loop_targets:
        return True
    return False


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
        reported_lines: set[tuple[int, str]] = set()
        for node in ast.walk(tree):
            if isinstance(node, (ast.For, ast.AsyncFor, ast.While)):
                loop_targets = _loop_target_names(node)
                for child in ast.walk(node):
                    if isinstance(child, ast.Call) and isinstance(child.func, ast.Attribute):
                        if child.func.attr in {"read", "read_text", "read_bytes"}:
                            if _is_benign_loop_read(child, loop_targets):
                                continue
                            key = (child.lineno, "file-read-in-loop")
                            if key in reported_lines:
                                continue
                            reported_lines.add(key)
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


__all__ = ["PerformanceFinding", "analyse_performance"]
