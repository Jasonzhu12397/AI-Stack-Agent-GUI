"""Sidecar worker that keeps the software workspace reviewed.

The worker executes no repository code. It periodically parses the workspace and
publishes the latest report to the mounted /tmp volume so Agent diagnostics can
inspect it without network access.
"""

from __future__ import annotations

import argparse
import json
import logging
import os
import signal
import sys
import time
from pathlib import Path

from apps.dev_agent.performance import analyse_performance
from apps.dev_agent.reviewer import review_paths

LOGGER = logging.getLogger("dev-agent-worker")
STOP = False


def _stop(_signum: int, _frame: object) -> None:
    global STOP
    STOP = True


def _report(root: Path) -> dict[str, object]:
    review = review_paths(root)
    performance = analyse_performance(root)
    blocked = review.highest_severity == "error"
    return {
        "root": str(root),
        "review": [finding.__dict__ for finding in review.findings],
        "performance": [finding.as_dict() for finding in performance],
        "highest_severity": review.highest_severity,
        "blocked": blocked,
        "generated_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="dev-agent-worker")
    parser.add_argument("--role", choices=("eph", "target"), required=True)
    workspace = os.environ.get("AGENT_SOFTWARE_WORKSPACE", ".")
    parser.add_argument("--root", type=Path, default=Path(workspace))
    parser.add_argument("--once", action="store_true")
    arguments = parser.parse_args(argv)
    logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")

    interval = max(5.0, min(300.0, float(os.environ.get("AGENT_POLL_SECONDS", "30"))))
    signal.signal(signal.SIGTERM, _stop)
    signal.signal(signal.SIGINT, _stop)
    LOGGER.info("dev-agent worker started role=%s root=%s", arguments.role, arguments.root)

    while not STOP:
        try:
            document = _report(arguments.root)
        except (OSError, ValueError) as exc:
            LOGGER.warning("workspace review failed: %s", exc)
        else:
            report_path = Path(
                os.environ.get("DEV_AGENT_REPORT_PATH", "/tmp/dev-agent-review.json")
            )
            report_path.parent.mkdir(parents=True, exist_ok=True)
            report_path.write_text(json.dumps(document, indent=2, sort_keys=True), encoding="utf-8")
            if document["highest_severity"] == "error":
                LOGGER.warning("workspace review contains blocking findings")
        if arguments.once:
            break
        deadline = time.monotonic() + interval
        while not STOP and time.monotonic() < deadline:
            time.sleep(0.5)
    LOGGER.info("dev-agent worker stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
