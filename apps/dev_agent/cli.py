"""Command line entry point for the offline dev agent reviewer."""

from __future__ import annotations

import argparse
import json
from pathlib import Path

from apps.dev_agent.performance import analyse_performance
from apps.dev_agent.reviewer import review_paths


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="dev-agent")
    parser.add_argument("--root", type=Path, default=Path("."))
    parser.add_argument("--json", action="store_true", help="emit machine-readable JSON")
    arguments = parser.parse_args(argv)
    review = review_paths(arguments.root)
    performance = analyse_performance(arguments.root)
    document = {
        "review": [finding.__dict__ for finding in review.findings],
        "performance": [finding.as_dict() for finding in performance],
        "highest_severity": review.highest_severity,
    }
    if arguments.json:
        print(json.dumps(document, indent=2, sort_keys=True))
    else:
        print(f"review findings: {len(review.findings)}")
        print(f"performance findings: {len(performance)}")
        for finding in review.findings + performance:
            print(f"{finding.path}:{finding.line} {finding.rule} {finding.message}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
