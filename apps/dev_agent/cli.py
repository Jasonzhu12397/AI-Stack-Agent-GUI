"""Command line entry point for the offline dev agent reviewer."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from apps.dev_agent.performance import analyse_performance
from apps.dev_agent.reviewer import SEVERITY_ORDER, review_paths

_SEVERITY_LEVELS = {**SEVERITY_ORDER, "none": 0}


def _should_block(
    review_findings: list[object], perf_findings: list[object], threshold: str
) -> bool:
    if threshold == "none":
        return False
    min_level = _SEVERITY_LEVELS[threshold]
    for finding in [*review_findings, *perf_findings]:
        severity = str(getattr(finding, "severity", "warning"))
        if _SEVERITY_LEVELS.get(severity, 0) >= min_level:
            return True
    return False


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="dev-agent")
    parser.add_argument("--root", type=Path, default=Path("."))
    parser.add_argument("--json", action="store_true", help="emit machine-readable JSON")
    parser.add_argument(
        "--fail-on",
        choices=("none", "error", "warning"),
        default="error",
        help="exit non-zero when findings meet or exceed this severity (default: error)",
    )
    arguments = parser.parse_args(argv)
    review = review_paths(arguments.root)
    performance = analyse_performance(arguments.root)
    blocked = _should_block(review.findings, performance, arguments.fail_on)
    document = {
        "review": [finding.__dict__ for finding in review.findings],
        "performance": [finding.as_dict() for finding in performance],
        "highest_severity": review.highest_severity,
        "blocked": blocked,
    }
    if arguments.json:
        print(json.dumps(document, indent=2, sort_keys=True))
    else:
        print(f"review findings: {len(review.findings)}")
        print(f"performance findings: {len(performance)}")
        for finding in review.findings + performance:
            print(f"{finding.path}:{finding.line} {finding.rule} {finding.message}")
    return 1 if blocked else 0


if __name__ == "__main__":
    raise SystemExit(main())
