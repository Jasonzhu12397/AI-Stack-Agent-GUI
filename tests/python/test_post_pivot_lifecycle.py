import json

import pytest

from apps.target_agent import post_pivot_lifecycle as lifecycle


class FakeRunner:
    def __init__(self, *, hosts=None, deployments=None):
        self.hosts = hosts or []
        self.deployments = deployments or []
        self.calls = []

    def _result(self, document):
        return {"available": True, "stdout": json.dumps(document), "stderr": ""}

    def __call__(self, arguments, timeout=60, max_output_bytes=0):
        self.calls.append(list(arguments))
        if arguments[:3] == ["get", "clusters.cluster.x-k8s.io", arguments[2]]:
            return self._result({"metadata": {"name": arguments[2]}})
        if arguments[:2] == ["get", "baremetalhosts.metal3.io"]:
            return self._result({"items": self.hosts})
        if arguments[:2] == ["get", "machinedeployments.cluster.x-k8s.io"]:
            return self._result({"items": self.deployments})
        if arguments[0] == "annotate":
            name = arguments[2]
            for host in self.hosts:
                if host["metadata"]["name"] == name:
                    host["metadata"]["annotations"].pop(lifecycle.PAUSE_ANNOTATION, None)
            return {"available": True, "stdout": "", "stderr": ""}
        if arguments[0] == "patch":
            name = arguments[2]
            replicas = json.loads(arguments[-1])["spec"]["replicas"]
            for deployment in self.deployments:
                if deployment["metadata"]["name"] == name:
                    deployment["spec"]["replicas"] = replicas
                    deployment["status"]["readyReplicas"] = replicas
            return {"available": True, "stdout": "", "stderr": ""}
        return {"available": False, "error": "unexpected"}


def _host(name, paused, state="provisioned"):
    annotations = {lifecycle.PAUSE_ANNOTATION: "true"} if paused else {}
    return {
        "metadata": {"name": name, "annotations": annotations},
        "status": {
            "operationalStatus": "OK",
            "provisioning": {"state": state},
        },
    }


def test_recycle_returns_noop_when_hosts_are_unpaused():
    runner = FakeRunner(hosts=[_host("bmh-1", False)])
    result = lifecycle.recycle_cluster(
        {"namespace": "default", "cluster_name": "cluster-a"}, runner
    )
    assert result["already_unpaused"] is True
    assert result["side_effects"] is False
    assert not [call for call in runner.calls if call[0] == "annotate"]


def test_recycle_unpauses_and_waits_for_settled_hosts():
    runner = FakeRunner(hosts=[_host("bmh-1", True)])
    result = lifecycle.recycle_cluster(
        {"namespace": "default", "cluster_name": "cluster-a"}, runner, sleep=lambda seconds: None
    )
    assert result["unpaused"] == ["bmh-1"]
    assert result["settled"] is True
    assert result["side_effects"] is True


def test_recycle_refuses_hosts_outside_the_cluster():
    runner = FakeRunner(hosts=[_host("bmh-1", True)])
    with pytest.raises(lifecycle.ClusterLifecycleError) as error:
        lifecycle.recycle_cluster(
            {"namespace": "default", "cluster_name": "cluster-a", "bmh_names": ["bmh-2"]},
            runner,
        )
    assert error.value.code == "CLUSTER_LIFECYCLE_BMH_NOT_IN_CLUSTER"
    assert error.value.side_effects is False


def test_recycle_reports_timeout_after_removing_pause():
    runner = FakeRunner(hosts=[_host("bmh-1", True, state="provisioning")])
    original_settled = lifecycle._settled
    lifecycle._settled = lambda document: False
    try:
        with pytest.raises(lifecycle.ClusterLifecycleError) as error:
            lifecycle.recycle_cluster(
                {
                    "namespace": "default",
                    "cluster_name": "cluster-a",
                    "wait_attempts": 2,
                },
                runner,
                sleep=lambda seconds: None,
            )
    finally:
        lifecycle._settled = original_settled
    assert error.value.code == "CLUSTER_LIFECYCLE_BMH_SETTLE_TIMEOUT"
    assert error.value.side_effects is True


def _deployment(name, replicas):
    return {
        "metadata": {"name": name},
        "spec": {"replicas": replicas},
        "status": {"readyReplicas": replicas},
    }


def test_observe_pools_returns_real_names_and_replica_counts():
    runner = FakeRunner(
        deployments=[
            _deployment("pool-b", 2),
            _deployment("pool-a", 4),
        ]
    )
    result = lifecycle.observe_cluster_pools(
        {"namespace": "default", "cluster_name": "cluster-a"}, runner
    )
    assert result["operation"] == "observe_cluster_pools"
    assert [pool["name"] for pool in result["pools"]] == ["pool-a", "pool-b"]
    assert {pool["name"]: pool["replicas"] for pool in result["pools"]} == {
        "pool-a": 4,
        "pool-b": 2,
    }
    assert result["side_effects"] is False
    assert not [call for call in runner.calls if call[0] in ("patch", "annotate")]


def test_scale_pools_skips_an_already_matching_pool_and_scales_another():
    runner = FakeRunner(
        deployments=[_deployment("pool-a", 4), _deployment("pool-b", 0)]
    )
    result = lifecycle.scale_cluster_pools(
        {
            "namespace": "default",
            "cluster_name": "cluster-a",
            "pool_replicas": {"pool-a": 4, "pool-b": 3},
        },
        runner,
        sleep=lambda seconds: None,
    )
    actions = {pool["name"]: pool["action"] for pool in result["pools"]}
    assert actions == {"pool-a": "already_scaled", "pool-b": "scaled"}
    assert result["side_effects"] is True


def test_scale_pools_refuses_an_unknown_pool_before_any_patch():
    runner = FakeRunner(
        deployments=[{"metadata": {"name": "pool-a"}, "spec": {"replicas": 0}, "status": {}}]
    )
    with pytest.raises(lifecycle.ClusterLifecycleError) as error:
        lifecycle.scale_cluster_pools(
            {"namespace": "default", "cluster_name": "cluster-a", "pool_replicas": {"pool-b": 2}},
            runner,
        )
    assert error.value.code == "CLUSTER_LIFECYCLE_MACHINE_DEPLOYMENT_NOT_FOUND"
    assert error.value.side_effects is False
    assert not [call for call in runner.calls if call[0] == "patch"]


def test_capi_pivot_propagates_lease_lost_event_to_kubectl_reads(tmp_path, monkeypatch):
    from threading import Event
    from apps.target_agent import capi_pivot

    source_kc = tmp_path / "source.kubeconfig"
    target_kc = tmp_path / "target.kubeconfig"
    source_kc.write_text("apiVersion: v1\nkind: Config\n", encoding="utf-8")
    target_kc.write_text("apiVersion: v1\nkind: Config\n", encoding="utf-8")
    monkeypatch.setenv("CAPI_PIVOT_SOURCE_KUBECONFIG", str(source_kc))
    monkeypatch.setenv("CAPI_PIVOT_TARGET_KUBECONFIG", str(target_kc))

    seen_events = []
    lease_lost = Event()

    def fake_run(
        command,
        kubeconfig,
        timeout_seconds=30,
        lease_lost_event=None,
        max_output_bytes=0,
    ):
        seen_events.append(lease_lost_event)
        return {
            "ok": False,
            "returncode": 1,
            "stdout": "",
            "stderr": "",
            "error": "COMMAND_LEASE_LOST",
        }

    monkeypatch.setattr(capi_pivot, "_run", fake_run)
    result = capi_pivot.execute_capi_pivot(
        {
            "action": "target.capi.pivot.dry_run",
            "deployment_id": "dep-1",
            "payload": {
                "namespace": "metal3",
                "cluster_name": "workload-1",
                "stable_cluster_identity": "workload-1-id",
                "expected_source_cluster_uid": "uid-1",
                "expected_source_bmh_identities": [
                    {
                        "namespace": "metal3",
                        "name": "bmh-1",
                        "hardware_identity": "serial:sha256:abc",
                    }
                ],
            },
        },
        lease_lost_event=lease_lost,
    )
    assert seen_events == [lease_lost]
    assert result["status"] == "blocked"
    assert result["error_code"] == "COMMAND_LEASE_LOST"
