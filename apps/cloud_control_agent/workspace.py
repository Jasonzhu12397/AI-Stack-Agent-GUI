"""Skill and plugin compatibility rules for the Agent software workspace.

The Go control plane owns deployments and command leases. This module keeps the
workspace manifest contract in Python so Skills installed into EPH/Target
software workspaces are validated before any Agent executes them.
"""

from __future__ import annotations

import re
from typing import Any

SUPPORTED_PLATFORM_API = 1
DEFAULT_ALLOWED_ROLES = ("eph", "target")
PLUGIN_KINDS = {"connector", "tool", "runtime"}

_SEMVER = re.compile(r"^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$")
_CONSTRAINT = re.compile(
    r"^(?:"
    r"\^[0-9]+\.[0-9]+\.[0-9]+"
    r"|~[0-9]+\.[0-9]+\.[0-9]+"
    r"|>=[0-9]+\.[0-9]+\.[0-9]+"
    r"|[0-9]+\.[0-9]+\.[0-9]+"
    r"|[0-9]+\.\*"
    r"|[0-9]+\.([0-9]+|x|\*)\.\*"
    r")$"
)


class WorkspaceError(ValueError):
    """Raised when a workspace manifest violates the compatibility contract."""


def _triplet(value: str) -> tuple[int, int, int]:
    match = _SEMVER.match(value)
    if not match:
        raise WorkspaceError(f"SKILL_VERSION_INVALID: expected strict semver, got {value!r}")
    return tuple(int(part) for part in match.groups())  # type: ignore[return-value]


def _constraint_parts(constraint: str) -> tuple[str, tuple[int, ...]]:
    clean = constraint.strip()
    if not _CONSTRAINT.match(clean):
        raise WorkspaceError(f"SKILL_VERSION_CONSTRAINT_INVALID: {constraint!r}")
    if clean.startswith("^"):
        return "^", _triplet(clean[1:])
    if clean.startswith("~"):
        return "~", _triplet(clean[1:])
    if clean.startswith(">="):
        return ">=", _triplet(clean[2:])
    if clean.endswith(".*"):
        prefix = clean[:-2]
        parts = prefix.split(".")
        if parts[-1] in {"x", "*"}:
            parts = parts[:-1]
        return "prefix", tuple(int(part) for part in parts)
    return "=", _triplet(clean)


def version_matches(version: str, constraint: str) -> bool:
    """Return whether a strict semver version satisfies one workspace constraint."""

    current = _triplet(version)
    kind, target = _constraint_parts(constraint)
    if kind == "=":
        return current == target
    if kind == ">=":
        return current >= target
    if kind == "^":
        if target[0] > 0:
            return current >= target and current[0] == target[0]
        if target[1] > 0:
            return current >= target and current[:2] == target[:2]
        return current == target
    if kind == "~":
        return current >= target and current[:2] == target[:2]
    if kind == "prefix":
        return current[: len(target)] == target
    raise WorkspaceError(f"SKILL_VERSION_CONSTRAINT_UNSUPPORTED: {constraint!r}")


def _require_name(value: Any, code: str) -> str:
    name = str(value or "").strip()
    if not re.match(r"^[a-z][a-z0-9._-]{1,62}$", name):
        raise WorkspaceError(f"{code}: {value!r}")
    return name


def _normalize_requirements(raw: Any) -> list[dict[str, str]]:
    if raw is None:
        return []
    if not isinstance(raw, list):
        raise WorkspaceError("SKILL_REQUIREMENTS_INVALID: expected a list")
    result: list[dict[str, str]] = []
    for item in raw:
        if not isinstance(item, dict):
            raise WorkspaceError("SKILL_REQUIREMENT_INVALID: expected an object")
        if set(item) != {"name", "version"}:
            raise WorkspaceError("SKILL_REQUIREMENT_INVALID: only name and version are allowed")
        name = _require_name(item.get("name"), "SKILL_REQUIREMENT_NAME_INVALID")
        constraint = str(item.get("version") or "").strip()
        _constraint_parts(constraint)
        result.append({"name": name, "version": constraint})
    return result


def normalize_skill(
    name: str,
    version: str,
    manifest: dict[str, Any],
    allowed_roles: list[str] | None = None,
) -> dict[str, Any]:
    """Validate a Skill manifest and return the canonical workspace record."""

    skill_name = _require_name(name, "SKILL_NAME_INVALID")
    _triplet(str(version or ""))
    if not isinstance(manifest, dict):
        raise WorkspaceError("SKILL_MANIFEST_INVALID: expected an object")

    entrypoint = str(manifest.get("entrypoint") or "").strip()
    if not entrypoint or entrypoint.startswith("/") or ".." in entrypoint.split("/"):
        raise WorkspaceError("SKILL_ENTRYPOINT_INVALID")
    actions = manifest.get("actions")
    if not isinstance(actions, list) or not actions:
        raise WorkspaceError("SKILL_ACTIONS_REQUIRED")
    action_names = [str(action).strip() for action in actions]
    if any(not re.match(r"^[a-z][a-z0-9_.-]{1,62}$", action) for action in action_names):
        raise WorkspaceError("SKILL_ACTION_INVALID")

    compat = manifest.get("compat") or {}
    if not isinstance(compat, dict):
        raise WorkspaceError("SKILL_COMPAT_INVALID")
    platform_api = compat.get("platform_api", SUPPORTED_PLATFORM_API)
    if platform_api != SUPPORTED_PLATFORM_API:
        raise WorkspaceError(
            f"SKILL_PLATFORM_API_UNSUPPORTED: {platform_api!r}, expected {SUPPORTED_PLATFORM_API}"
        )

    roles = list(DEFAULT_ALLOWED_ROLES if allowed_roles is None else allowed_roles)
    if not roles:
        raise WorkspaceError("SKILL_ALLOWED_ROLES_EMPTY")
    unknown = [role for role in roles if role not in DEFAULT_ALLOWED_ROLES]
    if unknown:
        raise WorkspaceError(f"SKILL_ALLOWED_ROLE_UNSUPPORTED: {unknown[0]!r}")

    return {
        "name": skill_name,
        "version": str(version),
        "entrypoint": entrypoint,
        "actions": action_names,
        "requirements": _normalize_requirements(manifest.get("requires")),
        "allowed_roles": roles,
        "platform_api": SUPPORTED_PLATFORM_API,
    }


def normalize_plugin(name: str, version: str, kind: str) -> dict[str, str]:
    """Validate a workspace plugin reference."""

    plugin_name = _require_name(name, "PLUGIN_NAME_INVALID")
    _triplet(str(version or ""))
    clean_kind = str(kind or "").strip()
    if clean_kind not in PLUGIN_KINDS:
        raise WorkspaceError(f"PLUGIN_KIND_UNSUPPORTED: {clean_kind!r}")
    return {"name": plugin_name, "version": str(version), "kind": clean_kind}


def rollback_blocking_requirements(version: str, requirements: list[dict[str, str]]) -> list[str]:
    """Return dependency constraints that would reject rolling back to version."""

    blocking: list[str] = []
    for requirement in requirements:
        constraint = str(requirement.get("version") or "").strip()
        _constraint_parts(constraint)
        if not version_matches(version, constraint):
            blocking.append(constraint)
    return blocking
