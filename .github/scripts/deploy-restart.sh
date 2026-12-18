#!/usr/bin/env bash
set -euo pipefail

if ! command -v ipmitool >/dev/null 2>&1; then
  (apt-get update -qq && DEBIAN_FRONTEND=noninteractive apt-get install -y -qq ipmitool) || dnf install -y ipmitool
fi
if ! /usr/local/bin/trivy --version >/dev/null 2>&1; then
  curl --fail --location --retry 3 --connect-timeout 30 --max-time 300 \
    -o /tmp/trivy.tar.gz https://gh-proxy.com/https://github.com/aquasecurity/trivy/releases/download/v0.77.0/trivy_0.77.0_Linux-64bit.tar.gz
  tar xzf /tmp/trivy.tar.gz -C /usr/local/bin trivy
  chmod 0755 /usr/local/bin/trivy
fi
/usr/local/bin/trivy --version

cd /opt/aiagent-v2
tar xzf /tmp/aiagent-v2-deploy.tgz
systemctl stop aiagent-v2.service || true
if command -v fuser >/dev/null 2>&1; then
  fuser -k 3000/tcp 9090/tcp || true
else
  pkill -f 'tsx server.ts' || true
  pkill -f agent-studio-go-server || true
fi
sleep 2
touch /etc/aiagent-v2.env
if ! grep -q '^ALLOWED_ORIGINS=' /etc/aiagent-v2.env; then
  echo "ALLOWED_ORIGINS=${METAL3_PUBLIC_BASE_URL:-http://localhost:3000}" >> /etc/aiagent-v2.env
fi
if ! grep -q '^AGENT_CONTROL_PLATFORM_KEY=' /etc/aiagent-v2.env; then
  echo "AGENT_CONTROL_PLATFORM_KEY=$(openssl rand -hex 32)" >> /etc/aiagent-v2.env
fi
systemctl start aiagent-v2.service
sleep 8
systemctl is-active aiagent-v2.service
curl -fsS http://127.0.0.1:3000/api/v1/health >/dev/null
curl -fsS http://127.0.0.1:3000/api/v1/metal3/dual-agent/status | grep -q 'agent-control-snapshot'
echo "deployment verified: live Node listener is serving agent-control-snapshot"
