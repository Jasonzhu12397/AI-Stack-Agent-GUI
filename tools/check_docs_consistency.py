#!/usr/bin/env python3
"""Validate documentation entry points, bilingual pairs, and local Markdown links."""

from __future__ import annotations

import re
import sys
from pathlib import Path
from urllib.parse import unquote, urlsplit

ROOT = Path(__file__).resolve().parents[1]

REQUIRED_FILES = (
    "README.md",
    "README.zh-CN.md",
    "README.en.md",
    "docs/README.md",
    "docs/README.en.md",
    "docs/current-implementation-status.zh-CN.md",
    "docs/current-implementation-status.en.md",
    "docs/integrations/oauth-setup.zh-CN.md",
    "docs/integrations/oauth-setup.en.md",
    "docs/metal3-release-management.zh-CN.md",
    "docs/metal3-release-management.en.md",
    "docs/kubernetes-version-upgrades.zh-CN.md",
    "docs/kubernetes-version-upgrades.en.md",
    "docs/threat-model.zh-CN.md",
    "docs/threat-model.en.md",
    "docs/metal3-shared-inference-and-hardware-acceptance.zh-CN.md",
    "docs/metal3-shared-inference-and-hardware-acceptance.en.md",
    "docs/vibe-coding.md",
    "docs/vibe-coding.en.md",
    "docs/adr/0001-technology-stack-and-executable-skeleton.zh-CN.md",
    "docs/adr/0001-technology-stack-and-executable-skeleton.en.md",
    "deploy/metal3-offline/source-build/README.md",
    "deploy/metal3-offline/source-build/README.en.md",
)

BILINGUAL_PAIRS = (
    ("README.zh-CN.md", "README.en.md"),
    ("docs/README.md", "docs/README.en.md"),
    ("docs/current-implementation-status.zh-CN.md", "docs/current-implementation-status.en.md"),
    ("docs/integrations/oauth-setup.zh-CN.md", "docs/integrations/oauth-setup.en.md"),
    ("docs/metal3-release-management.zh-CN.md", "docs/metal3-release-management.en.md"),
    ("docs/kubernetes-version-upgrades.zh-CN.md", "docs/kubernetes-version-upgrades.en.md"),
    ("docs/threat-model.zh-CN.md", "docs/threat-model.en.md"),
    (
        "docs/metal3-shared-inference-and-hardware-acceptance.zh-CN.md",
        "docs/metal3-shared-inference-and-hardware-acceptance.en.md",
    ),
    ("docs/vibe-coding.md", "docs/vibe-coding.en.md"),
    (
        "docs/adr/0001-technology-stack-and-executable-skeleton.zh-CN.md",
        "docs/adr/0001-technology-stack-and-executable-skeleton.en.md",
    ),
    (
        "deploy/metal3-offline/source-build/README.md",
        "deploy/metal3-offline/source-build/README.en.md",
    ),
)

LINK_PATTERN = re.compile(r"!?(?:\[[^\]]*\])\(([^)]+)\)")


def local_target(source: Path, raw_target: str) -> Path | None:
    target = raw_target.strip()
    if target.startswith("<") and target.endswith(">"):
        target = target[1:-1]
    parsed = urlsplit(target)
    if parsed.scheme or parsed.netloc or not parsed.path:
        return None
    decoded = unquote(parsed.path)
    candidate = (source.parent / decoded).resolve()
    try:
        candidate.relative_to(ROOT)
    except ValueError:
        return None
    if candidate.is_dir():
        candidate = candidate / "README.md"
    return candidate


def main() -> int:
    errors: list[str] = []

    for relative in REQUIRED_FILES:
        if not (ROOT / relative).is_file():
            errors.append(f"Required documentation file is missing: {relative}")

    for chinese, english in BILINGUAL_PAIRS:
        zh_path = ROOT / chinese
        en_path = ROOT / english
        if not zh_path.is_file() or not en_path.is_file():
            errors.append(f"Bilingual pair is incomplete: {chinese} <-> {english}")
            continue
        if not zh_path.stat().st_size or not en_path.stat().st_size:
            errors.append(f"Bilingual pair contains an empty file: {chinese} <-> {english}")

    link_sources = (
        "README.md",
        "README.zh-CN.md",
        "README.en.md",
        "docs/README.md",
        "docs/README.en.md",
        "docs/current-implementation-status.zh-CN.md",
        "docs/current-implementation-status.en.md",
        "docs/integrations/oauth-setup.zh-CN.md",
        "docs/integrations/oauth-setup.en.md",
        "docs/metal3-release-management.zh-CN.md",
        "docs/metal3-release-management.en.md",
        "docs/kubernetes-version-upgrades.zh-CN.md",
        "docs/kubernetes-version-upgrades.en.md",
        "docs/threat-model.zh-CN.md",
        "docs/threat-model.en.md",
        "docs/metal3-shared-inference-and-hardware-acceptance.zh-CN.md",
        "docs/metal3-shared-inference-and-hardware-acceptance.en.md",
        "docs/vibe-coding.md",
        "docs/vibe-coding.en.md",
        "docs/adr/0001-technology-stack-and-executable-skeleton.zh-CN.md",
        "docs/adr/0001-technology-stack-and-executable-skeleton.en.md",
        "deploy/metal3-offline/source-build/README.md",
        "deploy/metal3-offline/source-build/README.en.md",
    )

    for relative in link_sources:
        source = ROOT / relative
        if not source.is_file():
            continue
        content = source.read_text(encoding="utf-8")
        for raw in LINK_PATTERN.findall(content):
            target = local_target(source, raw)
            if target is not None and not target.exists():
                errors.append(f"Broken local link in {relative}: {raw}")

    if errors:
        print("Documentation consistency check failed:")
        for error in errors:
            print(f" - {error}")
        return 1

    print(
        f"Documentation consistency check passed: "
        f"{len(REQUIRED_FILES)} required files, {len(BILINGUAL_PAIRS)} language pairs, "
        f"{len(link_sources)} link-checked entry points."
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
