from __future__ import annotations

import pytest

from apps.target_agent.write_permissions import (
    ACTION_PERMISSIONS,
    WritePermissionError,
    verify_write_permissions,
)


def _allow_all(arguments, timeout=15, lease_lost_event=None):
    return {"available": True, "returncode": 0, "stdout": "yes\n", "stderr": ""}


@pytest.mark.parametrize(
    "action",
    [
        "target.worker.provision",
        "target.network.apply",
        "target.network.upgrade",
        "target.network.rollback",
        "cluster.scale",
        "cluster.worker.repair",
    ],
)
def test_verify_write_permissions_allows_all_declared_actions(action: str) -> None:
    calls: list[list[str]] = []

    def runner(arguments, timeout=15, lease_lost_event=None):
        calls.append(list(arguments))
        return _allow_all(arguments, timeout=timeout, lease_lost_event=lease_lost_event)

    verify_write_permissions(action, runner=runner, namespace="capi-system")
    assert len(calls) == len(ACTION_PERMISSIONS[action])
    for call, perm in zip(calls, ACTION_PERMISSIONS[action], strict=True):
        expected = ["auth", "can-i", perm.verb, perm.resource]
        if perm.namespace_scoped:
            expected.extend(["--namespace", "capi-system"])
        assert call == expected


def test_verify_write_permissions_denies_missing_rbac_and_reports_exact_permission() -> None:
    def runner(arguments, timeout=15, lease_lost_event=None):
        if arguments[2] == "patch" and arguments[3] == "machinedeployments.cluster.x-k8s.io":
            return {"available": True, "returncode": 0, "stdout": "no\n", "stderr": ""}
        return {"available": True, "returncode": 0, "stdout": "yes\n", "stderr": ""}

    with pytest.raises(WritePermissionError) as exc_info:
        verify_write_permissions("cluster.scale", runner=runner, namespace="capi-system")
    assert (
        exc_info.value.code
        == "TARGET_RBAC_INSUFFICIENT:patch:machinedeployments.cluster.x-k8s.io"
    )


def test_cluster_scale_never_requires_delete_permissions() -> None:
    verbs = {perm.verb for perm in ACTION_PERMISSIONS["cluster.scale"]}
    assert "delete" not in verbs
    assert "patch" in verbs


def test_cluster_repair_never_requires_baremetalhost_delete() -> None:
    deleted_resources = {
        perm.resource
        for perm in ACTION_PERMISSIONS["cluster.worker.repair"]
        if perm.verb == "delete"
    }
    assert deleted_resources == {"machines.cluster.x-k8s.io"}


def test_unknown_action_still_fails_closed() -> None:
    with pytest.raises(WritePermissionError) as exc_info:
        verify_write_permissions("unknown.action", runner=_allow_all, namespace="capi-system")
    assert exc_info.value.code == "TARGET_WRITE_PERMISSION_ACTION_UNKNOWN"


def test_missing_namespace_still_fails_closed() -> None:
    with pytest.raises(WritePermissionError) as exc_info:
        verify_write_permissions(
            "target.network.upgrade",
            runner=_allow_all,
            namespace=None,
            environ={},
        )
    assert exc_info.value.code == "TARGET_WRITE_NAMESPACE_REQUIRED"
