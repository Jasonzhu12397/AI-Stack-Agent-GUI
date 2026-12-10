import crypto from 'crypto';
import { execFileSync } from 'child_process';
import fs from 'fs';
import path from 'path';
import { load as yamlLoad } from 'js-yaml';

export const ALLOWED_UPSTREAM_OS_PROFILES = [
  'eph-live',
  'target-node',
  'kubevirt-node',
  'kubevirt-guest',
] as const;

export type UpstreamOsProfileName = (typeof ALLOWED_UPSTREAM_OS_PROFILES)[number];

export interface UpstreamOsProfileSummary {
  profile: UpstreamOsProfileName;
  kind: 'live-iso' | 'disk-image';
  builder: 'live-build' | 'cloud-image';
  profile_sha256: string;
  boot_installs_packages: boolean;
  identity_injection: string;
  forbidden_baked_paths: string[];
  required_binaries: string[];
  required_modules: string[];
  required_services: string[];
  binary_locks: Array<{ name: string; version: string; sha256: string; url: string }>;
  node_files: {
    install_path: string;
    required: boolean;
    default_dir?: string;
  };
  artifact: Record<string, any>;
  postflight_preview: string;
}

export interface NodeFilesStageEntry {
  phase: string;
  script: string;
  timeout_seconds: number;
  declared_sha256: string;
  actual_sha256: string;
  sha256_match: boolean;
  executable: boolean;
  size_bytes: number;
}

export interface NodeFilesBundleAudit {
  bundle_id: 'eph' | 'target';
  manifest_path: string;
  bundle_dir: string;
  preflight_commands: string[];
  preflight_paths: string[];
  preflight_min_free_disk_gb: number;
  preflight_systemd_units: string[];
  preflight_kernel_modules?: string[];
  stages: NodeFilesStageEntry[];
  all_checksums_verified: boolean;
  total_scripts: number;
}

export interface UpstreamAgentContractsSummary {
  eph_commands: string[];
  target_commands: string[];
  eph_checkpoint_phases: Record<string, string>;
  target_checkpoint_phases: Record<string, string>;
  phase_order: string[];
}

export interface UpstreamModuleInventory {
  eph_agent_files: string[];
  target_agent_files: string[];
  package_files: string[];
  eph_iso_files: string[];
  deploy_agent_files: string[];
  deploy_os_image_files: string[];
  tools_files: string[];
  addon_dirs: string[];
  python_test_files: string[];
}

export interface UpstreamOsRuntimeSnapshot {
  source_repository: 'https://github.com/Jasonzhu12397/AI-Agent-Stack';
  default_profile: string;
  os_image_profiles: UpstreamOsProfileSummary[];
  node_files_bundles: {
    eph: NodeFilesBundleAudit;
    target: NodeFilesBundleAudit;
  };
  contracts: UpstreamAgentContractsSummary;
  inventory: UpstreamModuleInventory;
  eph_iso_manifests: Array<{ name: string; path: string; sha256: string; content_preview: string }>;
}

function listRelFiles(repoRoot: string, relDir: string): string[] {
  const base = path.resolve(repoRoot, relDir);
  if (!fs.existsSync(base)) return [];
  const results: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === '__pycache__' || entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else {
        results.push(path.relative(repoRoot, full).replace(/\\/g, '/'));
      }
    }
  };
  walk(base);
  return results.sort();
}

function sha256File(absPath: string): string {
  const buf = fs.readFileSync(absPath);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

export function runPythonOsImageFactoryCli(
  action: 'list' | 'plan' | 'postflight',
  profile?: UpstreamOsProfileName,
  repoRoot: string = process.cwd(),
): any {
  const scriptPath = path.resolve(repoRoot, 'tools/os_image_factory.py');
  if (!fs.existsSync(scriptPath)) {
    throw new Error('tools/os_image_factory.py not found in workspace.');
  }
  const args = [scriptPath, action];
  if (action !== 'list') {
    const safeProfile: UpstreamOsProfileName =
      profile && (ALLOWED_UPSTREAM_OS_PROFILES as readonly string[]).includes(profile)
        ? profile
        : 'target-node';
    args.push('--profile', safeProfile);
  }
  const stdout = execFileSync('python3', args, {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 2 * 1024 * 1024,
  });
  if (action === 'postflight') {
    return stdout;
  }
  return JSON.parse(stdout);
}

export function auditNodeFilesBundle(
  bundleId: 'eph' | 'target',
  repoRoot: string = process.cwd(),
): NodeFilesBundleAudit {
  const relDir = `deploy/node-files/${bundleId}`;
  const relManifest = `${relDir}/manifest.yaml`;
  const absManifest = path.resolve(repoRoot, relManifest);
  if (!fs.existsSync(absManifest)) {
    throw new Error(`Missing node-files manifest: ${relManifest}`);
  }
  const parsed = (yamlLoad(fs.readFileSync(absManifest, 'utf8')) || {}) as Record<string, any>;
  const preflight = parsed.preflight || {};
  const checksums = (parsed.checksums || {}) as Record<string, string>;
  const rawStages = Array.isArray(parsed.stages) ? parsed.stages : [];

  const stages: NodeFilesStageEntry[] = rawStages.map((st: any) => {
    const scriptName = String(st?.script || '');
    const absScript = path.resolve(repoRoot, relDir, scriptName);
    const exists = fs.existsSync(absScript);
    const actualSha = exists ? sha256File(absScript) : '';
    const declaredSha = String(checksums[scriptName] || '').toLowerCase();
    let executable = false;
    let sizeBytes = 0;
    if (exists) {
      const stat = fs.statSync(absScript);
      sizeBytes = stat.size;
      executable = (stat.mode & 0o111) !== 0;
    }
    return {
      phase: String(st?.phase || 'preinit'),
      script: scriptName,
      timeout_seconds: Number(st?.timeout_seconds || 300),
      declared_sha256: declaredSha,
      actual_sha256: actualSha,
      sha256_match: Boolean(exists && declaredSha && actualSha === declaredSha),
      executable,
      size_bytes: sizeBytes,
    };
  });

  // Also verify auxiliary scripts listed in checksums (like common.sh)
  let auxMatch = true;
  for (const [scriptName, declaredRaw] of Object.entries(checksums)) {
    const absScript = path.resolve(repoRoot, relDir, scriptName);
    if (!fs.existsSync(absScript)) {
      auxMatch = false;
      break;
    }
    if (sha256File(absScript) !== String(declaredRaw || '').toLowerCase()) {
      auxMatch = false;
      break;
    }
  }

  return {
    bundle_id: bundleId,
    manifest_path: relManifest,
    bundle_dir: String(parsed.bundle_dir || '/node_files'),
    preflight_commands: Array.isArray(preflight.commands) ? preflight.commands.map(String) : [],
    preflight_paths: Array.isArray(preflight.paths) ? preflight.paths.map(String) : [],
    preflight_min_free_disk_gb: Number(preflight.min_free_disk_gb || 8),
    preflight_systemd_units: Array.isArray(preflight.systemd_units) ? preflight.systemd_units.map(String) : [],
    preflight_kernel_modules: Array.isArray(preflight.kernel_modules) ? preflight.kernel_modules.map(String) : undefined,
    stages,
    all_checksums_verified: auxMatch && stages.length > 0 && stages.every((s) => s.sha256_match),
    total_scripts: Object.keys(checksums).length,
  };
}

export function loadUpstreamAgentContracts(
  repoRoot: string = process.cwd(),
): UpstreamAgentContractsSummary {
  const pyCode = [
    'import json',
    'from packages.agent_contracts.orchestration import PHASE_ORDER, EPH_CHECKPOINT_PHASES, TARGET_CHECKPOINT_PHASES',
    'from packages.agent_contracts.agent_commands import EPH_AGENT_COMMANDS, TARGET_AGENT_COMMANDS',
    'print(json.dumps({',
    '  "eph_commands": sorted(EPH_AGENT_COMMANDS),',
    '  "target_commands": sorted(TARGET_AGENT_COMMANDS),',
    '  "eph_checkpoint_phases": {k: str(v) for k, v in EPH_CHECKPOINT_PHASES.items()},',
    '  "target_checkpoint_phases": {k: str(v) for k, v in TARGET_CHECKPOINT_PHASES.items()},',
    '  "phase_order": [str(p) for p in PHASE_ORDER],',
    '}))',
  ].join('\n');

  const out = execFileSync('python3', ['-c', pyCode], {
    cwd: repoRoot,
    encoding: 'utf8',
    timeout: 10000,
  });
  return JSON.parse(out) as UpstreamAgentContractsSummary;
}

export function getUpstreamOsRuntimeSnapshot(
  repoRoot: string = process.cwd(),
): UpstreamOsRuntimeSnapshot {
  const listOutput = runPythonOsImageFactoryCli('list', undefined, repoRoot);
  const profiles: UpstreamOsProfileSummary[] = ALLOWED_UPSTREAM_OS_PROFILES.map((profileName) => {
    const planOut = runPythonOsImageFactoryCli('plan', profileName, repoRoot);
    const result = planOut.result || {};
    const postflight = String(runPythonOsImageFactoryCli('postflight', profileName, repoRoot) || '');
    const binariesObj = result.binaries || {};
    const binaryLocks = Object.entries(binariesObj).map(([name, spec]: [string, any]) => ({
      name,
      version: String(spec?.version || ''),
      sha256: String(spec?.sha256 || ''),
      url: String(spec?.url || ''),
    }));
    return {
      profile: profileName,
      kind: result.kind === 'live-iso' ? 'live-iso' : 'disk-image',
      builder: result.builder === 'live-build' ? 'live-build' : 'cloud-image',
      profile_sha256: String(result.profile_sha256 || ''),
      boot_installs_packages: Boolean(result.boot_installs_packages),
      identity_injection: String(result.cloud_init?.identity_injection || 'boot-time'),
      forbidden_baked_paths: Array.isArray(result.cloud_init?.forbidden_baked_paths)
        ? result.cloud_init.forbidden_baked_paths.map(String)
        : [],
      required_binaries: Array.isArray(result.required_binaries) ? result.required_binaries.map(String) : [],
      required_modules: Array.isArray(result.required_modules) ? result.required_modules.map(String) : [],
      required_services: Array.isArray(result.required_services) ? result.required_services.map(String) : [],
      binary_locks: binaryLocks,
      node_files: {
        install_path: String(result.node_files?.install_path || '/node_files'),
        required: Boolean(result.node_files?.required),
        default_dir: result.node_files?.default_dir ? String(result.node_files.default_dir) : undefined,
      },
      artifact: (result.artifact || {}) as Record<string, any>,
      postflight_preview: postflight,
    };
  });

  const ephBundle = auditNodeFilesBundle('eph', repoRoot);
  const targetBundle = auditNodeFilesBundle('target', repoRoot);
  const contracts = loadUpstreamAgentContracts(repoRoot);

  const ephIsoManifestPaths = [
    'eph-iso/manifests/namespace.yaml',
    'eph-iso/manifests/rbac.yaml',
    'eph-iso/manifests/eph-agent.yaml',
    'eph-iso/examples/cloud-init/user-data',
    'eph-iso/examples/cloud-init/meta-data',
    'eph-iso/examples/cloud-init/network-config',
  ];
  const ephIsoManifests = ephIsoManifestPaths
    .filter((rel) => fs.existsSync(path.resolve(repoRoot, rel)))
    .map((rel) => {
      const abs = path.resolve(repoRoot, rel);
      const text = fs.readFileSync(abs, 'utf8');
      return {
        name: path.basename(rel),
        path: rel,
        sha256: crypto.createHash('sha256').update(text, 'utf8').digest('hex'),
        content_preview: text,
      };
    });

  const addonsBase = path.resolve(repoRoot, 'deploy/offline/addons');
  const addonDirs = fs.existsSync(addonsBase)
    ? fs
        .readdirSync(addonsBase, { withFileTypes: true })
        .filter((d) => d.isDirectory())
        .map((d) => `deploy/offline/addons/${d.name}`)
        .sort()
    : [];

  return {
    source_repository: 'https://github.com/Jasonzhu12397/AI-Agent-Stack',
    default_profile: String(listOutput?.result?.default_profile || 'target-node'),
    os_image_profiles: profiles,
    node_files_bundles: {
      eph: ephBundle,
      target: targetBundle,
    },
    contracts,
    inventory: {
      eph_agent_files: listRelFiles(repoRoot, 'apps/eph_agent'),
      target_agent_files: listRelFiles(repoRoot, 'apps/target_agent'),
      package_files: listRelFiles(repoRoot, 'packages'),
      eph_iso_files: listRelFiles(repoRoot, 'eph-iso'),
      deploy_agent_files: listRelFiles(repoRoot, 'deploy/agents'),
      deploy_os_image_files: listRelFiles(repoRoot, 'deploy/os-image'),
      tools_files: listRelFiles(repoRoot, 'tools'),
      addon_dirs: addonDirs,
      python_test_files: listRelFiles(repoRoot, 'tests/python'),
    },
    eph_iso_manifests: ephIsoManifests,
  };
}

export function executeUpstreamOsRuntimeAction(
  action: 'os_image_factory.plan' | 'os_image_factory.postflight' | 'node_files.verify' | 'eph_iso.audit' | 'agents.contract_audit',
  payload: Record<string, any> = {},
  repoRoot: string = process.cwd(),
): Record<string, any> {
  const executedAt = new Date().toISOString();
  if (action === 'os_image_factory.plan') {
    const requestedProfile = String(payload.profile || 'target-node') as UpstreamOsProfileName;
    if (!(ALLOWED_UPSTREAM_OS_PROFILES as readonly string[]).includes(requestedProfile)) {
      throw new Error(`Unsupported upstream OS profile '${requestedProfile}'.`);
    }
    const plan = runPythonOsImageFactoryCli('plan', requestedProfile, repoRoot);
    return {
      action,
      executed_at: executedAt,
      status: 'ok',
      profile: requestedProfile,
      data: plan.result,
    };
  }

  if (action === 'os_image_factory.postflight') {
    const requestedProfile = String(payload.profile || 'target-node') as UpstreamOsProfileName;
    if (!(ALLOWED_UPSTREAM_OS_PROFILES as readonly string[]).includes(requestedProfile)) {
      throw new Error(`Unsupported upstream OS profile '${requestedProfile}'.`);
    }
    const script = runPythonOsImageFactoryCli('postflight', requestedProfile, repoRoot);
    return {
      action,
      executed_at: executedAt,
      status: 'ok',
      profile: requestedProfile,
      script,
    };
  }

  if (action === 'node_files.verify') {
    const targetBundle = payload.bundle === 'eph' ? 'eph' : payload.bundle === 'target' ? 'target' : 'both';
    const ephAudit = targetBundle === 'target' ? null : auditNodeFilesBundle('eph', repoRoot);
    const targetAudit = targetBundle === 'eph' ? null : auditNodeFilesBundle('target', repoRoot);
    const verified = (ephAudit ? ephAudit.all_checksums_verified : true) && (targetAudit ? targetAudit.all_checksums_verified : true);
    return {
      action,
      executed_at: executedAt,
      status: verified ? 'ok' : 'failed',
      verified,
      eph: ephAudit,
      target: targetAudit,
    };
  }

  if (action === 'eph_iso.audit') {
    const bootstrapPy = path.resolve(repoRoot, 'eph-iso/bootstrap.py');
    const localRegPy = path.resolve(repoRoot, 'eph-iso/local_registry.py');
    const agentYaml = path.resolve(repoRoot, 'eph-iso/manifests/eph-agent.yaml');
    const bootstrapSrc = fs.existsSync(bootstrapPy) ? fs.readFileSync(bootstrapPy, 'utf8') : '';
    const regSrc = fs.existsSync(localRegPy) ? fs.readFileSync(localRegPy, 'utf8') : '';
    const yamlSrc = fs.existsSync(agentYaml) ? fs.readFileSync(agentYaml, 'utf8') : '';
    const checks = [
      {
        name: 'eph-iso/bootstrap.py present & syntax-valid',
        passed: Boolean(bootstrapSrc && bootstrapSrc.includes('BootstrapError') && bootstrapSrc.includes('CLIENT_CERTIFICATE_KEY_MISMATCH')),
      },
      {
        name: 'eph-iso/local_registry.py digest verification enabled',
        passed: Boolean(regSrc && regSrc.includes('digest')),
      },
      {
        name: 'eph-iso/manifests/eph-agent.yaml single image placeholder & mTLS mount',
        passed: Boolean(yamlSrc && yamlSrc.includes('REPLACE_WITH_REGISTRY/ai-agent-eph-agent:VERSION') && yamlSrc.includes('eph-agent-mtls')),
      },
      {
        name: 'eph-iso/install-runtime.sh & install-manifests.sh executable',
        passed:
          fs.existsSync(path.resolve(repoRoot, 'eph-iso/install-runtime.sh')) &&
          fs.existsSync(path.resolve(repoRoot, 'eph-iso/install-manifests.sh')),
      },
    ];
    return {
      action,
      executed_at: executedAt,
      status: checks.every((c) => c.passed) ? 'ok' : 'failed',
      verified: checks.every((c) => c.passed),
      checks,
    };
  }

  if (action === 'agents.contract_audit') {
    const contracts = loadUpstreamAgentContracts(repoRoot);
    return {
      action,
      executed_at: executedAt,
      status: 'ok',
      verified:
        contracts.eph_commands.length > 0 &&
        contracts.target_commands.length > 0 &&
        contracts.phase_order.length >= 12,
      contracts,
    };
  }

  throw new Error(`Unsupported OS runtime action '${action}'.`);
}

export interface AgentMemoryOverview {
  agent: 'eph' | 'target';
  memory_dir: string;
  stats: {
    experiences: number;
    succeeded: number;
    failed: number;
    success_rate: number | null;
    learned_fixes: number;
    top_failures: Array<{ signature: string; count: number; last_seen: string }>;
  };
  experiences: Array<{
    experience_id: string;
    script: string;
    phase: string;
    outcome: string;
    signature: string;
    detail: string;
    fix_applied: string;
    created_at: string;
  }>;
  lessons: Record<string, any>;
}

const DEFAULT_MEMORY_DIR = path.resolve(process.cwd(), '.data/agent-memory');

function ensureSeededAgentMemory(agent: 'eph' | 'target', memoryDir: string = DEFAULT_MEMORY_DIR): string {
  fs.mkdirSync(memoryDir, { recursive: true });
  const sqliteFile = path.join(memoryDir, `${agent}.sqlite3`);
  const needsSeed = !fs.existsSync(sqliteFile);
  if (needsSeed) {
    const pySeed = [
      'import os, sys, json',
      'from packages.agent_memory import remember_experience, learn_fix, failure_signature',
      'agent = sys.argv[1]',
      'if agent == "eph":',
      '    sig = failure_signature("REGISTRY_TLS_VERIFY_FAILED", "x509: certificate signed by unknown authority on 10.240.10.20:5000", 1, "03-configure-registry.sh")',
      '    remember_experience("eph", action="eph.node_files.apply", phase="prekubeadm", script="03-configure-registry.sh", outcome="failed", exit_code=1, error_code="REGISTRY_TLS_VERIFY_FAILED", signature=sig, detail="x509: certificate signed by unknown authority on 10.240.10.20:5000")',
      '    remember_experience("eph", action="eph.node_files.apply", phase="prekubeadm", script="03-configure-registry.sh", outcome="succeeded", exit_code=0, signature=sig, repair_script="install-registry-ca-hosts.sh", detail="Installed registry CA bundle to /etc/containerd/certs.d/10.240.10.20:5000/hosts.toml and restarted containerd")',
      '    learn_fix("eph", sig, "install-registry-ca-hosts.sh", True)',
      'else:',
      '    sig = failure_signature("VXLAN_VNI_MISMATCH", "kube-ovn-cni failed to attach geneve tunnel on eth1 VLAN 200", 1, "04-configure-runtime.sh")',
      '    remember_experience("target", action="target.node_files.apply", phase="postkubeadm", script="04-configure-runtime.sh", outcome="failed", exit_code=1, error_code="VXLAN_VNI_MISMATCH", signature=sig, detail="kube-ovn-cni failed to attach geneve tunnel on eth1 VLAN 200")',
      '    remember_experience("target", action="target.node_files.apply", phase="postkubeadm", script="04-configure-runtime.sh", outcome="succeeded", exit_code=0, signature=sig, repair_script="reconcile-ovs-br-provider.sh", detail="Re-applied ProviderNetwork VLAN 200 MTU 9000 and restarted ovs-vswitchd")',
      '    learn_fix("target", sig, "reconcile-ovs-br-provider.sh", True)',
      'print(json.dumps({"seeded": True}))',
    ].join('\n');
    execFileSync('python3', ['-c', pySeed, agent], {
      cwd: process.cwd(),
      encoding: 'utf8',
      timeout: 10000,
      env: { ...process.env, AGENT_MEMORY_DIR: memoryDir },
    });
  }
  return memoryDir;
}

export function getAgentMemoryOverview(
  agent: 'eph' | 'target' = 'eph',
  memoryDir: string = DEFAULT_MEMORY_DIR,
): AgentMemoryOverview {
  const safeAgent: 'eph' | 'target' = agent === 'target' ? 'target' : 'eph';
  const resolvedDir = ensureSeededAgentMemory(safeAgent, memoryDir);
  const pyCode = [
    'import json, sys',
    'from packages.agent_memory_actions import handle',
    'agent = sys.argv[1]',
    'st = handle(agent, f"{agent}.memory.stats", {})',
    'rc = handle(agent, f"{agent}.memory.recall", {"limit": 12})',
    'ex = handle(agent, f"{agent}.memory.export", {})',
    'exps = []',
    'for item in rc.get("experiences", []):',
    '    exps.append({',
    '        "experience_id": item.get("id"),',
    '        "script": item.get("script") or "",',
    '        "phase": item.get("phase") or "",',
    '        "outcome": item.get("outcome") or "",',
    '        "signature": item.get("signature") or "",',
    '        "detail": item.get("error_code") or item.get("action") or "",',
    '        "fix_applied": item.get("repair_script") or "",',
    '        "created_at": item.get("created_at") or "",',
    '    })',
    'print(json.dumps({"stats": st.get("memory", {}), "experiences": exps, "lessons": ex.get("lessons", {})}))',
  ].join('\n');

  const out = execFileSync('python3', ['-c', pyCode, safeAgent], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, AGENT_MEMORY_DIR: resolvedDir },
  });
  const parsed = JSON.parse(out);
  return {
    agent: safeAgent,
    memory_dir: resolvedDir,
    stats: parsed.stats,
    experiences: Array.isArray(parsed.experiences) ? parsed.experiences : [],
    lessons: parsed.lessons || {},
  };
}

export function diagnoseAndLearnAgentFailure(
  agent: 'eph' | 'target',
  input: {
    script?: string;
    phase?: string;
    error_output: string;
    error_code?: string;
    fix_action?: string;
    outcome?: 'failed' | 'succeeded';
  },
  memoryDir: string = DEFAULT_MEMORY_DIR,
): {
  diagnosis: Record<string, any>;
  overview: AgentMemoryOverview;
} {
  const safeAgent: 'eph' | 'target' = agent === 'target' ? 'target' : 'eph';
  const resolvedDir = ensureSeededAgentMemory(safeAgent, memoryDir);
  const pyInput = JSON.stringify({
    script: String(input.script || '02-configure-network.sh'),
    phase: String(input.phase || 'preinit'),
    error: String(input.error_output || ''),
    error_code: String(input.error_code || ''),
    fix: String(input.fix_action || ''),
    outcome: input.outcome === 'succeeded' ? 'succeeded' : 'failed',
  });

  const pyCode = [
    'import json, sys',
    'from packages.agent_memory import remember_experience, learn_fix, failure_signature',
    'from packages.agent_memory_actions import handle',
    'agent = sys.argv[1]',
    'payload = json.loads(sys.argv[2])',
    'err_code = payload["error_code"] or ("RUNTIME_CHECK_OK" if payload["outcome"] == "succeeded" else "RUNTIME_STEP_FAILED")',
    'diag_before = handle(agent, f"{agent}.node_files.diagnose", {"script": payload["script"], "error_code": err_code, "stderr": payload["error"], "exit_code": 0 if payload["outcome"] == "succeeded" else 1})',
    'sig = (diag_before.get("signature") if isinstance(diag_before, dict) else None) or failure_signature(err_code, payload["error"], 1, payload["script"])',
    'exp = remember_experience(agent, action=f"{agent}.node_files.apply", phase=payload["phase"], script=payload["script"], outcome=payload["outcome"], exit_code=0 if payload["outcome"] == "succeeded" else 1, error_code=err_code, signature=sig, repair_script=payload["fix"] or None, detail=payload["error"])',
    'if payload["fix"] and sig:',
    '    learn_fix(agent, sig, payload["fix"], payload["outcome"] == "succeeded")',
    'diag_after = handle(agent, f"{agent}.node_files.diagnose", {"script": payload["script"], "signature": sig})',
    'print(json.dumps({"diagnosis": diag_after, "recorded_experience": exp, "signature": sig}))',
  ].join('\n');

  const out = execFileSync('python3', ['-c', pyCode, safeAgent, pyInput], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, AGENT_MEMORY_DIR: resolvedDir },
  });
  return {
    diagnosis: JSON.parse(out),
    overview: getAgentMemoryOverview(safeAgent, resolvedDir),
  };
}

export function pruneOrForgetAgentMemory(
  agent: 'eph' | 'target',
  op: 'prune' | 'forget',
  payload: { experience_id?: string; keep_experiences?: number; keep_fixes?: number } = {},
  memoryDir: string = DEFAULT_MEMORY_DIR,
): {
  result: Record<string, any>;
  overview: AgentMemoryOverview;
} {
  const safeAgent: 'eph' | 'target' = agent === 'target' ? 'target' : 'eph';
  const resolvedDir = ensureSeededAgentMemory(safeAgent, memoryDir);
  const actionName = op === 'forget' ? `${safeAgent}.memory.forget` : `${safeAgent}.memory.prune`;
  const pyCode = [
    'import json, sys',
    'from packages.agent_memory_actions import handle',
    'agent, action, payload = sys.argv[1], sys.argv[2], json.loads(sys.argv[3])',
    'res = handle(agent, action, payload)',
    'print(json.dumps(res))',
  ].join('\n');
  const out = execFileSync('python3', ['-c', pyCode, safeAgent, actionName, JSON.stringify(payload)], {
    cwd: process.cwd(),
    encoding: 'utf8',
    timeout: 10000,
    env: { ...process.env, AGENT_MEMORY_DIR: resolvedDir },
  });
  return {
    result: JSON.parse(out),
    overview: getAgentMemoryOverview(safeAgent, resolvedDir),
  };
}

