from __future__ import annotations

from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def test_target_os_preinstalls_ovs_dpdk_and_rdma_runtime():
    dockerfile = (
        ROOT / "deploy/metal3-offline/target-node-os/Dockerfile.target-node-os"
    ).read_text(encoding="utf-8")
    modules = (
        ROOT / "deploy/metal3-offline/node-files/99-k8s-modules.conf"
    ).read_text(encoding="utf-8")
    assert "openvswitch-switch dpdk rdma-core" in dockerfile
    assert "systemctl enable openvswitch-switch" in dockerfile
    assert "vfio-pci" in modules


def test_target_os_mounts_one_gib_hugepages_before_openvswitch():
    dockerfile = (
        ROOT / "deploy/metal3-offline/target-node-os/Dockerfile.target-node-os"
    ).read_text(encoding="utf-8")
    mount_unit = (
        ROOT / "deploy/metal3-offline/node-files/dev-hugepages.mount"
    ).read_text(encoding="utf-8")
    ovs_dropin = (
        ROOT
        / "deploy/metal3-offline/node-files/openvswitch-switch.service.d/10-hugepages.conf"
    ).read_text(encoding="utf-8")
    assert "systemctl enable dev-hugepages.mount" in dockerfile
    assert "Options=pagesize=1G" in mount_unit
    assert "Requires=dev-hugepages.mount" in ovs_dropin
    assert "After=dev-hugepages.mount" in ovs_dropin


def test_target_agent_image_and_daemonset_expose_host_network_tools():
    dockerfile = (ROOT / "deploy/offline/Dockerfile.target-agent").read_text(
        encoding="utf-8"
    )
    daemonset = (
        ROOT
        / "deploy/metal3-offline/manifests/04-target-agent-offline-ds.yaml"
    ).read_text(encoding="utf-8")
    for package in (
        "iproute2",
        "pciutils",
        "kmod",
        "rdma-core",
        "ethtool",
        "openvswitch-common",
    ):
        assert package in dockerfile
    for mount_path in ("/sys", "/lib/modules", "/run/openvswitch"):
        assert f"mountPath: {mount_path}" in daemonset
    assert "ROCE_SWITCH_QOS_ATTESTATION_HMAC_KEY" in daemonset
    assert "target-network-secrets" in daemonset
    assert "roce-switch-qos-attestation-hmac-key" in daemonset


def test_target_os_real_build_stages_apt_packages_before_offline_export():
    build_script = (
        ROOT / "deploy/metal3-offline/target-node-os/build-target-node-os.sh"
    ).read_text(encoding="utf-8")
    assert 'TARGET_OS_BUILD_NETWORK="${TARGET_OS_BUILD_NETWORK:-default}"' in build_script
    assert 'docker build --network="${TARGET_OS_BUILD_NETWORK}"' in build_script
    assert "exported image tar is offline" in build_script
    assert "TARGET_OS_BUILD_NETWORK=none is unsupported" in build_script
