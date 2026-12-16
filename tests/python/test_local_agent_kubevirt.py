"""Target Agent KubeVirt manifest and readiness contract tests."""

from __future__ import annotations

from apps.target_agent import kubevirt_ops


def test_target_agent_renders_running_and_halted_kubevirt_vms(monkeypatch) -> None:
    running = kubevirt_ops._vm_manifest(
        {
            "name": "demo",
            "namespace": "vms",
            "image": "registry.example.test/ubuntu@sha256:" + "a" * 64,
            "cpu_cores": 2,
            "memory": "2Gi",
            "start": True,
        }
    )
    halted = kubevirt_ops._vm_manifest(
        {
            "name": "halted",
            "namespace": "vms",
            "image": "registry.example.test/ubuntu@sha256:" + "b" * 64,
            "cpu_cores": 1,
            "memory": "1Gi",
            "start": False,
        }
    )
    assert running["kind"] == "VirtualMachine"
    assert running["metadata"]["name"] == "demo"
    assert running["spec"]["runStrategy"] == "Always"
    assert halted["spec"]["runStrategy"] == "Halted"


def test_target_agent_reports_running_and_stopped_vmi_readiness(monkeypatch) -> None:
    monkeypatch.setattr(
        kubevirt_ops,
        "_object_json",
        lambda arguments, timeout=30: {
            "status": {
                "phase": (
                    "Running"
                    if arguments[1] == "vmi" and arguments[2] == "demo"
                    else "Stopped"
                )
            }
        },
    )
    clock = [0.0]

    def sleep(seconds: float) -> None:
        clock[0] += seconds

    running = kubevirt_ops._wait_for_vm(
        "demo",
        "vms",
        None,
        wait_for_guest_agent=False,
        timeout_seconds=30,
        sleep=sleep,
        monotonic=lambda: clock[0],
    )
    assert running["ready"] is True

    clock[0] = 0.0
    stopped = kubevirt_ops._wait_for_vm(
        "halted",
        "vms",
        None,
        wait_for_guest_agent=False,
        timeout_seconds=5,
        sleep=sleep,
        monotonic=lambda: clock[0],
    )
    assert stopped["ready"] is False
    assert stopped["error"] == "vm_readiness_timeout"
