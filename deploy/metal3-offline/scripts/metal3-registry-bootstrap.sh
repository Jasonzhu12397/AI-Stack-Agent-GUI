#!/usr/bin/env bash
# Start a local OCI registry on the bootstrap host and import every archive
# declared by offline-images-manifest.json. An empty registry is a hard failure:
# kubeadm would otherwise pull from registry.metal3.local:5000 and never become
# Ready.
set -euo pipefail
MANIFEST="${MANIFEST:-/opt/metal3-offline/offline-images-manifest.json}"
IMAGE_DIR="${IMAGE_DIR:-/opt/metal3-offline/images}"
REGISTRY_ROOT="${REGISTRY_ROOT:-/var/lib/metal3-registry}"
REGISTRY_ENDPOINT="${REGISTRY_ENDPOINT:-registry.metal3.local:5000}"
REGISTRY_CONFIG=/etc/metal3/registry.yml
REGISTRY_BIN=/usr/local/bin/registry
REGCTL_BIN=/usr/local/bin/regctl
grep -q " registry.metal3.local$" /etc/hosts || echo "127.0.0.1 registry.metal3.local" >> /etc/hosts
install -m 0755 /opt/metal3-offline/k8s-bins/registry "${REGISTRY_BIN}"
install -m 0755 /opt/metal3-offline/k8s-bins/regctl "${REGCTL_BIN}"
mkdir -p "${REGISTRY_ROOT}" /etc/metal3
cat > "${REGISTRY_CONFIG}" <<YAML
version: 0.1
log:
  level: error
storage:
  filesystem:
    rootdirectory: ${REGISTRY_ROOT}
http:
  addr: 0.0.0.0:5000
YAML
if ! curl -fsS -m 3 "http://${REGISTRY_ENDPOINT}/v2/" >/dev/null 2>&1; then
  nohup "${REGISTRY_BIN}" serve "${REGISTRY_CONFIG}" >/var/log/metal3-registry.log 2>&1 &
fi
for _ in $(seq 1 60); do
  if curl -fsS -m 3 "http://${REGISTRY_ENDPOINT}/v2/" >/dev/null 2>&1; then
    break
  fi
  sleep 1
done
curl -fsS -m 5 "http://${REGISTRY_ENDPOINT}/v2/" >/dev/null || {
  echo "local OCI registry did not become ready on ${REGISTRY_ENDPOINT}" >&2
  exit 1
}
python3 - "${MANIFEST}" "${IMAGE_DIR}" > /tmp/metal3-image-refs.txt <<'PY'
import json, os, sys
manifest, image_dir = sys.argv[1], sys.argv[2]
data = json.load(open(manifest))
for item in data.get("images", []):
    path = os.path.join(image_dir, os.path.basename(item["tarball"]))
    if os.path.exists(path):
        print(item["image"] + "|" + path)
PY
imported=0
while IFS='|' read -r ref file; do
  [ -z "${ref}" ] && continue
  "${REGCTL_BIN}" image import --host "reg=${REGISTRY_ENDPOINT},tls=disabled" "${ref}" "${file}"
  imported=$((imported + 1))
done < /tmp/metal3-image-refs.txt
if [ "${imported}" -eq 0 ]; then
  echo "no OCI archives were found in ${IMAGE_DIR}; refusing to bootstrap an empty registry" >&2
  exit 1
fi
echo "imported ${imported} OCI archives into ${REGISTRY_ENDPOINT}"
