#!/usr/bin/env bash
set -euo pipefail
PROFILE=${1:-eph-live}
exec python3 tools/os_image_factory.py build --profile "$PROFILE"
