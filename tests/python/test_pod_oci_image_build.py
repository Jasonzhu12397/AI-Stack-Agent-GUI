from __future__ import annotations

import pytest

from packages.agent_contracts.pod_oci_image_build import (
    PodOciImageBuildError,
    validate_request,
)


def _payload(**overrides):
    base = {
        "name": "5gc-smf-edge",
        "version": "v2.6.0",
        "arch": "amd64",
        "base_image": "registry.metal3.local:5000/base/ubuntu-24.04-minimal:24.04",
        "output_dir": "/opt/metal3-offline/images/test",
        "packages": [],
        "ports": [8080],
        "entrypoint": "/usr/local/bin/5gc-smf-edge",
    }
    base.update(overrides)
    return base


def test_rejects_public_base_registry():
    with pytest.raises(PodOciImageBuildError) as error:
        validate_request(_payload(base_image="docker.io/library/alpine:3.19"))
    assert error.value.code == "POD_OCI_BUILD_BASE_NOT_INTERNAL"


def test_rejects_mutable_tag_and_external_output():
    with pytest.raises(PodOciImageBuildError):
        validate_request(_payload(version="latest"))
    with pytest.raises(PodOciImageBuildError):
        validate_request(_payload(output_dir="/tmp/pod"))


def test_packages_require_staged_debs():
    with pytest.raises(PodOciImageBuildError) as error:
        validate_request(_payload(packages=["iproute2"]))
    assert error.value.code == "POD_OCI_BUILD_PACKAGES_REQUIRE_OFFLINE_DEBS"


def test_accepts_internal_offline_request():
    request = validate_request(_payload())
    assert request["name"] == "5gc-smf-edge"
    assert request["arch"] == "amd64"
