#!/usr/bin/env bash
# Build every OCI archive declared by offline-images-manifest.json. Local agents
# are built from this repository; upstream components are exported from their
# immutable source tags. The output is what the ISO and the on-node registry
# import; a missing archive is a release failure, not a warning.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
MANIFEST="${ROOT}/deploy/metal3-offline/offline-images-manifest.json"
IMAGE_DIR="${ROOT}/deploy/metal3-offline/images"
REGCTL="${ROOT}/deploy/metal3-offline/k8s-bins/regctl"
mkdir -p "${IMAGE_DIR}"
python3 - "${MANIFEST}" > /tmp/metal3-images.tsv <<'PY'
import json, sys
for item in json.load(open(sys.argv[1])).get("images", []):
    print("|".join([item["name"], item["image"], item.get("source_image") or "-", item["tarball"]]))
PY
while IFS='|' read -r name image source tarball; do
  dest="${IMAGE_DIR}/$(basename "${tarball}")"
  if [ -s "${dest}" ]; then
    echo "[skip] ${name}: archive already present"
    continue
  fi
  case "${name}" in
    eph-agent)
      docker build -t "${image}" -f "${ROOT}/deploy/offline/Dockerfile.eph-agent" "${ROOT}"
      docker save -o "${dest}" "${image}"
      ;;
    target-agent)
      docker build -t "${image}" -f "${ROOT}/deploy/offline/Dockerfile.target-agent" "${ROOT}"
      docker save -o "${dest}" "${image}"
      ;;
    *)
      if [ "${source}" = "-" ] || [ -z "${source}" ]; then
        echo "manifest entry ${name} has no source_image and no local build recipe" >&2
        exit 1
      fi
      "${REGCTL}" image export "${source}" "${dest}"
      ;;
  esac
  if [ ! -s "${dest}" ]; then
    echo "archive ${dest} was not produced" >&2
    exit 1
  fi
done < /tmp/metal3-images.tsv
python3 - "${MANIFEST}" "${IMAGE_DIR}" <<'PY'
import json, os, sys
missing = []
for item in json.load(open(sys.argv[1])).get("images", []):
    path = os.path.join(sys.argv[2], os.path.basename(item["tarball"]))
    if os.path.getsize(path) == 0:
        missing.append(item["name"])
if missing:
    raise SystemExit("missing image archives: " + ", ".join(missing))
print("offline image bundle is complete")
PY
