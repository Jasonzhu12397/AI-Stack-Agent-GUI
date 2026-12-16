#!/usr/bin/env bash
set -euo pipefail

: "${AGENT_CONTROL_URL:?AGENT_CONTROL_URL must be set to the shared AI Agent control-plane HTTPS endpoint}"
command -v kubectl >/dev/null 2>&1 || {
  echo "[ERROR] kubectl is required to configure the EPH and Target Agent control channel." >&2
  exit 1
}

python3 - "${AGENT_CONTROL_URL}" <<'PY'
import ipaddress
import sys
from urllib.parse import urlsplit

value = sys.argv[1].strip()
parsed = urlsplit(value)
if parsed.scheme != "https" or not parsed.hostname:
    raise SystemExit("[ERROR] AGENT_CONTROL_URL must be an absolute HTTPS URL.")
if parsed.username or parsed.password or parsed.query or parsed.fragment:
    raise SystemExit("[ERROR] AGENT_CONTROL_URL must not contain credentials, query strings, or fragments.")
host = parsed.hostname.rstrip(".").lower()
if host in {"localhost", "example.com"} or "replace_with" in host or host.endswith(".invalid"):
    raise SystemExit("[ERROR] AGENT_CONTROL_URL still contains a placeholder or loopback hostname.")
try:
    ip = ipaddress.ip_address(host)
except ValueError:
    ip = None
if ip is not None and ip.is_unspecified:
    raise SystemExit("[ERROR] AGENT_CONTROL_URL cannot use an unspecified IP address.")
PY

for namespace in metal3-system capi-system; do
  kubectl create configmap metal3-agent-control-plane \
    --namespace "${namespace}" \
    --from-literal="AGENT_CONTROL_URL=${AGENT_CONTROL_URL}" \
    --dry-run=client -o yaml | kubectl apply -f -
done

echo "[agent-control] Shared HTTPS control-plane endpoint configured in metal3-system and capi-system."
