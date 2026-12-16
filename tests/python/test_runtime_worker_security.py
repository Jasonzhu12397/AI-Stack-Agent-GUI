from __future__ import annotations

import pytest

from apps.eph_agent.runtime_worker import RuntimeClient, WorkerError, _redact_secret


def test_runtime_client_rejects_remote_plaintext_http() -> None:
    with pytest.raises(WorkerError):
        RuntimeClient("http://control-plane.example.com:8443", "node-1", "secret-tok")


def test_runtime_client_allows_loopback_http_and_remote_https() -> None:
    loopback = RuntimeClient("http://127.0.0.1:18080", "node-1", "secret-tok")
    assert loopback.base_url == "http://127.0.0.1:18080"

    local_name = RuntimeClient("http://localhost:18080", "node-1", "secret-tok")
    assert local_name.base_url == "http://localhost:18080"

    remote_tls = RuntimeClient("https://control-plane.example.com", "node-1", "secret-tok")
    assert remote_tls.ssl_context is not None
    assert remote_tls.ssl_context.check_hostname is True


def test_runtime_client_rejects_embedded_credentials() -> None:
    with pytest.raises(WorkerError):
        RuntimeClient("https://user:pass@control-plane.example.com", "node-1", "secret-tok")


def test_runtime_client_validates_tls_bundle_paths(tmp_path) -> None:
    with pytest.raises(WorkerError):
        RuntimeClient(
            "https://control-plane.example.com",
            "node-1",
            "secret-tok",
            ca_file=str(tmp_path / "missing-ca.crt"),
        )


def test_redact_secret_strips_tokens() -> None:
    raw = "Authorization: Bearer super-secret-xyz failed with super-secret-xyz"
    cleaned = _redact_secret(raw, "super-secret-xyz")
    assert "super-secret-xyz" not in cleaned
    assert "<redacted>" in cleaned
