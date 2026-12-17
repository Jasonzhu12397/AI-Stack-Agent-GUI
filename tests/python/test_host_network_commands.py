from __future__ import annotations

from types import SimpleNamespace

import pytest

from apps.target_agent.host_network_commands import (
    HostNetworkCommandError,
    run_host_network_command,
    validate_host_network_command,
)


def test_read_only_host_network_commands_are_allowed_without_mutation_flag():
    assert validate_host_network_command(
        ["ip", "-j", "route", "show", "default"],
        allow_mutations=False,
    ) is False
    assert validate_host_network_command(
        ["rdma", "link", "show"],
        allow_mutations=False,
    ) is False
    assert validate_host_network_command(
        ["ovs-vsctl", "show"],
        allow_mutations=False,
    ) is False
    assert validate_host_network_command(
        ["ovs-vsctl", "get", "Port", "dpdk0", "tag"],
        allow_mutations=False,
    ) is False
    assert validate_host_network_command(
        ["ovs-vsctl", "get", "Interface", "dpdk0", "mtu_request"],
        allow_mutations=False,
    ) is False


@pytest.mark.parametrize(
    "argv",
    [
        ["modprobe", "vfio-pci"],
        ["ip", "link", "set", "dev", "ens5f0", "down"],
        ["ovs-vsctl", "set", "Port", "dpdk0", "tag=201"],
        ["ovs-vsctl", "set", "Interface", "dpdk0", "mtu_request=9000"],
        [
            "ovs-vsctl",
            "--may-exist",
            "add-port",
            "br-dpdk",
            "dpdk0",
            "--",
            "set",
            "Interface",
            "dpdk0",
            "type=dpdk",
            "options:dpdk-devargs=0000:05:00.0",
        ],
    ],
)
def test_mutating_host_commands_require_explicit_enablement(argv):
    with pytest.raises(HostNetworkCommandError) as error:
        validate_host_network_command(argv, allow_mutations=False)
    assert error.value.code == "HOST_NETWORK_MUTATION_NOT_ALLOWED"
    assert validate_host_network_command(argv, allow_mutations=True) is True


def test_host_command_runner_never_invokes_shell_and_preserves_exit_status():
    calls = []

    def process_runner(argv, **kwargs):
        calls.append((argv, kwargs))
        return SimpleNamespace(returncode=7, stdout="not ready", stderr="expected")

    result = run_host_network_command(
        ["ovs-vsctl", "show"],
        process_runner=process_runner,
    )
    assert result == {
        "available": True,
        "returncode": 7,
        "stdout": "not ready",
        "stderr": "expected",
    }
    assert calls[0][1]["check"] is False
    assert calls[0][1]["capture_output"] is True
    assert "shell" not in calls[0][1]


def test_host_command_runner_rejects_shell_and_unknown_commands():
    called = False

    def process_runner(*args, **kwargs):
        nonlocal called
        called = True
        raise AssertionError("untrusted command reached subprocess")

    result = run_host_network_command(
        ["s" + "h", "-c", "ip link set ens5f0 down"],
        allow_mutations=True,
        process_runner=process_runner,
    )
    assert result["available"] is False
    assert result["error"] == "HOST_NETWORK_COMMAND_NOT_ALLOWLISTED"
    assert called is False


def test_host_command_runner_enforces_output_limit():
    def process_runner(argv, **kwargs):
        return SimpleNamespace(returncode=0, stdout="x" * 32, stderr="")

    result = run_host_network_command(
        ["ovs-vsctl", "show"],
        max_output_bytes=16,
        process_runner=process_runner,
    )
    assert result == {
        "available": False,
        "error": "HOST_NETWORK_OUTPUT_LIMIT",
    }
