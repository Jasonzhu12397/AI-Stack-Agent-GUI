from __future__ import annotations

import copy

import pytest

from apps.eph_agent.target_bootstrap import (
    AGENT_NAMESPACE,
    TargetBootstrapError,
    _validate_bundle,
)

PINNED_IMAGE = (
    "registry.metal3.local:5000/ai-agent-target-agent:v1.0.0"
    "@sha256:" + ("a" * 64)
)


def _valid_bundle() -> list[dict]:
    return [
        {
            "apiVersion": "v1",
            "kind": "ServiceAccount",
            "metadata": {"name": "target-agent", "namespace": AGENT_NAMESPACE},
        },
        {
            "apiVersion": "v1",
            "kind": "Secret",
            "metadata": {"name": "target-agent-credentials", "namespace": AGENT_NAMESPACE},
            "stringData": {
                "control-url": "https://control.local",
                "agent-id": "agent-1",
                "installation-id": "inst-1",
                "cluster-id": "cluster-1",
                "ironic-api-url": "http://10.240.10.20:6385/v1",
                "ironic-api-token": "secret-token",
                "ironic-internal-ntp-ip": "10.240.10.20",
                "approved-external-ntp-sources": "ntp1.local",
                "worker-network-cidrs": "10.244.0.0/16",
                "required-controller-deployments": "[]",
            },
        },
        {
            "apiVersion": "v1",
            "kind": "Secret",
            "metadata": {"name": "agent-control-plane-mtls", "namespace": AGENT_NAMESPACE},
            "stringData": {"ca.crt": "ca", "tls.crt": "crt", "tls.key": "key"},
        },
        {
            "apiVersion": "rbac.authorization.k8s.io/v1",
            "kind": "ClusterRole",
            "metadata": {"name": "target-agent-observer"},
            "rules": [
                {"apiGroups": [""], "resources": ["nodes", "pods"], "verbs": ["get", "list"]},
                {
                    "apiGroups": ["storage.k8s.io"],
                    "resources": ["storageclasses"],
                    "verbs": ["get", "create", "patch"],
                },
            ],
        },
        {
            "apiVersion": "rbac.authorization.k8s.io/v1",
            "kind": "ClusterRoleBinding",
            "metadata": {"name": "target-agent-observer"},
            "roleRef": {
                "apiGroup": "rbac.authorization.k8s.io",
                "kind": "ClusterRole",
                "name": "target-agent-observer",
            },
            "subjects": [
                {
                    "kind": "ServiceAccount",
                    "name": "target-agent",
                    "namespace": AGENT_NAMESPACE,
                }
            ],
        },
        {
            "apiVersion": "apps/v1",
            "kind": "Deployment",
            "metadata": {"name": "target-agent", "namespace": AGENT_NAMESPACE},
            "spec": {
                "replicas": 3,
                "template": {
                    "spec": {
                        "serviceAccountName": "target-agent",
                        "securityContext": {"runAsNonRoot": True, "runAsUser": 10001},
                        "initContainers": [
                            {
                                "name": "workspace-init",
                                "image": PINNED_IMAGE,
                                "securityContext": {
                                    "allowPrivilegeEscalation": False,
                                    "capabilities": {"drop": ["ALL"]},
                                },
                            }
                        ],
                        "containers": [
                            {
                                "name": "target-agent",
                                "image": PINNED_IMAGE,
                                "securityContext": {
                                    "allowPrivilegeEscalation": False,
                                    "capabilities": {"drop": ["ALL"]},
                                },
                            }
                        ],
                    }
                },
            },
        },
    ]


def test_valid_sealed_bootstrap_bundle_passes() -> None:
    summary = _validate_bundle(_valid_bundle())
    assert summary["replicas"] == 3


def test_rejects_cluster_role_wildcards_and_secrets() -> None:
    bundle = copy.deepcopy(_valid_bundle())
    bundle[3]["rules"] = [{"apiGroups": [""], "resources": ["secrets"], "verbs": ["get"]}]
    with pytest.raises(TargetBootstrapError) as exc_info:
        _validate_bundle(bundle)
    assert exc_info.value.code.startswith("TARGET_AGENT_BOOTSTRAP_CLUSTERROLE_RULE_FORBIDDEN")


def test_rejects_cluster_admin_or_unapproved_binding_subject() -> None:
    bundle = copy.deepcopy(_valid_bundle())
    bundle[4]["roleRef"]["name"] = "cluster-admin"
    with pytest.raises(TargetBootstrapError) as exc_info:
        _validate_bundle(bundle)
    assert exc_info.value.code == "TARGET_AGENT_BOOTSTRAP_ROLEREF_FORBIDDEN"

    bundle = copy.deepcopy(_valid_bundle())
    bundle[4]["subjects"] = [
        {"kind": "ServiceAccount", "name": "default", "namespace": "kube-system"}
    ]
    with pytest.raises(TargetBootstrapError) as exc_info:
        _validate_bundle(bundle)
    assert exc_info.value.code == "TARGET_AGENT_BOOTSTRAP_SUBJECT_NAMESPACE_FORBIDDEN"


def test_rejects_privileged_or_escalating_init_container() -> None:
    bundle = copy.deepcopy(_valid_bundle())
    bundle[5]["spec"]["template"]["spec"]["initContainers"][0]["securityContext"][
        "allowPrivilegeEscalation"
    ] = True
    with pytest.raises(TargetBootstrapError) as exc_info:
        _validate_bundle(bundle)
    assert exc_info.value.code == "TARGET_AGENT_BOOTSTRAP_PRIVILEGE_ESCALATION_FORBIDDEN"


def test_rejects_host_namespaces_and_unpinned_or_untrusted_images() -> None:
    bundle = copy.deepcopy(_valid_bundle())
    bundle[5]["spec"]["template"]["spec"]["hostNetwork"] = True
    with pytest.raises(TargetBootstrapError) as exc_info:
        _validate_bundle(bundle)
    assert exc_info.value.code == "TARGET_AGENT_BOOTSTRAP_HOST_NETWORK_FORBIDDEN"

    bundle = copy.deepcopy(_valid_bundle())
    bundle[5]["spec"]["template"]["spec"]["containers"][0]["image"] = (
        "registry.metal3.local:5000/ai-agent-target-agent:latest"
    )
    with pytest.raises(TargetBootstrapError) as exc_info:
        _validate_bundle(bundle)
    assert exc_info.value.code == "TARGET_AGENT_BOOTSTRAP_IMAGE_DIGEST_REQUIRED"

    bundle = copy.deepcopy(_valid_bundle())
    bundle[5]["spec"]["template"]["spec"]["containers"][0]["image"] = (
        "evil.example.com/agent@sha256:" + ("b" * 64)
    )
    with pytest.raises(TargetBootstrapError) as exc_info:
        _validate_bundle(bundle)
    assert exc_info.value.code.startswith("TARGET_AGENT_BOOTSTRAP_IMAGE_REGISTRY_FORBIDDEN")
