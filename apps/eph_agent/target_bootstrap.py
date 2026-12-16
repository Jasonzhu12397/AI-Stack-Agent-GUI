"""Install the Target Agent into the new Target Control Plane from a sealed bundle.

The EPH Agent owns this step because it is the only agent that runs before the
Target Control Plane is ready and already holds the Pivot target kubeconfig.
The bundle is provisioned by the platform as a Kubernetes Secret in the EPH
cluster; it is never sent through a command payload and its contents are never
written to the command result.

The executor is deliberately narrow: it accepts only the workload and RBAC
kinds a Target Agent bootstrap needs, rejects hostPath volumes, applies the
bundle idempotently with server-side apply, and verifies that the rollout and
the Target cluster identity are real before reporting success.
"""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
from pathlib import Path
from typing import Any

import yaml

BUNDLE_DIR_ENV = "TARGET_AGENT_BOOTSTRAP_DIR"
DEFAULT_BUNDLE_DIR = Path("/var/run/secrets/ai-agent/target-agent-bootstrap")
BUNDLE_FILE = "bundle.yaml"
TARGET_KUBECONFIG_ENV = "CAPI_PIVOT_TARGET_KUBECONFIG"
DEFAULT_TARGET_KUBECONFIG = Path(
    "/var/run/secrets/ai-agent/capi-pivot/target/kubeconfig"
)
AGENT_NAMESPACE = "ai-agent-system"
AGENT_DEPLOYMENT = "target-agent"
ALLOWED_SERVICE_ACCOUNTS = frozenset({AGENT_DEPLOYMENT})
ALLOWED_IMAGE_REGISTRIES_ENV = "TARGET_AGENT_ALLOWED_IMAGE_REGISTRIES"
DEFAULT_ALLOWED_IMAGE_REGISTRIES = ("registry.metal3.local:5000", "local")
CREDENTIALS_SECRET = "target-agent-credentials"
MTLS_SECRET = "agent-control-plane-mtls"
REQUIRED_CREDENTIAL_KEYS = frozenset(
    {
        "control-url",
        "agent-id",
        "installation-id",
        "cluster-id",
        "ironic-api-url",
        "ironic-api-token",
        "ironic-internal-ntp-ip",
        "approved-external-ntp-sources",
        "worker-network-cidrs",
        "required-controller-deployments",
    }
)
REQUIRED_MTLS_KEYS = frozenset({"ca.crt", "tls.crt", "tls.key"})
ALLOWED_KINDS = frozenset(
    {
        "ServiceAccount",
        "Secret",
        "ConfigMap",
        "Role",
        "RoleBinding",
        "ClusterRole",
        "ClusterRoleBinding",
        "Deployment",
    }
)
CLUSTER_SCOPED_KINDS = frozenset({"ClusterRole", "ClusterRoleBinding"})
FORBIDDEN_VOLUME_KINDS = frozenset({"hostPath", "nfs", "iscsi", "fc", "csi"})
FORBIDDEN_VERBS = frozenset({"*", "escalate", "bind", "impersonate"})
IMAGE_DIGEST_PATTERN = re.compile(
    r"^(?P<registry>[A-Za-z0-9._:-]+)(?:/[A-Za-z0-9._-]+)+"
    r"(?::[A-Za-z0-9_.-]+)?@sha256:[a-f0-9]{64}$"
)
READONLY_VERBS = frozenset({"get", "list", "watch"})
ALLOWED_CLUSTER_ROLE_RESOURCES: dict[tuple[str, str], frozenset[str]] = {
    ("", "nodes"): READONLY_VERBS,
    ("", "namespaces"): READONLY_VERBS,
    ("", "pods"): READONLY_VERBS,
    ("", "events"): READONLY_VERBS,
    ("", "services"): READONLY_VERBS,
    ("apps", "deployments"): READONLY_VERBS,
    ("apps", "daemonsets"): READONLY_VERBS,
    ("cluster.x-k8s.io", "clusters"): READONLY_VERBS,
    ("cluster.x-k8s.io", "machines"): READONLY_VERBS,
    ("cluster.x-k8s.io", "machinedeployments"): READONLY_VERBS,
    ("bootstrap.cluster.x-k8s.io", "kubeadmconfigs"): READONLY_VERBS,
    ("controlplane.cluster.x-k8s.io", "kubeadmcontrolplanes"): READONLY_VERBS,
    ("infrastructure.cluster.x-k8s.io", "metal3clusters"): READONLY_VERBS,
    ("infrastructure.cluster.x-k8s.io", "metal3machines"): READONLY_VERBS,
    ("infrastructure.cluster.x-k8s.io", "metal3machinetemplates"): READONLY_VERBS,
    ("apiextensions.k8s.io", "customresourcedefinitions"): READONLY_VERBS,
    ("metal3.io", "baremetalhosts"): READONLY_VERBS,
    ("ipam.metal3.io", "ippools"): READONLY_VERBS,
    ("k8s.cni.cncf.io", "network-attachment-definitions"): READONLY_VERBS,
    ("storage.k8s.io", "storageclasses"): frozenset(
        {"get", "list", "watch", "create", "patch", "update"}
    ),
}
ALLOWED_ROLE_RESOURCES: dict[tuple[str, str], frozenset[str]] = {
    ("coordination.k8s.io", "leases"): frozenset(
        {"get", "list", "watch", "create", "patch", "update"}
    ),
    ("", "serviceaccounts"): frozenset({"get"}),
    ("", "serviceaccounts/token"): frozenset({"create"}),
    ("", "secrets"): frozenset(
        {"get", "list", "watch", "create", "patch", "update", "delete"}
    ),
    ("", "configmaps"): frozenset(
        {"get", "list", "watch", "create", "patch", "update"}
    ),
    ("", "services"): frozenset({"get", "list", "watch"}),
    ("", "pods"): frozenset({"get", "list", "watch"}),
    ("", "events"): frozenset({"get", "list", "watch", "create", "patch"}),
}


class TargetBootstrapError(RuntimeError):
    """Bootstrap bundle validation or a Target cluster operation failed."""

    def __init__(self, code: str, side_effects: bool = False) -> None:
        super().__init__(code)
        self.code = code
        self.side_effects = side_effects


def _bundle_path(environ: Any) -> Path:
    values = os.environ if environ is None else environ
    configured = values.get(BUNDLE_DIR_ENV)
    directory = Path(configured) if configured else DEFAULT_BUNDLE_DIR
    return directory / BUNDLE_FILE


def _target_kubeconfig(environ: Any) -> Path:
    values = os.environ if environ is None else environ
    configured = values.get(TARGET_KUBECONFIG_ENV)
    return Path(configured) if configured else DEFAULT_TARGET_KUBECONFIG


def _allowed_image_registries(environ: Any) -> tuple[str, ...]:
    values = os.environ if environ is None else environ
    configured = values.get(ALLOWED_IMAGE_REGISTRIES_ENV)
    if configured is None or not str(configured).strip():
        return DEFAULT_ALLOWED_IMAGE_REGISTRIES
    registries = tuple(
        item.strip().rstrip("/") for item in str(configured).split(",") if item.strip()
    )
    if not registries or "*" in registries:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_REGISTRY_ALLOWLIST_INVALID")
    return registries


def _load_documents(path: Path) -> list[dict[str, Any]]:
    if not path.is_file():
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_BUNDLE_REQUIRED")
    try:
        documents = [
            document
            for document in yaml.safe_load_all(path.read_text(encoding="utf-8"))
            if document
        ]
    except (OSError, ValueError, yaml.YAMLError) as exc:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_BUNDLE_INVALID") from exc
    if not documents:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_BUNDLE_EMPTY")
    return documents


def _metadata(document: dict[str, Any]) -> dict[str, Any]:
    metadata = document.get("metadata")
    if not isinstance(metadata, dict):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_METADATA_INVALID")
    return metadata


def _validate_policy_rules(
    document: dict[str, Any],
    *,
    cluster_scoped: bool,
) -> None:
    if cluster_scoped and document.get("aggregationRule") is not None:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_RBAC_AGGREGATION_FORBIDDEN")
    rules = document.get("rules")
    if not isinstance(rules, list) or not rules:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_RBAC_RULES_REQUIRED")
    allowed_map = ALLOWED_CLUSTER_ROLE_RESOURCES if cluster_scoped else ALLOWED_ROLE_RESOURCES
    for rule in rules:
        if not isinstance(rule, dict):
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_RBAC_RULE_INVALID")
        if "nonResourceURLs" in rule:
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_RBAC_NONRESOURCE_FORBIDDEN")
        unknown_keys = set(rule) - {"apiGroups", "resources", "verbs", "resourceNames"}
        if unknown_keys:
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_RBAC_RULE_INVALID")
        api_groups = rule.get("apiGroups")
        resources = rule.get("resources")
        verbs = rule.get("verbs")
        if (
            not isinstance(api_groups, list)
            or not api_groups
            or not isinstance(resources, list)
            or not resources
            or not isinstance(verbs, list)
            or not verbs
        ):
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_RBAC_RULE_INVALID")
        if any(not isinstance(item, str) or item == "*" for item in api_groups):
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_RBAC_WILDCARD_FORBIDDEN")
        if any(not isinstance(item, str) or not item or "*" in item for item in resources):
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_RBAC_WILDCARD_FORBIDDEN")
        if any(
            not isinstance(item, str) or not item or item in FORBIDDEN_VERBS
            for item in verbs
        ):
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_RBAC_VERB_FORBIDDEN")
        requested_verbs = set(verbs)
        for api_group in api_groups:
            for resource in resources:
                allowed_verbs = allowed_map.get((api_group, resource))
                if allowed_verbs is None or not requested_verbs.issubset(allowed_verbs):
                    code = (
                        "TARGET_AGENT_BOOTSTRAP_CLUSTERROLE_RULE_FORBIDDEN"
                        if cluster_scoped
                        else "TARGET_AGENT_BOOTSTRAP_ROLE_RULE_FORBIDDEN"
                    )
                    raise TargetBootstrapError(f"{code}:{api_group}/{resource}")
                if not cluster_scoped and resource == "serviceaccounts/token":
                    resource_names = rule.get("resourceNames")
                    if (
                        not isinstance(resource_names, list)
                        or not resource_names
                        or any(name not in ALLOWED_SERVICE_ACCOUNTS for name in resource_names)
                    ):
                        raise TargetBootstrapError(
                            "TARGET_AGENT_BOOTSTRAP_TOKEN_RESOURCE_NAME_FORBIDDEN"
                        )


def _validate_binding(
    document: dict[str, Any],
    *,
    cluster_scoped: bool,
    declared_roles: set[str],
    declared_cluster_roles: set[str],
) -> None:
    role_ref = document.get("roleRef")
    if not isinstance(role_ref, dict):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_ROLEREF_INVALID")
    if role_ref.get("apiGroup") != "rbac.authorization.k8s.io":
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_ROLEREF_INVALID")
    ref_kind = role_ref.get("kind")
    ref_name = role_ref.get("name")
    if not isinstance(ref_name, str) or not ref_name:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_ROLEREF_INVALID")
    if ref_name == "cluster-admin" or ref_name.startswith("system:"):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_ROLEREF_FORBIDDEN")
    if cluster_scoped:
        if ref_kind != "ClusterRole" or ref_name not in declared_cluster_roles:
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_ROLEREF_UNAPPROVED")
    else:
        if ref_kind == "Role":
            if ref_name not in declared_roles:
                raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_ROLEREF_UNAPPROVED")
        elif ref_kind == "ClusterRole":
            if ref_name not in declared_cluster_roles:
                raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_ROLEREF_UNAPPROVED")
        else:
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_ROLEREF_INVALID")

    subjects = document.get("subjects")
    if not isinstance(subjects, list) or not subjects:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_SUBJECTS_REQUIRED")
    for subject in subjects:
        if not isinstance(subject, dict):
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_SUBJECT_INVALID")
        if subject.get("kind") != "ServiceAccount":
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_SUBJECT_KIND_FORBIDDEN")
        if subject.get("apiGroup") not in (None, ""):
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_SUBJECT_INVALID")
        if subject.get("namespace") != AGENT_NAMESPACE:
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_SUBJECT_NAMESPACE_FORBIDDEN")
        if subject.get("name") not in ALLOWED_SERVICE_ACCOUNTS:
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_SUBJECT_SA_FORBIDDEN")


def _validate_container(
    item: Any,
    *,
    allowed_registries: tuple[str, ...],
) -> None:
    if not isinstance(item, dict):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_CONTAINER_INVALID")
    image = item.get("image")
    if not isinstance(image, str) or not image.strip():
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_IMAGE_REQUIRED")
    match = IMAGE_DIGEST_PATTERN.fullmatch(image.strip())
    if not match:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_IMAGE_DIGEST_REQUIRED")
    reference_prefix = image.strip().split("@", 1)[0]
    if reference_prefix.endswith(":latest"):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_IMAGE_LATEST_FORBIDDEN")
    if not any(
        image.strip().startswith(f"{registry}/") for registry in allowed_registries
    ):
        raise TargetBootstrapError(
            f"TARGET_AGENT_BOOTSTRAP_IMAGE_REGISTRY_FORBIDDEN:{match.group('registry')}"
        )

    item_security = item.get("securityContext")
    if not isinstance(item_security, dict):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_CONTAINER_SECURITY_REQUIRED")
    if item_security.get("privileged") is True:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_PRIVILEGED_CONTAINER")
    if item_security.get("allowPrivilegeEscalation") is not False:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_PRIVILEGE_ESCALATION_FORBIDDEN")
    if item_security.get("runAsNonRoot") is False or item_security.get("runAsUser") == 0:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_NON_ROOT_REQUIRED")
    capabilities = item_security.get("capabilities")
    if not isinstance(capabilities, dict):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_CAPABILITIES_REQUIRED")
    dropped = capabilities.get("drop")
    if not isinstance(dropped, list) or "ALL" not in {
        str(entry).upper() for entry in dropped
    }:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_CAPABILITIES_DROP_ALL_REQUIRED")
    added = capabilities.get("add")
    if added is not None and (not isinstance(added, list) or len(added) > 0):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_CAPABILITIES_ADD_FORBIDDEN")


def _validate_document(
    document: dict[str, Any],
    *,
    allowed_registries: tuple[str, ...],
) -> None:
    if not isinstance(document, dict):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_DOCUMENT_INVALID")
    kind = document.get("kind")
    if kind not in ALLOWED_KINDS:
        raise TargetBootstrapError(f"TARGET_AGENT_BOOTSTRAP_KIND_FORBIDDEN:{kind}")
    metadata = _metadata(document)
    name = metadata.get("name")
    if not isinstance(name, str) or not name:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_NAME_REQUIRED")
    if kind in CLUSTER_SCOPED_KINDS:
        if metadata.get("namespace") not in (None, ""):
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_CLUSTER_NAMESPACE_FORBIDDEN")
    else:
        namespace = metadata.get("namespace")
        if namespace != AGENT_NAMESPACE:
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_NAMESPACE_INVALID")
    if kind == "ServiceAccount" and name not in ALLOWED_SERVICE_ACCOUNTS:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_SERVICEACCOUNT_FORBIDDEN")
    if kind == "ClusterRole":
        _validate_policy_rules(document, cluster_scoped=True)
        return
    if kind == "Role":
        _validate_policy_rules(document, cluster_scoped=False)
        return
    if kind != "Deployment":
        return
    spec = document.get("spec")
    template = spec.get("template") if isinstance(spec, dict) else None
    pod_spec = template.get("spec") if isinstance(template, dict) else None
    if not isinstance(pod_spec, dict):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_DEPLOYMENT_SPEC_INVALID")
    if pod_spec.get("hostNetwork") is True:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_HOST_NETWORK_FORBIDDEN")
    if pod_spec.get("hostPID") is True:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_HOST_PID_FORBIDDEN")
    if pod_spec.get("hostIPC") is True:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_HOST_IPC_FORBIDDEN")
    if pod_spec.get("hostUsers") is True:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_HOST_USERS_FORBIDDEN")
    if pod_spec.get("shareProcessNamespace") is True:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_SHARE_PROCESS_NAMESPACE_FORBIDDEN")
    if pod_spec.get("ephemeralContainers"):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_EPHEMERAL_CONTAINERS_FORBIDDEN")
    service_account_name = pod_spec.get("serviceAccountName", pod_spec.get("serviceAccount"))
    if service_account_name is not None and service_account_name not in ALLOWED_SERVICE_ACCOUNTS:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_SERVICEACCOUNT_FORBIDDEN")
    security_context = pod_spec.get("securityContext", {})
    if not isinstance(security_context, dict) or security_context.get("runAsNonRoot") is not True:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_NON_ROOT_REQUIRED")
    if security_context.get("runAsUser") == 0:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_NON_ROOT_REQUIRED")
    containers = pod_spec.get("containers")
    if not isinstance(containers, list) or not containers:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_CONTAINER_REQUIRED")
    init_containers = pod_spec.get("initContainers", [])
    if init_containers is not None and not isinstance(init_containers, list):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_CONTAINER_INVALID")
    for item in [*(init_containers or []), *containers]:
        _validate_container(item, allowed_registries=allowed_registries)
    for volume in pod_spec.get("volumes", []):
        if not isinstance(volume, dict):
            raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_VOLUME_INVALID")
        for vol_kind in FORBIDDEN_VOLUME_KINDS:
            if vol_kind in volume:
                raise TargetBootstrapError(
                    f"TARGET_AGENT_BOOTSTRAP_VOLUME_FORBIDDEN:{vol_kind}"
                )


def _validate_bundle(
    documents: list[dict[str, Any]],
    environ: Any = None,
) -> dict[str, Any]:
    allowed_registries = _allowed_image_registries(environ)
    by_kind: dict[str, list[dict[str, Any]]] = {}
    for document in documents:
        _validate_document(document, allowed_registries=allowed_registries)
        by_kind.setdefault(document["kind"], []).append(document)

    declared_roles = {
        _metadata(doc)["name"] for doc in by_kind.get("Role", [])
    }
    declared_cluster_roles = {
        _metadata(doc)["name"] for doc in by_kind.get("ClusterRole", [])
    }
    for binding in by_kind.get("ClusterRoleBinding", []):
        _validate_binding(
            binding,
            cluster_scoped=True,
            declared_roles=declared_roles,
            declared_cluster_roles=declared_cluster_roles,
        )
    for binding in by_kind.get("RoleBinding", []):
        _validate_binding(
            binding,
            cluster_scoped=False,
            declared_roles=declared_roles,
            declared_cluster_roles=declared_cluster_roles,
        )

    deployments = [
        document
        for document in by_kind.get("Deployment", [])
        if _metadata(document).get("name") == AGENT_DEPLOYMENT
    ]
    if len(deployments) != 1:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_DEPLOYMENT_MISSING")
    credentials = [
        document
        for document in by_kind.get("Secret", [])
        if _metadata(document).get("name") == CREDENTIALS_SECRET
    ]
    if len(credentials) != 1:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_CREDENTIALS_MISSING")
    credentials_data = credentials[0].get("stringData", credentials[0].get("data", {}))
    if not isinstance(credentials_data, dict):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_CREDENTIALS_INVALID")
    missing = sorted(REQUIRED_CREDENTIAL_KEYS - set(credentials_data))
    if missing:
        raise TargetBootstrapError(
            "TARGET_AGENT_BOOTSTRAP_CREDENTIALS_INCOMPLETE:" + ",".join(missing)
        )

    mtls = [
        document
        for document in by_kind.get("Secret", [])
        if _metadata(document).get("name") == MTLS_SECRET
    ]
    if len(mtls) != 1:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_MTLS_MISSING")
    mtls_data = mtls[0].get("stringData", mtls[0].get("data", {}))
    if not isinstance(mtls_data, dict):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_MTLS_INVALID")
    missing = sorted(REQUIRED_MTLS_KEYS - set(mtls_data))
    if missing:
        raise TargetBootstrapError(
            "TARGET_AGENT_BOOTSTRAP_MTLS_INCOMPLETE:" + ",".join(missing)
        )
    deployment_spec = deployments[0].get("spec")
    replicas = deployment_spec.get("replicas", 3) if isinstance(deployment_spec, dict) else 3
    if not isinstance(replicas, int) or isinstance(replicas, bool) or replicas < 1:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_REPLICAS_INVALID")
    return {
        "document_count": len(documents),
        "kinds": sorted(by_kind),
        "replicas": replicas,
    }


def _run(
    runner,
    arguments: list[str],
    kubeconfig: Path,
    lease_lost_event: Any,
    timeout: int = 60,
    side_effects: bool = False,
) -> dict[str, Any]:
    if lease_lost_event is not None and lease_lost_event.is_set():
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_COMMAND_LEASE_LOST")
    result = runner(
        arguments,
        timeout=timeout,
        max_output_bytes=8 * 1024 * 1024,
        kubeconfig=str(kubeconfig),
        lease_lost_event=lease_lost_event,
    )
    if not isinstance(result, dict) or result.get("available") is not True:
        raise TargetBootstrapError(
            "TARGET_AGENT_BOOTSTRAP_KUBERNETES_API_FAILED", side_effects
        )
    return result


def _json(result: dict[str, Any], code: str, side_effects: bool = False) -> dict[str, Any]:
    try:
        value = json.loads(result.get("stdout", ""))
    except (TypeError, ValueError) as exc:
        raise TargetBootstrapError(code, side_effects) from exc
    if not isinstance(value, dict):
        raise TargetBootstrapError(code, side_effects)
    return value


def execute_target_agent_bootstrap(
    payload: dict[str, Any],
    *,
    runner,
    lease_lost_event: Any = None,
    environ: Any = None,
) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_PAYLOAD_INVALID")
    bundle_path = _bundle_path(environ)
    kubeconfig = _target_kubeconfig(environ)
    if not kubeconfig.is_file():
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_TARGET_KUBECONFIG_REQUIRED")
    documents = _load_documents(bundle_path)
    summary = _validate_bundle(documents, environ=environ)

    bundle_digest = hashlib.sha256(bundle_path.read_bytes()).hexdigest()
    if payload.get("bundle_sha256") not in (None, bundle_digest):
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_BUNDLE_DIGEST_MISMATCH")

    path = ""
    applied = False
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            suffix=".yaml",
            prefix="target-agent-bootstrap-",
            delete=False,
            encoding="utf-8",
        ) as handle:
            path = handle.name
            yaml.safe_dump_all(documents, handle, sort_keys=False)
        os.chmod(path, 0o600)
        applied = True
        try:
            _run(
                runner,
                ["apply", "--server-side", "--field-manager=ai-agent-eph-agent", "-f", path],
                kubeconfig,
                lease_lost_event,
                timeout=180,
            )
        except TargetBootstrapError as exc:
            raise TargetBootstrapError(exc.code, True) from exc
    finally:
        if path:
            Path(path).unlink(missing_ok=True)

    rollout = _run(
        runner,
        [
            "rollout",
            "status",
            f"deployment/{AGENT_DEPLOYMENT}",
            "--namespace",
            AGENT_NAMESPACE,
            "--timeout=300s",
        ],
        kubeconfig,
        lease_lost_event,
        timeout=330,
        side_effects=True,
    )
    if rollout.get("returncode") != 0:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_ROLLOUT_FAILED", applied)

    namespace = _json(
        _run(
            runner,
            ["get", "namespace", "kube-system", "-o", "json"],
            kubeconfig,
            lease_lost_event,
            side_effects=True,
        ),
        "TARGET_AGENT_BOOTSTRAP_TARGET_CLUSTER_INVALID",
        True,
    )
    target_cluster_uid = namespace.get("metadata", {}).get("uid")
    if not isinstance(target_cluster_uid, str) or not target_cluster_uid:
        raise TargetBootstrapError(
            "TARGET_AGENT_BOOTSTRAP_TARGET_CLUSTER_UID_MISSING", applied
        )

    deployment = _json(
        _run(
            runner,
            [
                "get",
                f"deployment/{AGENT_DEPLOYMENT}",
                "--namespace",
                AGENT_NAMESPACE,
                "-o",
                "json",
            ],
            kubeconfig,
            lease_lost_event,
            side_effects=True,
        ),
        "TARGET_AGENT_BOOTSTRAP_DEPLOYMENT_INVALID",
        True,
    )
    status = deployment.get("status", {})
    ready_replicas = status.get("readyReplicas", 0)
    if not isinstance(ready_replicas, int) or ready_replicas < summary["replicas"]:
        raise TargetBootstrapError("TARGET_AGENT_BOOTSTRAP_NOT_READY", applied)

    return {
        "target_agent_bootstrapped": True,
        "bundle_sha256": bundle_digest,
        "document_count": summary["document_count"],
        "kinds": summary["kinds"],
        "target_cluster_uid": target_cluster_uid,
        "deployment": f"{AGENT_NAMESPACE}/{AGENT_DEPLOYMENT}",
        "ready_replicas": ready_replicas,
        "side_effects": True,
    }
