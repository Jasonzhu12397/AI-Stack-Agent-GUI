from __future__ import annotations

import io
from argparse import Namespace
from unittest.mock import patch

import pytest

from tools import metal3_release_manager as manager


def _release(component: str, tag: str) -> dict:
    return {
        "component": component,
        "repository": manager.REPOSITORIES[component],
        "tag": tag,
        "stable": True,
        "published_at": "2026-12-08T00:00:00Z",
        "html_url": f"https://github.com/{manager.REPOSITORIES[component]}/releases/tag/{tag}",
        "assets": {},
        "target_commitish": "main",
    }


def _args(**overrides) -> Namespace:
    values = {
        "kubernetes": "v1.37.4",
        "capi": None,
        "capm3": None,
        "ipam": None,
        "bmo": None,
        "ironic": None,
        "calico": None,
        "allow_prerelease": False,
        "allow_unsupported": False,
    }
    values.update(overrides)
    return Namespace(**values)


def _mock_releases():
    return {
        "capi": [_release("capi", "v1.14.5")],
        "capm3": [_release("capm3", "v1.14.3")],
        "ipam": [_release("ipam", "v1.14.3")],
        "bmo": [_release("bmo", "v0.14.3")],
        "ironic": [_release("ironic", "v39.0.1")],
        "calico": [_release("calico", "v3.33.0")],
    }


def test_semver_helpers_accept_tags_and_compare_patch_versions() -> None:
    assert manager.version_tuple("v1.14.5") == (1, 14, 5)
    assert manager.version_minor("v0.14.3") == "0.14"
    assert manager.version_at_least("v1.14.5", "v1.14.1")


def test_plan_selects_latest_supported_stable_metal3_train() -> None:
    with patch.object(manager, "list_releases", side_effect=lambda name: _mock_releases()[name]), patch.object(  # noqa: E501
        manager,
        "get_support_windows",
        return_value={
            "capm3": {"1.14", "1.13"},
            "ipam": {"1.14", "1.13"},
            "bmo": {"0.14", "0.13"},
            "ironic": {"39.0", "38.0", "37.0"},
        },
    ), patch.object(
            manager,
            "get_capi_k8s_matrix",
            return_value={"1.37": {"1.14": "v1.14.1"}},
        ), patch.object(
        manager.urllib.request,
        "urlopen",
        return_value=io.BytesIO(b"v1.37.4"),
    ):
        plan = manager.make_plan(_args())

    assert plan["state"] == "CANDIDATE_NOT_STAGED"
    assert plan["kubernetes_version"] == "v1.37.4"
    assert plan["cluster_api_version"] == "v1.14.5"
    assert plan["metal3_capm3_version"] == "v1.14.3"
    assert plan["ipam_version"] == "v1.14.3"
    assert plan["bmo_version"] == "v0.14.3"
    assert plan["ironic_version"] == "v39.0.1"
    assert plan["offline_bundle"]["manifests_staged"] is False


def test_plan_rejects_mismatched_capm3_and_ipam_minor() -> None:
    releases = _mock_releases()
    releases["ipam"] = [
        _release("ipam", "v1.13.8"),
        _release("ipam", "v1.14.3"),
    ]
    with patch.object(manager, "list_releases", side_effect=lambda name: releases[name]), patch.object(  # noqa: E501
        manager,
        "get_support_windows",
        return_value={
            "capm3": {"1.14", "1.13"},
            "ipam": {"1.14", "1.13"},
            "bmo": {"0.14", "0.13"},
            "ironic": {"39.0", "38.0", "37.0"},
        },
    ), patch.object(
            manager,
            "get_capi_k8s_matrix",
            return_value={"1.37": {"1.14": "v1.14.1"}},
        ), patch.object(
        manager.urllib.request,
        "urlopen",
        return_value=io.BytesIO(b"v1.37.4"),
    ):
        with pytest.raises(manager.ReleaseError, match="same release minor"):
            manager.make_plan(_args(ipam="v1.13.8"))


def test_plan_rejects_kubernetes_minor_without_verified_capi_matrix() -> None:
    with patch.object(manager, "list_releases", side_effect=lambda name: _mock_releases()[name]), patch.object(  # noqa: E501
        manager,
        "get_support_windows",
        return_value={
            "capm3": {"1.14", "1.13"},
            "ipam": {"1.14", "1.13"},
            "bmo": {"0.14", "0.13"},
            "ironic": {"39.0", "38.0", "37.0"},
        },
    ), patch.object(
        manager,
        "get_capi_k8s_matrix",
        return_value={},
    ):
        with pytest.raises(manager.ReleaseError, match="no verified Kubernetes"):
            manager.make_plan(_args(kubernetes="v1.38.0"))


def test_capi_compatibility_parser_reads_upstream_version_matrix() -> None:
    document = """
    <table>
      <tr><th></th><th>v1.14</th><th>v1.15</th></tr>
      <tr><td>Kubernetes v1.37</td><td>✓ &gt;= v1.14.1</td><td>✓</td></tr>
      <tr><td>Kubernetes v1.36</td><td>✓</td><td>✓</td></tr>
    </table>
    """
    with patch.object(
        manager.urllib.request,
        "urlopen",
        return_value=io.BytesIO(document.encode()),
    ):
        matrix = manager.get_capi_k8s_matrix()

    assert matrix["1.37"]["1.14"] == "v1.14.1"
    assert matrix["1.37"]["1.15"] == "v1.15.0"
    assert matrix["1.36"]["1.14"] == "v1.14.0"


def test_explicit_capm3_version_selects_matching_provider_train() -> None:
    releases = _mock_releases()
    releases["capi"].append(_release("capi", "v1.13.9"))
    releases["capm3"].append(_release("capm3", "v1.13.7"))
    releases["ipam"].append(_release("ipam", "v1.13.8"))
    releases["bmo"].append(_release("bmo", "v0.13.7"))
    with patch.object(
        manager,
        "list_releases",
        side_effect=lambda name: releases[name],
    ), patch.object(
        manager,
        "get_support_windows",
        return_value={
            "capm3": {"1.14", "1.13"},
            "ipam": {"1.14", "1.13"},
            "bmo": {"0.14", "0.13"},
            "ironic": {"39.0", "38.0", "37.0"},
        },
    ), patch.object(
        manager,
        "get_capi_k8s_matrix",
        return_value={
            "1.37": {
                "1.13": "v1.13.6",
                "1.14": "v1.14.1",
            }
        },
    ):
        plan = manager.make_plan(_args(capm3="v1.13.7"))

    assert plan["metal3_capm3_version"] == "v1.13.7"
    assert plan["ipam_version"] == "v1.13.8"
    assert plan["cluster_api_version"] == "v1.13.9"
    assert plan["bmo_version"] == "v0.13.7"


def test_metal3_support_policy_parser_tracks_published_windows() -> None:
    document = """
    <h2>Cluster API Provider Metal3</h2>
    <table><tr><td>v1.14</td><td>v1beta2</td><td>Supported</td></tr></table>
    <h2>IP Address Manager</h2>
    <table><tr><td>v1.14</td><td>v1beta2</td><td>Supported</td></tr></table>
    <h2>Baremetal Operator</h2>
    <table><tr><td>v0.14</td><td>Supported</td></tr></table>
    <h2>Ironic-image</h2>
    <table><tr><td>v39.0</td><td>Supported</td></tr></table>
    <h2>Ironic Standalone Operator</h2>
    """
    with patch.object(
        manager.urllib.request,
        "urlopen",
        return_value=io.BytesIO(document.encode()),
    ):
        windows = manager.get_support_windows()

    assert windows == {
        "capm3": {"1.14"},
        "ipam": {"1.14"},
        "bmo": {"0.14"},
        "ironic": {"39.0"},
    }
