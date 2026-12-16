"""Agent transport must use Control Plane mTLS, never model-provider credentials."""

from __future__ import annotations

from packages.agent_transport.config import AgentSettings


def _write_identity(tmp_path):
    ca = tmp_path / "ca.crt"
    cert = tmp_path / "agent.crt"
    key = tmp_path / "agent.key"
    ca.write_text("test-ca", encoding="utf-8")
    cert.write_text("test-cert", encoding="utf-8")
    key.write_text("test-key", encoding="utf-8")
    return ca, cert, key


def test_eph_agent_requires_mtls_but_not_model_provider_api_keys(
    monkeypatch, tmp_path
) -> None:
    ca, cert, key = _write_identity(tmp_path)
    monkeypatch.setenv("AGENT_CONTROL_URL", "https://control.example.test")
    monkeypatch.setenv("AGENT_ID", "11111111-1111-4111-8111-111111111111")
    monkeypatch.setenv("AGENT_INSTALLATION_ID", "22222222-2222-4222-8222-222222222222")
    monkeypatch.setenv("AGENT_ROLE", "eph")
    monkeypatch.setenv("AGENT_INSTANCE_ID", "eph-node-01")
    monkeypatch.setenv("AGENT_TLS_CA_FILE", str(ca))
    monkeypatch.setenv("AGENT_TLS_CERT_FILE", str(cert))
    monkeypatch.setenv("AGENT_TLS_KEY_FILE", str(key))
    for name in (
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "DASHSCOPE_API_KEY",
        "ARK_API_KEY",
        "DEEPSEEK_API_KEY",
        "VLLM_API_KEY",
        "OLLAMA_API_KEY",
    ):
        monkeypatch.delenv(name, raising=False)

    settings = AgentSettings.from_environment("eph")

    assert settings.control_url == "https://control.example.test"
    assert settings.role == "eph"
    assert settings.cluster_id is None
    assert settings.ca_file == str(ca)
    assert settings.cert_file == str(cert)
    assert settings.key_file == str(key)


def test_target_agent_uses_scoped_identity_without_model_provider_api_keys(
    monkeypatch, tmp_path
) -> None:
    ca, cert, key = _write_identity(tmp_path)
    monkeypatch.setenv("AGENT_CONTROL_URL", "https://control.example.test")
    monkeypatch.setenv("AGENT_ID", "33333333-3333-4333-8333-333333333333")
    monkeypatch.setenv("AGENT_INSTALLATION_ID", "44444444-4444-4444-8444-444444444444")
    monkeypatch.setenv("AGENT_CLUSTER_ID", "55555555-5555-4555-8555-555555555555")
    monkeypatch.setenv("AGENT_ROLE", "target")
    monkeypatch.setenv("AGENT_INSTANCE_ID", "target-node-01")
    monkeypatch.setenv("AGENT_TLS_CA_FILE", str(ca))
    monkeypatch.setenv("AGENT_TLS_CERT_FILE", str(cert))
    monkeypatch.setenv("AGENT_TLS_KEY_FILE", str(key))
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    monkeypatch.delenv("GEMINI_API_KEY", raising=False)

    settings = AgentSettings.from_environment("target")

    assert settings.role == "target"
    assert str(settings.cluster_id) == "55555555-5555-4555-8555-555555555555"
