"""AST-based review rules for Agent software workspaces.

The reviewer is intentionally offline and executes no workspace code. It only
parses Python source and reports deterministic findings so review output is safe
on EPH and Target nodes.
"""

from __future__ import annotations

import ast
import io
import re
import tokenize
from collections.abc import Iterable
from dataclasses import dataclass, field
from pathlib import Path

NETWORK_CALLS = {"urlopen", "request", "get", "post", "put", "delete", "patch", "head"}
NETWORK_MODULES = {"urllib", "urllib.request", "http.client", "requests", "httpx", "aiohttp"}
SEVERITY_ORDER = {"error": 3, "warning": 2, "info": 1}
_MARKER = re.compile(r"\b(TODO|FIXME)\b")


@dataclass(frozen=True)
class Finding:
    path: str
    line: int
    rule: str
    message: str
    severity: str = "warning"


@dataclass
class ReviewResult:
    findings: list[Finding] = field(default_factory=list)

    @property
    def highest_severity(self) -> str:
        if not self.findings:
            return "none"
        return max(self.findings, key=lambda item: SEVERITY_ORDER.get(item.severity, 0)).severity


def _is_test_path(path: Path) -> bool:
    return "tests" in path.parts or path.name.startswith("test_") or path.name == "conftest.py"


def _iter_python_files(root: Path, files: Iterable[str | Path] | None) -> list[Path]:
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


def _module_aliases(tree: ast.AST) -> tuple[dict[str, str], dict[str, str]]:
    modules: dict[str, str] = {}
    functions: dict[str, str] = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                modules[alias.asname or alias.name] = alias.name
        elif isinstance(node, ast.ImportFrom) and node.module:
            for alias in node.names:
                if alias.name == "*":
                    continue
                functions[alias.asname or alias.name] = f"{node.module}.{alias.name}"
    return modules, functions


def _dotted(node: ast.AST) -> str:
    parts: list[str] = []
    current = node
    while isinstance(current, ast.Attribute):
        parts.append(current.attr)
        current = current.value
    if isinstance(current, ast.Name):
        parts.append(current.id)
    return ".".join(reversed(parts))


def _network_findings(path: Path, tree: ast.AST) -> list[Finding]:
    modules, functions = _module_aliases(tree)
    findings: list[Finding] = []
    for node in ast.walk(tree):
        if not isinstance(node, ast.Call):
            continue
        dotted = _dotted(node.func)
        is_network = False
        if "." in dotted:
            prefix, method = dotted.rsplit(".", 1)
            if modules.get(prefix, prefix) in NETWORK_MODULES and method in NETWORK_CALLS:
                is_network = True
        if dotted in functions:
            target = functions[dotted]
            module, name = target.rsplit(".", 1)
            if module in NETWORK_MODULES and name in NETWORK_CALLS:
                is_network = True
        if not is_network:
            continue
        if any(keyword.arg == "timeout" for keyword in node.keywords):
            continue
        findings.append(
            Finding(
                path=str(path),
                line=node.lineno,
                rule="missing-network-timeout",
                message=(
                    "Network call has no explicit timeout; offline Agents must not hang "
                    "indefinitely."
                ),
                severity="error",
            )
        )
    return findings


def _assert_findings(path: Path, tree: ast.AST) -> list[Finding]:
    if _is_test_path(path):
        return []
    return [
        Finding(
            path=str(path),
            line=node.lineno,
            rule="assert-for-validation",
            message="Do not use assert for runtime validation; use an explicit exception.",
            severity="warning",
        )
        for node in ast.walk(tree)
        if isinstance(node, ast.Assert)
    ]


def _marker_findings(path: Path, source: str) -> list[Finding]:
    findings: list[Finding] = []
    try:
        tokens = tokenize.generate_tokens(io.StringIO(source).readline)
        for token in tokens:
            if token.type != tokenize.COMMENT:
                continue
            if _MARKER.search(token.string):
                findings.append(
                    Finding(
                        path=str(path),
                        line=token.start[0],
                        rule="unfinished-marker",
                        message=f"Unfinished work marker in comment: {token.string.strip()}",
                        severity="info",
                    )
                )
    except (tokenize.TokenError, IndentationError):
        return findings
    return findings


def _review_file(root: Path, path: Path) -> list[Finding]:
    try:
        source = path.read_text(encoding="utf-8")
        tree = ast.parse(source, filename=str(path))
    except (OSError, UnicodeDecodeError, SyntaxError):
        return [
            Finding(
                path=str(path),
                line=1,
                rule="python-parse-error",
                message="File could not be parsed; static review skipped.",
                severity="error",
            )
        ]
    relative = path.relative_to(root) if path.is_relative_to(root) else path
    findings = (
        _network_findings(relative, tree)
        + _assert_findings(relative, tree)
        + _marker_findings(relative, source)
    )
    for item in findings:
        object.__setattr__(item, "path", str(relative))
    return findings


def review_paths(
    root: Path,
    files: Iterable[str | Path] | None = None,
) -> ReviewResult:
    """Review selected Python files. When files is omitted, walk the workspace."""

    root = Path(root)
    findings: list[Finding] = []
    for path in _iter_python_files(root, files):
        findings.extend(_review_file(root, path))
    findings.sort(key=lambda item: (item.path, item.line, item.rule))
    return ReviewResult(findings)
