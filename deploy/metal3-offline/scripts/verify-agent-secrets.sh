#!/usr/bin/env bash
set -euo pipefail

command -v kubectl >/dev/null 2>&1 || {
  echo "[ERROR] kubectl is required to validate Agent identity Secrets." >&2
  exit 1
}

verify_secret_keys() {
  local namespace="$1"
  local secret="$2"
  shift 2
  local required=("$@")
  local document
  document="$(kubectl -n "${namespace}" get secret "${secret}" -o json)" || {
    echo "[ERROR] Required Agent Secret ${namespace}/${secret} is missing." >&2
    return 1
  }
  printf '%s' "${document}" | python3 -c '
import json
import sys

namespace, name, *required = sys.argv[1:]
try:
    secret = json.load(sys.stdin)
except json.JSONDecodeError as exc:
    raise SystemExit(f"[ERROR] Secret metadata is invalid: {namespace}/{name}") from exc
data = secret.get("data")
if not isinstance(data, dict):
    raise SystemExit(f"[ERROR] Secret has no data map: {namespace}/{name}")
missing = [key for key in required if not isinstance(data.get(key), str) or not data[key]]
if missing:
    raise SystemExit("[ERROR] Secret " + namespace + "/" + name + " is missing required keys: " + ", ".join(missing))
' "${namespace}" "${secret}" "${required[@]}"
}

verify_secret_keys metal3-system eph-agent-identity agent_id installation_id
verify_secret_keys metal3-system eph-agent-mtls ca.crt tls.crt tls.key
verify_secret_keys metal3-system eph-agent-kubeconfig eph-admin.conf
verify_secret_keys capi-system target-agent-identity agent_id installation_id cluster_id
verify_secret_keys capi-system target-agent-mtls ca.crt tls.crt tls.key
verify_secret_keys capi-system target-agent-source-kubeconfig eph-admin.conf

echo "[agent-control] EPH and Target identities, mTLS certificates, and source kubeconfigs are present."
