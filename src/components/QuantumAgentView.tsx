import React, { useState, useEffect, useCallback } from 'react';
import {
  Atom,
  Play,
  Sparkles,
  RotateCcw,
  Undo2,
  Plus,
  Trash2,
  Copy,
  Check,
  Activity,
  FlaskConical,
  Code2,
  History,
  RefreshCw,
  Download,
  Upload,
  Save,
  X,
} from 'lucide-react';
import { apiFetch } from '../utils/apiClient';
import { useLanguage } from '../context/LanguageContext';

export type QuantumGateType =
  | 'H'
  | 'X'
  | 'Y'
  | 'Z'
  | 'S'
  | 'T'
  | 'RX'
  | 'RY'
  | 'RZ'
  | 'CNOT'
  | 'CZ'
  | 'SWAP';

interface QuantumGateOp {
  id: string;
  gate: QuantumGateType;
  targets: number[];
  controls?: number[];
  theta?: number;
  label?: string;
}

interface QuantumCircuitSpec {
  name: string;
  description: string;
  description_zh: string;
  num_qubits: number;
  gates: QuantumGateOp[];
  preset_id?: string;
}

interface StateAmplitudeRow {
  index: number;
  bitstring: string;
  re: number;
  im: number;
  probability: number;
  phase_rad: number;
  sampled_count: number;
  sampled_probability: number;
}

interface QubitBlochReadout {
  qubit: number;
  expectation_x: number;
  expectation_y: number;
  expectation_z: number;
  prob_one: number;
  purity: number;
}

interface QuantumSimulationResult {
  run_id: string;
  circuit: QuantumCircuitSpec;
  shots: number;
  noise_depolarizing: number;
  execution_backend: 'STATEVECTOR_EXACT' | 'STATEVECTOR_DEPOLARIZING_NOISE';
  simulation_baseline: true;
  statevector_dim: number;
  entanglement_entropy_bits: number;
  circuit_depth: number;
  two_qubit_gate_count: number;
  overall_purity: number;
  bloch_vectors: QubitBlochReadout[];
  amplitudes: StateAmplitudeRow[];
  measurement_histogram: { bitstring: string; theoretical_prob: number; counts: number; sampled_prob: number }[];
  openqasm_2: string;
  qiskit_python: string;
  created_at: string;
  duration_ms: number;
}

interface VqeSweepPoint {
  theta: number;
  energy_hartree: number;
  exact_fci_hartree: number;
  prob_01: number;
  prob_10: number;
}

interface VqeSweepResult {
  molecule: string;
  ansatz: string;
  bond_length_angstrom: number;
  optimal_theta: number;
  ground_energy_hartree: number;
  exact_fci_hartree: number;
  chemical_accuracy_delta_ha: number;
  sweep: VqeSweepPoint[];
  optimal_simulation: QuantumSimulationResult;
}

interface NoiseSweepPoint {
  noise_depolarizing: number;
  effective_noise: number;
  state_fidelity: number;
  overall_purity: number;
  entanglement_entropy_bits: number;
}

interface NoiseSweepResult {
  circuit_name: string;
  num_qubits: number;
  gate_count: number;
  shots: number;
  points: NoiseSweepPoint[];
}

interface QuantumPresetSummary {
  id: string;
  name: string;
  name_zh: string;
  category: 'ENTANGLEMENT' | 'ALGORITHM' | 'VARIATIONAL';
  num_qubits: number;
  description: string;
  description_zh: string;
  gates: QuantumGateOp[];
}

interface QuantumAgentExperimentRecord {
  id: string;
  tenant_id: string;
  actor_id: string;
  goal_prompt: string;
  synthesis_mode: 'live_llm' | 'deterministic_compiler';
  model_used: string;
  analysis: string;
  circuit: QuantumCircuitSpec;
  simulation: QuantumSimulationResult;
  created_at: string;
}

const SINGLE_GATES: QuantumGateType[] = ['H', 'X', 'Y', 'Z', 'S', 'T', 'RX', 'RY', 'RZ'];
const TWO_QUBIT_GATES: QuantumGateType[] = ['CNOT', 'CZ', 'SWAP'];
const ROTATION_GATES = new Set<QuantumGateType>(['RX', 'RY', 'RZ']);

export const QuantumAgentView: React.FC = () => {
  const { language } = useLanguage();
  const isZh = language === 'zh';

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [presets, setPresets] = useState<QuantumPresetSummary[]>([]);
  const [experiments, setExperiments] = useState<QuantumAgentExperimentRecord[]>([]);

  const [circuit, setCircuit] = useState<QuantumCircuitSpec>({
    name: 'Bell State |Φ⁺⟩',
    description: 'Two-qubit maximally entangled Bell pair via Hadamard and CNOT',
    description_zh: '通过 Hadamard 与 CNOT 制备两量子比特最大纠缠 Bell 态 |Φ⁺⟩',
    num_qubits: 2,
    gates: [
      { id: 'bell_h0', gate: 'H', targets: [0] },
      { id: 'bell_cnot', gate: 'CNOT', controls: [0], targets: [1] },
    ],
    preset_id: 'bell',
  });
  const [shots, setShots] = useState<number>(1024);
  const [noiseDepolarizing, setNoiseDepolarizing] = useState<number>(0);

  const [simulation, setSimulation] = useState<QuantumSimulationResult | null>(null);
  const [simulating, setSimulating] = useState(false);

  const [goalPrompt, setGoalPrompt] = useState('');
  const [synthesizing, setSynthesizing] = useState(false);
  const [activeSynthesisNote, setActiveSynthesisNote] = useState<{
    mode: string;
    model: string;
    analysis: string;
  } | null>(null);

  const [vqeResult, setVqeResult] = useState<VqeSweepResult | null>(null);
  const [runningVqe, setRunningVqe] = useState(false);
  const [bondLengthAngstrom, setBondLengthAngstrom] = useState<number>(0.735);
  const [noiseSweep, setNoiseSweep] = useState<NoiseSweepResult | null>(null);
  const [runningNoiseSweep, setRunningNoiseSweep] = useState(false);
  const [savingExperiment, setSavingExperiment] = useState(false);
  const [savedBanner, setSavedBanner] = useState<string | null>(null);

  // Composer state
  const [newGateType, setNewGateType] = useState<QuantumGateType>('H');
  const [newTargetQubit, setNewTargetQubit] = useState<number>(0);
  const [newControlQubit, setNewControlQubit] = useState<number>(0);
  const [newThetaPiFrac, setNewThetaPiFrac] = useState<string>('0.5');

  // Bottom inspector tab
  const [inspectTab, setInspectTab] = useState<'amplitudes' | 'bloch' | 'code' | 'history'>('amplitudes');
  const [codeFormat, setCodeFormat] = useState<'qasm' | 'qiskit'>('qasm');
  const [copiedCode, setCopiedCode] = useState(false);
  const [showQasmImport, setShowQasmImport] = useState(false);
  const [qasmImportText, setQasmImportText] = useState(
    'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\nh q[0];\ncx q[0],q[1];',
  );
  const [importingQasm, setImportingQasm] = useState(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{
        data: {
          presets: QuantumPresetSummary[];
          default_simulation: QuantumSimulationResult;
          experiments: QuantumAgentExperimentRecord[];
        };
      }>('/quantum/overview');
      const d = res.data;
      setPresets(d.presets || []);
      setExperiments(d.experiments || []);
      if (d.default_simulation) {
        setSimulation(d.default_simulation);
        setCircuit(d.default_simulation.circuit);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '加载量子计算引擎失败' : 'Failed to initialize Quantum AI engine'));
    } finally {
      setLoading(false);
    }
  }, [isZh]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  const executeSimulation = async (
    targetCircuit: QuantumCircuitSpec,
    targetShots = shots,
    targetNoise = noiseDepolarizing,
  ) => {
    setSimulating(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ data: QuantumSimulationResult }>('/quantum/simulate', {
        method: 'POST',
        body: {
          circuit: targetCircuit,
          shots: targetShots,
          noise_depolarizing: targetNoise,
        },
      });
      setSimulation(res.data);
      setCircuit(res.data.circuit);
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '量子态向量仿真执行失败' : 'Quantum statevector simulation failed'));
    } finally {
      setSimulating(false);
    }
  };

  const handleSelectPreset = async (preset: QuantumPresetSummary) => {
    const nextCircuit: QuantumCircuitSpec = {
      name: preset.name,
      description: preset.description,
      description_zh: preset.description_zh,
      num_qubits: preset.num_qubits,
      gates: preset.gates.map((g) => ({ ...g })),
      preset_id: preset.id,
    };
    setActiveSynthesisNote(null);
    setNewControlQubit(0);
    setNewTargetQubit(preset.num_qubits > 1 ? 1 : 0);
    await executeSimulation(nextCircuit, shots, noiseDepolarizing);
  };

  const handleChangeNumQubits = async (n: number) => {
    const filteredGates = circuit.gates.filter((g) => {
      const tOk = g.targets.every((t) => t < n);
      const cOk = (g.controls || []).every((c) => c < n);
      return tOk && cOk;
    });
    const nextCircuit: QuantumCircuitSpec = {
      ...circuit,
      num_qubits: n,
      gates: filteredGates,
    };
    if (newTargetQubit >= n) setNewTargetQubit(Math.max(0, n - 1));
    if (newControlQubit >= n) setNewControlQubit(0);
    setCircuit(nextCircuit);
    await executeSimulation(nextCircuit, shots, noiseDepolarizing);
  };

  const handleAddGate = async () => {
    const isTwo = TWO_QUBIT_GATES.includes(newGateType);
    const numQ = circuit.num_qubits;
    if (isTwo && numQ < 2) {
      setErrorMsg(isZh ? '双比特门至少需要 2 个量子比特。' : 'Two-qubit gates require at least 2 qubits.');
      return;
    }

    let ctrl = Math.min(newControlQubit, numQ - 1);
    let tgt = Math.min(newTargetQubit, numQ - 1);
    if (isTwo && ctrl === tgt) {
      tgt = (ctrl + 1) % numQ;
    }

    const theta = ROTATION_GATES.has(newGateType)
      ? Number(((parseFloat(newThetaPiFrac) || 0.5) * Math.PI).toFixed(4))
      : undefined;

    const op: QuantumGateOp =
      newGateType === 'SWAP'
        ? { id: `g_${Date.now()}`, gate: 'SWAP', targets: [ctrl, tgt] }
        : isTwo
          ? { id: `g_${Date.now()}`, gate: newGateType, controls: [ctrl], targets: [tgt] }
          : { id: `g_${Date.now()}`, gate: newGateType, targets: [tgt], theta };

    const nextCircuit: QuantumCircuitSpec = {
      ...circuit,
      gates: [...circuit.gates, op],
    };
    await executeSimulation(nextCircuit, shots, noiseDepolarizing);
  };

  const handleUndoGate = async () => {
    if (circuit.gates.length === 0) return;
    const nextCircuit: QuantumCircuitSpec = {
      ...circuit,
      gates: circuit.gates.slice(0, -1),
    };
    await executeSimulation(nextCircuit, shots, noiseDepolarizing);
  };

  const handleClearGates = async () => {
    const nextCircuit: QuantumCircuitSpec = {
      ...circuit,
      name: `${circuit.num_qubits}-Qubit Custom Circuit`,
      gates: [],
    };
    await executeSimulation(nextCircuit, shots, noiseDepolarizing);
  };

  const handleRemoveGateAt = async (indexToRemove: number) => {
    const nextGates = circuit.gates.filter((_, idx) => idx !== indexToRemove);
    const nextCircuit: QuantumCircuitSpec = {
      ...circuit,
      preset_id: undefined,
      gates: nextGates,
    };
    await executeSimulation(nextCircuit, shots, noiseDepolarizing);
  };

  const handleSynthesize = async (promptOverride?: string) => {
    const goal = (promptOverride ?? goalPrompt).trim();
    if (!goal || synthesizing) return;
    setSynthesizing(true);
    setErrorMsg(null);
    if (promptOverride) setGoalPrompt(promptOverride);

    try {
      const res = await apiFetch<{ data: QuantumAgentExperimentRecord }>('/quantum/agent/synthesize', {
        method: 'POST',
        body: {
          goal_prompt: goal,
          shots,
          noise_depolarizing: noiseDepolarizing,
        },
      });
      const exp = res.data;
      setCircuit(exp.circuit);
      setSimulation(exp.simulation);
      setActiveSynthesisNote({
        mode: exp.synthesis_mode,
        model: exp.model_used,
        analysis: exp.analysis,
      });
      setExperiments((prev) => [exp, ...prev.filter((x) => x.id !== exp.id)].slice(0, 20));
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '量子 AI 线路综合失败' : 'Quantum AI synthesis failed'));
    } finally {
      setSynthesizing(false);
    }
  };

  const handleRunVqeSweep = async (bondLengthOverride?: number) => {
    const r = bondLengthOverride ?? bondLengthAngstrom;
    setRunningVqe(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ data: VqeSweepResult }>('/quantum/vqe/sweep', {
        method: 'POST',
        body: {
          steps: 25,
          shots,
          noise_depolarizing: noiseDepolarizing,
          bond_length_angstrom: r,
        },
      });
      setVqeResult(res.data);
      if (res.data.optimal_simulation) {
        setSimulation(res.data.optimal_simulation);
        setCircuit(res.data.optimal_simulation.circuit);
      }
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? 'H₂ VQE 参数扫描失败' : 'H2 VQE parameter sweep failed'));
    } finally {
      setRunningVqe(false);
    }
  };

  const handleImportQasm = async () => {
    if (!qasmImportText.trim() || importingQasm) return;
    setImportingQasm(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ data: QuantumSimulationResult }>('/quantum/qasm/parse', {
        method: 'POST',
        body: {
          qasm_source: qasmImportText,
          shots,
          noise_depolarizing: noiseDepolarizing,
        },
      });
      setSimulation(res.data);
      setCircuit(res.data.circuit);
      setShowQasmImport(false);
      setActiveSynthesisNote(null);
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? 'OpenQASM 2.0 解析失败' : 'Failed to parse OpenQASM 2.0'));
    } finally {
      setImportingQasm(false);
    }
  };

  const handleCopyCode = async () => {
    if (!simulation) return;
    const text = codeFormat === 'qasm' ? simulation.openqasm_2 : simulation.qiskit_python;
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 1800);
    } catch {
      // ignore clipboard errors in restricted browsers
    }
  };

  const handleDownloadCode = () => {
    if (!simulation) return;
    const text = codeFormat === 'qasm' ? simulation.openqasm_2 : simulation.qiskit_python;
    const ext = codeFormat === 'qasm' ? 'qasm' : 'py';
    const baseName = circuit.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'quantum_circuit';
    const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}.${ext}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleRunNoiseSweep = async () => {
    setRunningNoiseSweep(true);
    setErrorMsg(null);
    try {
      const res = await apiFetch<{ data: NoiseSweepResult }>('/quantum/noise-sweep', {
        method: 'POST',
        body: { circuit, shots },
      });
      setNoiseSweep(res.data);
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '退相干噪声扫描失败' : 'Noise decoherence sweep failed'));
    } finally {
      setRunningNoiseSweep(false);
    }
  };

  const handleSaveExperiment = async () => {
    if (circuit.gates.length === 0 || savingExperiment) return;
    setSavingExperiment(true);
    setErrorMsg(null);
    setSavedBanner(null);
    try {
      const res = await apiFetch<{ data: QuantumAgentExperimentRecord }>('/quantum/experiments', {
        method: 'POST',
        body: {
          circuit,
          shots,
          noise_depolarizing: noiseDepolarizing,
        },
      });
      const rec = res.data;
      setExperiments((prev) => [rec, ...prev.filter((x) => x.id !== rec.id)].slice(0, 20));
      setSavedBanner(
        isZh
          ? `已将「${rec.circuit.name}」保存到实验记录 (WAL)`
          : `Saved "${rec.circuit.name}" to persistent experiment history.`,
      );
      setTimeout(() => setSavedBanner(null), 3500);
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '保存量子实验记录失败' : 'Failed to save quantum experiment'));
    } finally {
      setSavingExperiment(false);
    }
  };

  const handleExportJsonReport = () => {
    if (!simulation) return;
    const baseName = circuit.name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'quantum_circuit';
    const report = {
      exported_at: new Date().toISOString(),
      circuit,
      simulation,
      vqe_result: vqeResult,
      noise_sweep: noiseSweep,
    };
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${baseName}-telemetry.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const handleDeleteExperiment = async (expId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setErrorMsg(null);
    try {
      await apiFetch(`/quantum/experiments/${encodeURIComponent(expId)}`, {
        method: 'DELETE',
      });
      setExperiments((prev) => prev.filter((item) => item.id !== expId));
    } catch (err: any) {
      setErrorMsg(err?.message || (isZh ? '删除实验记录失败' : 'Failed to delete experiment'));
    }
  };

  const quickGoalPrompts = isZh
    ? [
        '构建两比特 Bell 纠缠态电路',
        '生成 4 比特 GHZ 最大纠缠态',
        '构造 Grover 算法搜索 |10⟩ 标记态',
        '生成 3 比特量子傅里叶变换 QFT 线路',
        '构建 H2 分子 STO-3G 基态能量 VQE 拟设',
        '构建 3 比特量子隐形传态协议',
        '生成 QAOA Max-Cut 组合优化线路',
      ]
    : [
        'Build a 2-qubit Bell entangled circuit',
        'Create a 4-qubit GHZ entangled circuit',
        'Grover search circuit targeting |10> state',
        '3-qubit Quantum Fourier Transform circuit',
        'VQE ansatz for H2 molecule ground energy',
        '3-qubit quantum state teleportation protocol',
        'QAOA Max-Cut optimization circuit',
      ];

  // SVG Circuit Schematic Geometry
  const gateCols = Math.max(1, circuit.gates.length);
  const colWidth = 64;
  const rowHeight = 46;
  const padLeft = 58;
  const svgWidth = Math.max(460, padLeft + gateCols * colWidth + 40);
  const svgHeight = circuit.num_qubits * rowHeight + 28;

  return (
    <div className="flex-1 overflow-y-auto px-4 sm:px-6 lg:px-8 py-6 bg-[#F8FAFC]">
      <div className="max-w-7xl mx-auto space-y-5">
        {/* Precision Scientific Instrument Header */}
        <header className="rounded-xl bg-[#0F172A] border border-slate-800 px-6 py-5 text-white flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-[11px] font-mono text-cyan-300 tracking-wide">
              {isZh
                ? 'Qubit 量子计算 AI 架构师 · 精确复数态矢量 + 退极化噪声通道 · simulation_baseline: true'
                : 'Qubit Quantum AI Architect · Exact Complex Statevector + Depolarizing Channel · simulation_baseline: true'}
            </div>
            <h1 className="text-xl font-bold text-white flex items-center gap-2.5 tracking-tight">
              <Atom className="w-5 h-5 text-cyan-400 shrink-0" />
              <span>{isZh ? '量子计算 AI Agent 工作台' : 'Quantum Computing AI Agent Console'}</span>
            </h1>
            <p className="text-xs text-slate-300 max-w-3xl">
              {isZh
                ? '基于自然语言自动综合 1–6 比特量子线路，实时计算 2ⁿ 维复振幅、Bloch 期望向量、二分纠缠熵 S(ρ)、H₂ VQE 变分基态能量与 OpenQASM 2.0 / Qiskit 导出。'
                : 'Synthesize 1–6 qubit circuits from natural language goals, inspect exact 2ⁿ complex amplitudes, Bloch vectors, bipartite entanglement entropy, H₂ VQE optimization, and OpenQASM 2.0 / Qiskit transpilation.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => void handleRunNoiseSweep()}
              disabled={runningNoiseSweep || circuit.gates.length === 0}
              className="px-3 py-2 rounded-lg border border-blue-500/40 bg-blue-600/20 hover:bg-blue-600/30 text-blue-100 text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <Activity className="w-3.5 h-3.5 text-cyan-300" />
              <span>
                {runningNoiseSweep
                  ? isZh
                    ? '退相干扫描中…'
                    : 'Sweeping Noise…'
                  : isZh
                    ? '噪声退相干曲线'
                    : 'Noise Decoherence Sweep'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void handleRunVqeSweep()}
              disabled={runningVqe}
              className="px-3.5 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50 whitespace-nowrap"
            >
              <FlaskConical className="w-3.5 h-3.5" />
              <span>
                {runningVqe
                  ? isZh
                    ? 'VQE 扫描中…'
                    : 'Running VQE…'
                  : isZh
                    ? '运行 H₂ VQE 基态优化'
                    : 'Run H₂ VQE Sweep'}
              </span>
            </button>
            <button
              type="button"
              onClick={() => void loadOverview()}
              className="px-3 py-2 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 text-slate-100 text-xs font-medium inline-flex items-center gap-1.5 transition cursor-pointer whitespace-nowrap"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>{isZh ? '刷新基线' : 'Reset View'}</span>
            </button>
          </div>
        </header>

        {errorMsg && (
          <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs text-rose-700">
            {errorMsg}
          </div>
        )}

        {/* Simulation Controls & Live Metrics Strip */}
        <section className="rounded-xl border border-slate-200 bg-white p-4 grid grid-cols-1 xl:grid-cols-12 gap-4 items-center text-xs">
          <div className="xl:col-span-6 flex flex-wrap items-end gap-4">
            <div>
              <label className="block text-[11px] text-slate-500 mb-1.5">
                {isZh ? '量子比特数 (1–6)' : 'Qubits (1–6)'}
              </label>
              <div className="inline-flex items-center gap-1 font-mono">
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => void handleChangeNumQubits(n)}
                    className={`px-2 py-1 rounded text-xs cursor-pointer transition ${
                      circuit.num_qubits === n
                        ? 'bg-[#2563EB] text-white font-semibold'
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {n}q
                  </button>
                ))}
              </div>
            </div>

            <div className="min-w-[122px]">
              <label className="block text-[11px] text-slate-500 mb-1.5">
                {isZh ? '采样次数 (Shots)' : 'Shots'}
              </label>
              <select
                value={shots}
                onChange={(e) => {
                  const s = Number(e.target.value);
                  setShots(s);
                  void executeSimulation(circuit, s, noiseDepolarizing);
                }}
                className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-xs text-slate-900"
              >
                <option value={256}>256 shots</option>
                <option value={1024}>1024 shots</option>
                <option value={4096}>4096 shots</option>
              </select>
            </div>

            <div className="flex-1 min-w-[145px]">
              <label className="block text-[11px] text-slate-500 mb-1.5 font-mono tabular-nums">
                {isZh ? `退极化噪声 ε = ${noiseDepolarizing.toFixed(2)}` : `Noise ε = ${noiseDepolarizing.toFixed(2)}`}
              </label>
              <input
                type="range"
                min="0"
                max="0.15"
                step="0.01"
                value={noiseDepolarizing}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setNoiseDepolarizing(val);
                }}
                onMouseUp={() => void executeSimulation(circuit, shots, noiseDepolarizing)}
                onTouchEnd={() => void executeSimulation(circuit, shots, noiseDepolarizing)}
                className="w-full accent-[#0891B2] cursor-pointer"
              />
            </div>
          </div>

          <div className="xl:col-span-6 grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">{isZh ? '纠缠熵 S(ρ)' : 'Entropy S(ρ)'}</div>
              <div className="text-sm font-bold font-mono tabular-nums text-[#2563EB] mt-0.5">
                {simulation ? `${simulation.entanglement_entropy_bits.toFixed(4)} bit` : '—'}
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">{isZh ? '量子态纯度 Tr(ρ²)' : 'Purity Tr(ρ²)'}</div>
              <div className="text-sm font-bold font-mono tabular-nums text-[#0891B2] mt-0.5">
                {simulation ? simulation.overall_purity.toFixed(4) : '—'}
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">{isZh ? '线路深度 / 双比特门' : 'Depth / 2Q Gates'}</div>
              <div className="text-sm font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                {simulation ? `${simulation.circuit_depth} / ${simulation.two_qubit_gate_count}` : '—'}
              </div>
            </div>

            <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">{isZh ? '希尔伯特空间维度' : 'Hilbert Dim (2ⁿ)'}</div>
              <div className="text-sm font-bold font-mono tabular-nums text-slate-900 mt-0.5">
                {simulation ? `${simulation.statevector_dim} · ${simulation.duration_ms}ms` : '—'}
              </div>
            </div>
          </div>
        </section>

        {/* Main 12-Col Workbench */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left Column: AI Synthesizer + Presets + Gate Composer */}
          <div className="lg:col-span-5 min-w-0 space-y-5">
            {/* Quantum AI Natural-Language Synthesizer */}
            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3.5">
              <div className="flex items-center justify-between gap-2 border-b border-slate-100 pb-3">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#2563EB]" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    {isZh ? 'Quantum AI 线路综合助手' : 'Quantum AI Circuit Synthesizer'}
                  </h2>
                </div>
                <span className="text-[11px] font-mono text-slate-500">Qubit Agent</span>
              </div>

              <div className="space-y-2">
                <textarea
                  rows={2}
                  value={goalPrompt}
                  onChange={(e) => setGoalPrompt(e.target.value)}
                  placeholder={
                    isZh
                      ? '输入量子目标，例如：构造 Grover 搜索目标态 |10⟩ 的量子线路…'
                      : 'Describe a quantum goal, e.g. Build a Grover search circuit for |10>…'
                  }
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 focus:bg-white px-3 py-2 text-xs text-slate-900 placeholder:text-slate-400 focus:outline-none focus:border-[#2563EB]"
                />
                <div className="flex flex-wrap gap-1.5">
                  {quickGoalPrompts.map((p) => (
                    <button
                      key={p}
                      type="button"
                      onClick={() => void handleSynthesize(p)}
                      className="text-[11px] px-2 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-300 text-slate-700 transition cursor-pointer"
                    >
                      {p}
                    </button>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => void handleSynthesize()}
                  disabled={synthesizing || !goalPrompt.trim()}
                  className="w-full py-2 px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center justify-center gap-2 transition cursor-pointer disabled:opacity-50"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>
                    {synthesizing
                      ? isZh
                        ? '正在综合与仿真…'
                        : 'Synthesizing & Simulating…'
                      : isZh
                        ? 'AI 综合量子线路并仿真'
                        : 'Synthesize & Simulate Circuit'}
                  </span>
                </button>
              </div>

              {activeSynthesisNote && (
                <div className="rounded-lg border border-blue-200 bg-blue-50/70 p-3 text-xs space-y-1">
                  <div className="font-mono text-[11px] text-[#1D4ED8]">
                    {activeSynthesisNote.mode} · {activeSynthesisNote.model}
                  </div>
                  <p className="text-slate-700 leading-relaxed">{activeSynthesisNote.analysis}</p>
                </div>
              )}
            </section>

            {/* Preset Benchmark Circuits */}
            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <h2 className="text-sm font-semibold text-slate-900">
                  {isZh ? '基准量子算法与纠缠预设' : 'Reference Quantum Circuits'}
                </h2>
                <span className="text-[11px] font-mono text-slate-500">{presets.length} presets</span>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                {presets.map((preset) => {
                  const active = circuit.preset_id === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => void handleSelectPreset(preset)}
                      className={`text-left p-2.5 rounded-lg border transition cursor-pointer ${
                        active
                          ? 'border-[#2563EB] bg-blue-50/60'
                          : 'border-slate-200 bg-slate-50/70 hover:bg-slate-100'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-1">
                        <span className="text-xs font-semibold text-slate-900 truncate">
                          {isZh ? preset.name_zh : preset.name}
                        </span>
                        <span className="text-[10px] font-mono text-slate-500 shrink-0">{preset.num_qubits}q</span>
                      </div>
                      <div className="text-[11px] text-slate-500 line-clamp-2 mt-0.5">
                        {isZh ? preset.description_zh : preset.description}
                      </div>
                    </button>
                  );
                })}
              </div>
            </section>

            {/* Interactive Gate Composer */}
            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3.5">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <h2 className="text-sm font-semibold text-slate-900">
                  {isZh ? '量子门交互编排器' : 'Interactive Gate Composer'}
                </h2>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => void handleUndoGate()}
                    disabled={circuit.gates.length === 0 || simulating}
                    className="px-2 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-[11px] text-slate-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                  >
                    <Undo2 className="w-3 h-3" />
                    <span>{isZh ? '撤销' : 'Undo'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleClearGates()}
                    disabled={circuit.gates.length === 0 || simulating}
                    className="px-2 py-1 rounded border border-rose-200 bg-white hover:bg-rose-50 text-[11px] text-rose-700 inline-flex items-center gap-1 cursor-pointer disabled:opacity-40"
                  >
                    <Trash2 className="w-3 h-3" />
                    <span>{isZh ? '清空' : 'Clear'}</span>
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 text-xs">
                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">
                    {isZh ? '量子门类型' : 'Gate'}
                  </label>
                  <select
                    value={newGateType}
                    onChange={(e) => setNewGateType(e.target.value as QuantumGateType)}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-slate-900"
                  >
                    <optgroup label={isZh ? '单量子比特门' : 'Single-Qubit'}>
                      {SINGLE_GATES.map((g) => (
                        <option key={g} value={g}>{g}</option>
                      ))}
                    </optgroup>
                    <optgroup label={isZh ? '双量子比特纠缠门' : 'Two-Qubit'}>
                      {TWO_QUBIT_GATES.map((g) => (
                        <option key={g} value={g}>{g}</option>
                      ))}
                    </optgroup>
                  </select>
                </div>

                {TWO_QUBIT_GATES.includes(newGateType) && (
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1">
                      {newGateType === 'SWAP' ? 'Qubit A' : isZh ? '控制比特' : 'Control'}
                    </label>
                    <select
                      value={newControlQubit}
                      onChange={(e) => setNewControlQubit(Number(e.target.value))}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-slate-900"
                    >
                      {Array.from({ length: circuit.num_qubits }).map((_, i) => (
                        <option key={i} value={i}>q[{i}]</option>
                      ))}
                    </select>
                  </div>
                )}

                <div>
                  <label className="block text-[11px] text-slate-500 mb-1">
                    {newGateType === 'SWAP' ? 'Qubit B' : isZh ? '目标比特' : 'Target'}
                  </label>
                  <select
                    value={newTargetQubit}
                    onChange={(e) => setNewTargetQubit(Number(e.target.value))}
                    className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-slate-900"
                  >
                    {Array.from({ length: circuit.num_qubits }).map((_, i) => (
                      <option key={i} value={i}>q[{i}]</option>
                    ))}
                  </select>
                </div>

                {ROTATION_GATES.has(newGateType) && (
                  <div>
                    <label className="block text-[11px] text-slate-500 mb-1 font-mono">
                      θ (× π rad)
                    </label>
                    <input
                      type="number"
                      step="0.25"
                      value={newThetaPiFrac}
                      onChange={(e) => setNewThetaPiFrac(e.target.value)}
                      className="w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 font-mono text-slate-900"
                    />
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => void handleAddGate()}
                  disabled={simulating}
                  className="flex-1 py-2 px-3 rounded-lg border border-slate-300 bg-slate-50 hover:bg-slate-100 text-slate-900 text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{isZh ? '追加量子门并重算' : 'Append Gate & Simulate'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void executeSimulation(circuit, shots, noiseDepolarizing)}
                  disabled={simulating}
                  className="py-2 px-3.5 rounded-lg bg-[#0F172A] hover:bg-slate-800 text-white text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer"
                >
                  <Play className="w-3.5 h-3.5 fill-current" />
                  <span>{simulating ? (isZh ? '计算中…' : 'Running…') : isZh ? '运行仿真' : 'Simulate'}</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleSaveExperiment()}
                  disabled={savingExperiment || circuit.gates.length === 0}
                  className="py-2 px-3 rounded-lg border border-blue-200 bg-blue-50 hover:bg-blue-100 text-[#1D4ED8] text-xs font-semibold inline-flex items-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  <Save className="w-3.5 h-3.5" />
                  <span>{savingExperiment ? (isZh ? '保存中…' : 'Saving…') : isZh ? '保存实验' : 'Save Experiment'}</span>
                </button>
              </div>
              {savedBanner && (
                <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[11px] text-[#00875A]">
                  {savedBanner}
                </div>
              )}

              {/* Gate Sequence Strip with per-gate removal */}
              <div className="pt-2 border-t border-slate-100 space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-slate-500">
                  <span>{isZh ? '当前门序列（可点击 × 移除单个量子门）' : 'Gate Sequence (click × to remove gate)'}</span>
                  <span className="font-mono tabular-nums">{circuit.gates.length} gates</span>
                </div>
                {circuit.gates.length === 0 ? (
                  <div className="text-[11px] text-slate-400 font-mono py-1">
                    {isZh ? '空线路 |0…0⟩ — 请从上方追加量子门' : 'Empty circuit |0…0⟩ — append gates above'}
                  </div>
                ) : (
                  <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                    {circuit.gates.map((op, idx) => {
                      const label =
                        op.gate === 'CNOT' || op.gate === 'CZ'
                          ? `${op.gate} q[${op.controls?.[0] ?? 0}]→q[${op.targets[0] ?? 1}]`
                          : op.gate === 'SWAP'
                            ? `SWAP q[${op.targets[0] ?? 0}]↔q[${op.targets[1] ?? 1}]`
                            : ROTATION_GATES.has(op.gate) && op.theta !== undefined
                              ? `${op.gate}(${(op.theta / Math.PI).toFixed(2)}π) q[${op.targets[0] ?? 0}]`
                              : `${op.gate} q[${op.targets[0] ?? 0}]`;
                      return (
                        <span
                          key={`${op.id}_${idx}`}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded border border-slate-200 bg-slate-50 text-[11px] font-mono text-slate-800"
                        >
                          <span className="text-slate-400">#{idx + 1}</span>
                          <span>{label}</span>
                          <button
                            type="button"
                            onClick={() => void handleRemoveGateAt(idx)}
                            disabled={simulating}
                            title={isZh ? '删除该量子门' : 'Remove gate'}
                            aria-label={`Remove gate ${idx + 1} ${op.gate}`}
                            className="text-slate-400 hover:text-rose-600 cursor-pointer ml-0.5"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </span>
                      );
                    })}
                  </div>
                )}
              </div>
            </section>
          </div>

          {/* Right Column: Circuit SVG, Measurement Distribution, VQE Curve, Deep Inspection */}
          <div className="lg:col-span-7 min-w-0 space-y-5">
            {/* Quantum Circuit Schematic SVG */}
            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                <div>
                  <h2 className="text-sm font-semibold text-slate-900">{circuit.name}</h2>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {isZh ? circuit.description_zh : circuit.description}
                  </p>
                </div>
                <div className="text-[11px] font-mono text-slate-500 tabular-nums">
                  {circuit.num_qubits} qubits · {circuit.gates.length} gates ·{' '}
                  {simulation?.execution_backend || 'STATEVECTOR_EXACT'}
                </div>
              </div>

              <div className="overflow-x-auto rounded-lg border border-slate-200 bg-[#F8FAFC] p-3">
                <svg
                  width={svgWidth}
                  height={svgHeight}
                  viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                  role="img"
                  aria-label="Quantum Circuit Schematic"
                  className="block"
                >
                  {/* Horizontal Qubit Rails */}
                  {Array.from({ length: circuit.num_qubits }).map((_, q) => {
                    const y = 20 + q * rowHeight;
                    return (
                      <g key={`rail_${q}`}>
                        <text
                          x={10}
                          y={y + 4}
                          fontSize={12}
                          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                          fill="#334155"
                          fontWeight="600"
                        >
                          {`|q${q}⟩`}
                        </text>
                        <line
                          x1={padLeft}
                          y1={y}
                          x2={svgWidth - 16}
                          y2={y}
                          stroke="#94A3B8"
                          strokeWidth={1.5}
                        />
                      </g>
                    );
                  })}

                  {/* Gate Columns */}
                  {circuit.gates.map((op, idx) => {
                    const cx = padLeft + 26 + idx * colWidth;
                    if (op.gate === 'CNOT' || op.gate === 'CZ') {
                      const ctrl = op.controls?.[0] ?? 0;
                      const tgt = op.targets[0] ?? 1;
                      const cyCtrl = 20 + ctrl * rowHeight;
                      const cyTgt = 20 + tgt * rowHeight;
                      return (
                        <g key={`${op.id}_${idx}`}>
                          <line x1={cx} y1={cyCtrl} x2={cx} y2={cyTgt} stroke="#2563EB" strokeWidth={2} />
                          <circle cx={cx} cy={cyCtrl} r={5} fill="#2563EB" />
                          {op.gate === 'CNOT' ? (
                            <g>
                              <circle cx={cx} cy={cyTgt} r={11} fill="#FFFFFF" stroke="#2563EB" strokeWidth={2} />
                              <line x1={cx - 6} y1={cyTgt} x2={cx + 6} y2={cyTgt} stroke="#2563EB" strokeWidth={1.8} />
                              <line x1={cx} y1={cyTgt - 6} x2={cx} y2={cyTgt + 6} stroke="#2563EB" strokeWidth={1.8} />
                            </g>
                          ) : (
                            <circle cx={cx} cy={cyTgt} r={5.5} fill="#0891B2" />
                          )}
                        </g>
                      );
                    }

                    if (op.gate === 'SWAP') {
                      const qA = op.targets[0] ?? 0;
                      const qB = op.targets[1] ?? 1;
                      const yA = 20 + qA * rowHeight;
                      const yB = 20 + qB * rowHeight;
                      return (
                        <g key={`${op.id}_${idx}`}>
                          <line x1={cx} y1={yA} x2={cx} y2={yB} stroke="#0891B2" strokeWidth={2} />
                          {[yA, yB].map((yy, k) => (
                            <g key={k}>
                              <line x1={cx - 6} y1={yy - 6} x2={cx + 6} y2={yy + 6} stroke="#0891B2" strokeWidth={2} />
                              <line x1={cx - 6} y1={yy + 6} x2={cx + 6} y2={yy - 6} stroke="#0891B2" strokeWidth={2} />
                            </g>
                          ))}
                        </g>
                      );
                    }

                    const tgt = op.targets[0] ?? 0;
                    const cy = 20 + tgt * rowHeight;
                    const isRot = ROTATION_GATES.has(op.gate);
                    const boxFill = isRot ? '#ECFEFF' : op.gate === 'H' ? '#EFF6FF' : '#FFFFFF';
                    const boxStroke = isRot ? '#0891B2' : op.gate === 'H' ? '#2563EB' : '#475569';
                    return (
                      <g key={`${op.id}_${idx}`}>
                        <rect
                          x={cx - 17}
                          y={cy - 15}
                          width={34}
                          height={30}
                          rx={6}
                          fill={boxFill}
                          stroke={boxStroke}
                          strokeWidth={1.6}
                        />
                        <text
                          x={cx}
                          y={isRot ? cy - 1 : cy + 4}
                          textAnchor="middle"
                          fontSize={11}
                          fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                          fontWeight="700"
                          fill="#0F172A"
                        >
                          {op.gate}
                        </text>
                        {isRot && op.theta !== undefined && (
                          <text
                            x={cx}
                            y={cy + 10}
                            textAnchor="middle"
                            fontSize={8.5}
                            fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace"
                            fill="#0E7490"
                          >
                            {`${(op.theta / Math.PI).toFixed(2)}π`}
                          </text>
                        )}
                      </g>
                    );
                  })}
                </svg>
              </div>
            </section>

            {/* Measurement Probability & Shot Histogram */}
            <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
                <div className="flex items-center gap-2">
                  <Activity className="w-4 h-4 text-[#0891B2]" />
                  <h2 className="text-sm font-semibold text-slate-900">
                    {isZh ? '测量概率分布与采样直方图' : 'Measurement Probability & Shot Distribution'}
                  </h2>
                </div>
                <div className="text-[11px] font-mono text-slate-500 flex items-center gap-3">
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#2563EB] inline-block" />
                    {isZh ? '理论精确概率' : 'Exact Theory'}
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <span className="w-2.5 h-2.5 rounded-xs bg-[#06B6D4] inline-block" />
                    {isZh ? 'Shots 采样频率' : 'Sampled Shots'}
                  </span>
                </div>
              </div>

              {loading || !simulation ? (
                <div className="py-8 text-center text-xs text-slate-500 font-mono">
                  {isZh ? '正在初始化复振幅态矢量…' : 'Initializing complex statevector…'}
                </div>
              ) : (
                <div className="space-y-2.5">
                  {simulation.measurement_histogram
                    .slice()
                    .sort((a, b) => b.theoretical_prob - a.theoretical_prob)
                    .slice(0, 12)
                    .map((row) => (
                      <div key={row.bitstring} className="space-y-1">
                        <div className="flex items-center justify-between text-xs font-mono tabular-nums">
                          <span className="font-semibold text-slate-900">
                            {row.bitstring.startsWith('|') ? row.bitstring : `|${row.bitstring}⟩`}
                          </span>
                          <span className="text-slate-600">
                            {(row.theoretical_prob * 100).toFixed(2)}% theory · {(row.sampled_prob * 100).toFixed(2)}% (
                            {row.counts}/{simulation.shots})
                          </span>
                        </div>
                        <div className="space-y-1">
                          <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className="h-full bg-[#2563EB] rounded-full transition-all"
                              style={{ width: `${Math.max(0.5, row.theoretical_prob * 100)}%` }}
                            />
                          </div>
                          <div className="h-1.5 rounded-full bg-slate-100 overflow-hidden">
                            <div
                              className="h-full bg-[#06B6D4] rounded-full transition-all"
                              style={{ width: `${Math.max(0.5, row.sampled_prob * 100)}%` }}
                            />
                          </div>
                        </div>
                      </div>
                    ))}
                </div>
              )}
            </section>

            {/* VQE H2 Parameter Sweep Curve (shown on VQE sweep or vqe_h2 preset) */}
            {vqeResult && (
              <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      {isZh
                        ? 'H₂ (STO-3G) 变分量子本征求解器 E(θ) 收敛曲线'
                        : 'H₂ (STO-3G) VQE Ground-State Energy Curve E(θ)'}
                    </h2>
                    <div className="text-[11px] font-mono text-slate-500 tabular-nums mt-0.5">
                      {vqeResult.ansatz} · R={vqeResult.bond_length_angstrom.toFixed(3)} Å · θ*={vqeResult.optimal_theta.toFixed(4)} rad · E_min=
                      <span className="text-[#00875A] font-semibold"> {vqeResult.ground_energy_hartree.toFixed(5)} Ha</span>{' '}
                      (FCI={vqeResult.exact_fci_hartree.toFixed(5)} Ha · Δ={vqeResult.chemical_accuracy_delta_ha.toFixed(5)} Ha)
                    </div>
                  </div>
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <label className="font-mono text-slate-600 tabular-nums">
                      R = {bondLengthAngstrom.toFixed(2)} Å
                    </label>
                    <input
                      type="range"
                      min="0.40"
                      max="2.50"
                      step="0.05"
                      value={bondLengthAngstrom}
                      onChange={(e) => setBondLengthAngstrom(Number(e.target.value))}
                      onMouseUp={() => void handleRunVqeSweep()}
                      onTouchEnd={() => void handleRunVqeSweep()}
                      aria-label="H2 Bond Length Angstrom"
                      className="w-28 accent-[#2563EB] cursor-pointer"
                    />
                    {[0.5, 0.735, 1.5].map((rPreset) => (
                      <button
                        key={rPreset}
                        type="button"
                        onClick={() => {
                          setBondLengthAngstrom(rPreset);
                          void handleRunVqeSweep(rPreset);
                        }}
                        className={`px-2 py-0.5 rounded font-mono border cursor-pointer transition ${
                          Math.abs(bondLengthAngstrom - rPreset) < 0.02
                            ? 'border-[#2563EB] bg-blue-50 text-[#2563EB] font-semibold'
                            : 'border-slate-200 bg-slate-50 text-slate-600 hover:bg-slate-100'
                        }`}
                      >
                        {rPreset}Å
                      </button>
                    ))}
                  </div>
                </div>

                {(() => {
                  const pts = vqeResult.sweep;
                  const minE = Math.min(vqeResult.exact_fci_hartree, ...pts.map((p) => p.energy_hartree)) - 0.08;
                  const maxE = Math.max(...pts.map((p) => p.energy_hartree)) + 0.08;
                  const w = 580;
                  const h = 175;
                  const padX = 48;
                  const padY = 20;
                  const mapX = (theta: number) => padX + (theta / (2 * Math.PI)) * (w - padX - 20);
                  const mapY = (e: number) => padY + ((maxE - e) / Math.max(0.01, maxE - minE)) * (h - padY - 26);
                  const pathD = pts
                    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${mapX(p.theta).toFixed(1)} ${mapY(p.energy_hartree).toFixed(1)}`)
                    .join(' ');
                  const fciY = mapY(vqeResult.exact_fci_hartree);
                  const optX = mapX(vqeResult.optimal_theta);
                  const optY = mapY(vqeResult.ground_energy_hartree);

                  return (
                    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-[#F8FAFC] p-3">
                      <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} className="block w-full max-w-full">
                        <line x1={padX} y1={fciY} x2={w - 20} y2={fciY} stroke="#059669" strokeDasharray="4 4" strokeWidth={1.5} />
                        <text x={w - 24} y={fciY - 5} textAnchor="end" fontSize={10} fill="#059669" fontFamily="ui-monospace, monospace">
                          Exact FCI ({vqeResult.exact_fci_hartree.toFixed(4)} Ha)
                        </text>
                        <path d={pathD} fill="none" stroke="#2563EB" strokeWidth={2.2} />
                        <circle cx={optX} cy={optY} r={4.5} fill="#0891B2" stroke="#FFFFFF" strokeWidth={1.5} />
                        <text x={padX} y={14} fontSize={10} fill="#64748B" fontFamily="ui-monospace, monospace">
                          {`${maxE.toFixed(2)} Ha`}
                        </text>
                        <text x={padX} y={h - 6} fontSize={10} fill="#64748B" fontFamily="ui-monospace, monospace">
                          θ = 0 → 2π rad
                        </text>
                      </svg>
                    </div>
                  );
                })()}
              </section>
            )}

            {/* Depolarizing Noise Decoherence Fidelity & Purity Curve */}
            {noiseSweep && (
              <section className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
                  <div>
                    <h2 className="text-sm font-semibold text-slate-900">
                      {isZh
                        ? 'NISQ 退极化噪声信道保真度与纯度衰减曲线'
                        : 'NISQ Depolarizing Decoherence Fidelity & Purity Curve'}
                    </h2>
                    <div className="text-[11px] font-mono text-slate-500 tabular-nums mt-0.5">
                      {noiseSweep.circuit_name} · {noiseSweep.num_qubits}q · {noiseSweep.gate_count} gates · ε ∈ [0.00, 0.25]
                    </div>
                  </div>
                  <div className="flex items-center gap-3 text-[11px] font-mono text-slate-600">
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-xs bg-[#2563EB] inline-block" />
                      Fidelity F(ε)
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <span className="w-2.5 h-2.5 rounded-xs bg-[#0891B2] inline-block" />
                      Purity Tr(ρ²)
                    </span>
                    <button
                      type="button"
                      onClick={() => setNoiseSweep(null)}
                      aria-label="Close Noise Sweep"
                      className="p-1 rounded text-slate-400 hover:text-slate-700 cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {(() => {
                  const pts = noiseSweep.points;
                  const w = 580;
                  const h = 165;
                  const padX = 48;
                  const padY = 18;
                  const mapX = (eps: number) => padX + (eps / 0.25) * (w - padX - 24);
                  const mapY = (val: number) => padY + (1 - Math.max(0, Math.min(1, val))) * (h - padY - 26);
                  const fidPath = pts
                    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${mapX(p.noise_depolarizing).toFixed(1)} ${mapY(p.state_fidelity).toFixed(1)}`)
                    .join(' ');
                  const purPath = pts
                    .map((p, i) => `${i === 0 ? 'M' : 'L'} ${mapX(p.noise_depolarizing).toFixed(1)} ${mapY(p.overall_purity).toFixed(1)}`)
                    .join(' ');
                  const floorPurity = 1 / (1 << noiseSweep.num_qubits);
                  const floorY = mapY(floorPurity);

                  return (
                    <div className="space-y-2.5">
                      <div className="overflow-x-auto rounded-lg border border-slate-200 bg-[#F8FAFC] p-3">
                        <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} role="img" aria-label="Depolarizing Decoherence Curve" className="block w-full max-w-full">
                          <line x1={padX} y1={floorY} x2={w - 24} y2={floorY} stroke="#94A3B8" strokeDasharray="4 4" strokeWidth={1.2} />
                          <text x={w - 26} y={floorY - 4} textAnchor="end" fontSize={9.5} fill="#64748B" fontFamily="ui-monospace, monospace">
                            {`Maximally Mixed Floor (1/2ⁿ = ${floorPurity.toFixed(3)})`}
                          </text>
                          <path d={fidPath} fill="none" stroke="#2563EB" strokeWidth={2.2} />
                          <path d={purPath} fill="none" stroke="#0891B2" strokeWidth={2} strokeDasharray="5 3" />
                          {pts.map((pt) => (
                            <g key={pt.noise_depolarizing}>
                              <circle cx={mapX(pt.noise_depolarizing)} cy={mapY(pt.state_fidelity)} r={3.5} fill="#2563EB" />
                              <circle cx={mapX(pt.noise_depolarizing)} cy={mapY(pt.overall_purity)} r={3} fill="#0891B2" />
                            </g>
                          ))}
                          <text x={padX} y={13} fontSize={10} fill="#64748B" fontFamily="ui-monospace, monospace">1.00</text>
                          <text x={padX} y={h - 6} fontSize={10} fill="#64748B" fontFamily="ui-monospace, monospace">
                            ε = 0.00 → 0.25 depolarizing noise
                          </text>
                        </svg>
                      </div>
                      <div className="grid grid-cols-4 sm:grid-cols-8 gap-1.5 text-[11px] font-mono tabular-nums">
                        {pts.map((pt) => (
                          <div key={pt.noise_depolarizing} className="p-1.5 rounded border border-slate-200 bg-slate-50 text-center">
                            <div className="text-slate-500">ε={pt.noise_depolarizing.toFixed(2)}</div>
                            <div className="text-[#2563EB] font-semibold">F={pt.state_fidelity.toFixed(3)}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  );
                })()}
              </section>
            )}

            {/* Deep Scientific Readout Tabs */}
            <section className="rounded-xl border border-slate-200 bg-white overflow-hidden">
              <div className="border-b border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 bg-slate-50">
                <div className="flex items-center gap-1">
                  {[
                    { id: 'amplitudes', label: isZh ? '复数态矢量振幅' : 'Complex Amplitudes' },
                    { id: 'bloch', label: isZh ? '单量子比特 Bloch 向量' : 'Bloch Readouts' },
                    { id: 'code', label: isZh ? 'OpenQASM / Qiskit 导出' : 'OpenQASM / Qiskit' },
                    { id: 'history', label: isZh ? `AI 实验记录 (${experiments.length})` : `AI History (${experiments.length})` },
                  ].map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setInspectTab(tab.id as any)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
                        inspectTab === tab.id
                          ? 'bg-white border border-slate-200 text-[#2563EB] shadow-2xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-4">
                {inspectTab === 'amplitudes' && simulation && (
                  <div className="overflow-x-auto max-h-72 overflow-y-auto border border-slate-200 rounded-lg">
                    <table className="w-full text-left text-xs font-mono tabular-nums">
                      <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500 sticky top-0">
                        <tr>
                          <th className="py-2 px-3">Basis</th>
                          <th className="py-2 px-3 text-right">Re(α)</th>
                          <th className="py-2 px-3 text-right">Im(α)</th>
                          <th className="py-2 px-3 text-right">Phase (rad)</th>
                          <th className="py-2 px-3 text-right">P = |α|²</th>
                          <th className="py-2 px-3 text-right">Counts</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {simulation.amplitudes.slice(0, 32).map((amp) => (
                          <tr key={amp.bitstring} className="hover:bg-slate-50 text-slate-700">
                            <td className="py-1.5 px-3 font-semibold text-slate-900">{`|${amp.bitstring}⟩`}</td>
                            <td className="py-1.5 px-3 text-right">{amp.re.toFixed(4)}</td>
                            <td className="py-1.5 px-3 text-right">{amp.im.toFixed(4)}</td>
                            <td className="py-1.5 px-3 text-right">{amp.phase_rad.toFixed(3)}</td>
                            <td className="py-1.5 px-3 text-right font-semibold text-[#2563EB]">
                              {(amp.probability * 100).toFixed(2)}%
                            </td>
                            <td className="py-1.5 px-3 text-right">{amp.sampled_count}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}

                {inspectTab === 'bloch' && simulation && (
                  <div className="space-y-4">
                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                      {simulation.bloch_vectors.map((b) => {
                        const cx = 62;
                        const cy = 62;
                        const r = 42;
                        // Orthonormal 3D isometric projection onto 2D plane: keeps |v| <= 1 strictly inside circle r
                        const projU = 0.866 * b.expectation_y - 0.5 * b.expectation_x;
                        const projV = 0.94 * b.expectation_z - 0.34 * (0.866 * b.expectation_x + 0.5 * b.expectation_y);
                        const tipX = cx + r * projU;
                        const tipY = cy - r * projV;
                        const rNorm = Math.sqrt(
                          b.expectation_x * b.expectation_x +
                            b.expectation_y * b.expectation_y +
                            b.expectation_z * b.expectation_z,
                        );
                        return (
                          <div
                            key={`sphere_${b.qubit}`}
                            className="rounded-lg border border-slate-200 bg-[#F8FAFC] p-2.5 flex flex-col items-center"
                          >
                            <div className="w-full flex items-center justify-between text-[11px] font-mono mb-1">
                              <span className="font-semibold text-slate-900">{`q[${b.qubit}]`}</span>
                              <span className="text-[#0891B2]">|r|={rNorm.toFixed(2)}</span>
                            </div>
                            <svg
                              width={124}
                              height={124}
                              viewBox="0 0 124 124"
                              role="img"
                              aria-label={`Bloch sphere for q[${b.qubit}]`}
                            >
                              <circle cx={cx} cy={cy} r={r} fill="#FFFFFF" stroke="#CBD5E1" strokeWidth={1.4} />
                              <ellipse cx={cx} cy={cy} rx={r} ry={r * 0.34} fill="none" stroke="#94A3B8" strokeDasharray="3 3" strokeWidth={1} />
                              <ellipse cx={cx} cy={cy} rx={r * 0.34} ry={r} fill="none" stroke="#E2E8F0" strokeWidth={1} />
                              <line x1={cx} y1={cy - r} x2={cx} y2={cy + r} stroke="#CBD5E1" strokeWidth={1} />
                              <line x1={cx - r * 0.5} y1={cy + r * 0.294} x2={cx + r * 0.5} y2={cy - r * 0.294} stroke="#CBD5E1" strokeWidth={1} />
                              <line x1={cx - r * 0.866} y1={cy - r * 0.17} x2={cx + r * 0.866} y2={cy + r * 0.17} stroke="#CBD5E1" strokeWidth={1} />
                              <text x={cx} y={cy - r - 4} textAnchor="middle" fontSize={9} fontFamily="ui-monospace, monospace" fill="#475569">|0⟩</text>
                              <text x={cx} y={cy + r + 11} textAnchor="middle" fontSize={9} fontFamily="ui-monospace, monospace" fill="#475569">|1⟩</text>
                              <text x={cx - r * 0.5 - 8} y={cy + r * 0.294 + 6} fontSize={8.5} fontFamily="ui-monospace, monospace" fill="#64748B">+X</text>
                              <text x={cx + r * 0.866 + 4} y={cy + r * 0.17 + 3} fontSize={8.5} fontFamily="ui-monospace, monospace" fill="#64748B">+Y</text>
                              <line x1={cx} y1={cy} x2={tipX} y2={tipY} stroke="#2563EB" strokeWidth={2.2} strokeLinecap="round" />
                              <circle cx={tipX} cy={tipY} r={4} fill="#0891B2" stroke="#FFFFFF" strokeWidth={1.3} />
                            </svg>
                            <div className="text-[10px] font-mono text-slate-500 tabular-nums">
                              Tr(ρ²)=<span className="text-slate-800 font-semibold">{b.purity.toFixed(3)}</span> · P(|1⟩)={(b.prob_one * 100).toFixed(0)}%
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    <div className="overflow-x-auto border border-slate-200 rounded-lg">
                      <table className="w-full text-left text-xs font-mono tabular-nums">
                        <thead className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-500">
                          <tr>
                            <th className="py-2 px-3">Qubit</th>
                            <th className="py-2 px-3 text-right">⟨X⟩</th>
                            <th className="py-2 px-3 text-right">⟨Y⟩</th>
                            <th className="py-2 px-3 text-right">⟨Z⟩</th>
                            <th className="py-2 px-3 text-right">P(|1⟩)</th>
                            <th className="py-2 px-3 text-right">Reduced Purity</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {simulation.bloch_vectors.map((b) => (
                            <tr key={b.qubit} className="hover:bg-slate-50 text-slate-700">
                              <td className="py-1.5 px-3 font-semibold text-slate-900">{`q[${b.qubit}]`}</td>
                              <td className="py-1.5 px-3 text-right">{b.expectation_x.toFixed(4)}</td>
                              <td className="py-1.5 px-3 text-right">{b.expectation_y.toFixed(4)}</td>
                              <td className="py-1.5 px-3 text-right">{b.expectation_z.toFixed(4)}</td>
                              <td className="py-1.5 px-3 text-right text-[#2563EB] font-semibold">
                                {(b.prob_one * 100).toFixed(2)}%
                              </td>
                              <td className="py-1.5 px-3 text-right text-[#0891B2]">{b.purity.toFixed(4)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}

                {inspectTab === 'code' && simulation && (
                  <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <Code2 className="w-4 h-4 text-[#2563EB]" />
                        <button
                          type="button"
                          onClick={() => setCodeFormat('qasm')}
                          className={`px-2.5 py-1 rounded text-xs font-mono cursor-pointer ${
                            codeFormat === 'qasm'
                              ? 'bg-[#0F172A] text-white'
                              : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          OpenQASM 2.0
                        </button>
                        <button
                          type="button"
                          onClick={() => setCodeFormat('qiskit')}
                          className={`px-2.5 py-1 rounded text-xs font-mono cursor-pointer ${
                            codeFormat === 'qiskit'
                              ? 'bg-[#0F172A] text-white'
                              : 'bg-slate-100 text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          Qiskit Python
                        </button>
                      </div>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setShowQasmImport((v) => !v)}
                          className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Upload className="w-3.5 h-3.5" />
                          <span>{isZh ? '导入 QASM' : 'Import QASM'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleDownloadCode}
                          className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5" />
                          <span>{codeFormat === 'qasm' ? '.qasm' : '.py'}</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleExportJsonReport}
                          className="px-2.5 py-1 rounded border border-slate-200 bg-white hover:bg-slate-50 text-xs text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                        >
                          <Download className="w-3.5 h-3.5 text-[#0891B2]" />
                          <span>.json</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => void handleCopyCode()}
                          className="px-2.5 py-1 rounded border border-slate-200 bg-slate-50 hover:bg-slate-100 text-xs text-slate-700 inline-flex items-center gap-1 cursor-pointer"
                        >
                          {copiedCode ? <Check className="w-3.5 h-3.5 text-[#00875A]" /> : <Copy className="w-3.5 h-3.5" />}
                          <span>{copiedCode ? (isZh ? '已复制' : 'Copied') : isZh ? '复制代码' : 'Copy'}</span>
                        </button>
                      </div>
                    </div>

                    {showQasmImport && (
                      <div className="rounded-lg border border-blue-200 bg-blue-50/50 p-3 space-y-2">
                        <textarea
                          rows={4}
                          value={qasmImportText}
                          onChange={(e) => setQasmImportText(e.target.value)}
                          className="w-full rounded border border-slate-200 bg-white px-2.5 py-2 text-xs font-mono text-slate-900"
                        />
                        <div className="flex items-center justify-end gap-2">
                          <button
                            type="button"
                            onClick={() => setShowQasmImport(false)}
                            className="px-2.5 py-1 rounded border border-slate-200 bg-white text-xs text-slate-600 cursor-pointer"
                          >
                            {isZh ? '取消' : 'Cancel'}
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleImportQasm()}
                            disabled={importingQasm}
                            className="px-3 py-1 rounded bg-[#2563EB] text-white text-xs font-semibold cursor-pointer disabled:opacity-50"
                          >
                            {importingQasm ? (isZh ? '解析中…' : 'Parsing…') : isZh ? '解析并仿真 QASM' : 'Parse & Simulate'}
                          </button>
                        </div>
                      </div>
                    )}

                    <pre className="p-3.5 rounded-lg bg-[#0F172A] text-slate-100 text-[11px] font-mono overflow-x-auto leading-relaxed">
                      {codeFormat === 'qasm' ? simulation.openqasm_2 : simulation.qiskit_python}
                    </pre>
                  </div>
                )}

                {inspectTab === 'history' && (
                  <div className="space-y-2 max-h-72 overflow-y-auto">
                    {experiments.length === 0 ? (
                      <div className="py-6 text-center text-xs text-slate-500 flex flex-col items-center gap-1.5">
                        <History className="w-4 h-4 text-slate-400" />
                        <span>
                          {isZh
                            ? '暂无 AI 综合记录 — 在左侧输入量子目标并点击综合即可写入持久化 WAL。'
                            : 'No AI synthesis records yet — run a synthesis goal on the left to persist to WAL.'}
                        </span>
                      </div>
                    ) : (
                      experiments.map((exp) => (
                        <div
                          key={exp.id}
                          className="w-full p-2.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50/40 transition flex items-start justify-between gap-2"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setCircuit(exp.circuit);
                              setSimulation(exp.simulation);
                              setActiveSynthesisNote({
                                mode: exp.synthesis_mode,
                                model: exp.model_used,
                                analysis: exp.analysis,
                              });
                            }}
                            className="flex-1 min-w-0 text-left space-y-1 cursor-pointer"
                          >
                            <div className="flex items-center justify-between gap-2 text-xs">
                              <span className="font-semibold text-slate-900 truncate">{exp.circuit.name}</span>
                              <span className="font-mono text-[11px] text-slate-500 tabular-nums shrink-0">
                                {exp.circuit.num_qubits}q · S={exp.simulation.entanglement_entropy_bits.toFixed(3)} ·{' '}
                                {exp.synthesis_mode}
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-600 truncate">{exp.goal_prompt}</div>
                          </button>
                          <button
                            type="button"
                            onClick={(e) => void handleDeleteExperiment(exp.id, e)}
                            title={isZh ? '删除记录' : 'Delete record'}
                            aria-label={`Delete experiment ${exp.id}`}
                            className="p-1.5 rounded text-slate-400 hover:text-rose-600 hover:bg-rose-50 cursor-pointer transition shrink-0"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))
                    )}
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
    </div>
  );
};
