"""Allowlisted host networking commands for the privileged Target Agent."""

from __future__ import annotations

import os
import re
import subprocess
from collections.abc import Callable
from typing import Any

_INTERFACE = re.compile(r"^[A-Za-z0-9_.:-]{1,15}$")
_BRIDGE = re.compile(r"^[A-Za-z0-9_.-]{1,15}$")
_PCI = re.compile(r"^[0-9a-fA-F]{4}:[0-9a-fA-F]{2}:[0-9a-fA-F]{2}\.[0-7]$")
_PORT = re.compile(r"^dpdk[0-9]{1,2}$")
_CPU_MASK = re.compile(r"^0x[0-9a-fA-F]+$")


class HostNetworkCommandError(ValueError):
    def __init__(self, code: str) -> None:
        super().__init__(code)
        self.code = code


def _validate_ovs_command(argv: list[str], allow_mutations: bool) -> bool:
    if len(argv) == 2 and argv[1] == "show":
        return False
    if len(argv) == 3 and argv[1] == "br-exists" and _BRIDGE.fullmatch(argv[2]):
        return False
    if len(argv) == 3 and argv[1] == "port-to-br" and _PORT.fullmatch(argv[2]):
        return False
    if len(argv) == 3 and argv[1] == "list-ports" and _BRIDGE.fullmatch(argv[2]):
        return False
    if (
        len(argv) == 5
        and argv[1] == "get"
        and argv[2] == "Bridge"
        and _BRIDGE.fullmatch(argv[3])
        and argv[4] == "datapath_type"
    ):
        return False
    if (
        len(argv) == 5
        and argv[1] == "get"
        and argv[2] == "Interface"
        and _PORT.fullmatch(argv[3])
        and argv[4] in {"type", "options:dpdk-devargs", "mtu_request"}
    ):
        return False
    if (
        len(argv) == 5
        and argv[1] == "get"
        and argv[2] == "Port"
        and _PORT.fullmatch(argv[3])
        and argv[4] == "tag"
    ):
        return False
    if (
        len(argv) == 5
        and argv[1] == "get"
        and argv[2] == "Open_vSwitch"
        and argv[3] == "."
        and argv[4] in {"dpdk_initialized", "other_config:pmd-cpu-mask"}
    ):
        return False
    if not allow_mutations:
        raise HostNetworkCommandError("HOST_NETWORK_MUTATION_NOT_ALLOWED")
    if argv == [
        "ovs-vsctl",
        "set",
        "Open_vSwitch",
        ".",
        "other_config:dpdk-init=true",
    ]:
        return True
    if (
        len(argv) == 5
        and argv[1:4] == ["set", "Open_vSwitch", "."]
        and argv[4].startswith("other_config:pmd-cpu-mask=")
        and _CPU_MASK.fullmatch(argv[4].split("=", 1)[1])
    ):
        return True
    if (
        len(argv) == 9
        and argv[1:3] == ["--may-exist", "add-br"]
        and _BRIDGE.fullmatch(argv[3])
        and argv[4:8] == ["--", "set", "Bridge", argv[3]]
        and argv[8] == "datapath_type=netdev"
    ):
        return True
    if (
        len(argv) == 11
        and argv[1:3] == ["--may-exist", "add-port"]
        and _BRIDGE.fullmatch(argv[3])
        and _PORT.fullmatch(argv[4])
        and argv[5:9] == ["--", "set", "Interface", argv[4]]
        and argv[9] == "type=dpdk"
        and argv[10].startswith("options:dpdk-devargs=")
        and _PCI.fullmatch(argv[10].split("=", 1)[1])
    ):
        return True
    if (
        len(argv) == 5
        and argv[1:3] == ["set", "Interface"]
        and _PORT.fullmatch(argv[3])
        and re.fullmatch(r"mtu_request=[0-9]{3,4}", argv[4])
        and 576 <= int(argv[4].split("=", 1)[1]) <= 9216
    ):
        return True
    if (
        len(argv) == 5
        and argv[1:3] == ["set", "Port"]
        and _PORT.fullmatch(argv[3])
        and re.fullmatch(r"tag=(?:[1-9][0-9]{0,3}|[1-3][0-9]{4})", argv[4])
        and 1 <= int(argv[4].split("=", 1)[1]) <= 4094
    ):
        return True
    if (
        len(argv) == 5
        and argv[1:3] == ["--if-exists", "del-port"]
        and _BRIDGE.fullmatch(argv[3])
        and _PORT.fullmatch(argv[4])
    ):
        return True
    if (
        len(argv) == 4
        and argv[1:3] == ["--if-exists", "del-br"]
        and _BRIDGE.fullmatch(argv[3])
    ):
        return True
    raise HostNetworkCommandError("HOST_NETWORK_COMMAND_NOT_ALLOWLISTED")


def validate_host_network_command(argv: Any, *, allow_mutations: bool) -> bool:
    """Validate a single host-network command; return whether it mutates state."""
    if (
        not isinstance(argv, list)
        or not argv
        or len(argv) > 16
        or any(not isinstance(item, str) or not item or "\x00" in item for item in argv)
    ):
        raise HostNetworkCommandError("HOST_NETWORK_COMMAND_INVALID")
    command = argv[0]
    if command == "ip":
        if argv in (
            ["ip", "-j", "route", "show", "default"],
            ["ip", "-Version"],
        ):
            return False
        if (
            len(argv) == 6
            and argv[1:3] == ["link", "set"]
            and argv[3] == "dev"
            and _INTERFACE.fullmatch(argv[4])
            and argv[5] in {"up", "down"}
        ):
            if not allow_mutations:
                raise HostNetworkCommandError("HOST_NETWORK_MUTATION_NOT_ALLOWED")
            return True
    elif command == "modprobe":
        if argv == ["modprobe", "vfio-pci"]:
            if not allow_mutations:
                raise HostNetworkCommandError("HOST_NETWORK_MUTATION_NOT_ALLOWED")
            return True
    elif command == "ovs-vsctl":
        return _validate_ovs_command(argv, allow_mutations)
    elif command == "rdma" and argv == ["rdma", "link", "show"]:
        return False
    elif (
        command == "dcb"
        and len(argv) == 5
        and argv[1:4] == ["pfc", "show", "dev"]
        and _INTERFACE.fullmatch(argv[4])
    ):
        return False
    raise HostNetworkCommandError("HOST_NETWORK_COMMAND_NOT_ALLOWLISTED")


def run_host_network_command(
    argv: list[str],
    *,
    timeout: int = 30,
    max_output_bytes: int = 256 * 1024,
    allow_mutations: bool = False,
    process_runner: Callable[..., Any] = subprocess.run,
) -> dict[str, Any]:
    """Run an allowlisted command without a shell and bound captured output."""
    try:
        validate_host_network_command(argv, allow_mutations=allow_mutations)
    except HostNetworkCommandError as exc:
        return {"available": False, "error": exc.code}
    try:
        completed = process_runner(
            argv,
            check=False,
            capture_output=True,
            text=True,
            timeout=max(1, min(timeout, 300)),
            env=dict(os.environ),
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return {"available": False, "error": type(exc).__name__}
    stdout = str(completed.stdout or "")
    stderr = str(completed.stderr or "")
    if len(stdout.encode("utf-8")) + len(stderr.encode("utf-8")) > max_output_bytes:
        return {"available": False, "error": "HOST_NETWORK_OUTPUT_LIMIT"}
    return {
        "available": True,
        "returncode": completed.returncode,
        "stdout": stdout,
        "stderr": stderr,
    }
