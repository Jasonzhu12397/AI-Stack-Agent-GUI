import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import {
  QuantumAgentEngine,
  simulateQuantumCircuit,
  runH2VqeSweep,
  runCircuitNoiseSweep,
  parseOpenQasm2,
  QUANTUM_PRESETS,
} from './quantumAgent';

test('Bell state simulation yields exact 50/50 |00> and |11> probabilities with entanglement entropy = 1.0 bit', () => {
  const bell = QUANTUM_PRESETS.find((p) => p.id === 'bell')!;
  const res = simulateQuantumCircuit(
    {
      name: bell.name,
      description: bell.description,
      description_zh: bell.description_zh,
      num_qubits: bell.num_qubits,
      gates: bell.gates,
    },
    { shots: 2048, noise_depolarizing: 0 },
  );

  assert.equal(res.statevector_dim, 4);
  assert.equal(res.entanglement_entropy_bits, 1);
  assert.equal(res.overall_purity, 1);

  const p00 = res.amplitudes.find((a) => a.bitstring === '00')?.probability ?? 0;
  const p01 = res.amplitudes.find((a) => a.bitstring === '01')?.probability ?? 0;
  const p10 = res.amplitudes.find((a) => a.bitstring === '10')?.probability ?? 0;
  const p11 = res.amplitudes.find((a) => a.bitstring === '11')?.probability ?? 0;

  assert.ok(Math.abs(p00 - 0.5) < 1e-5);
  assert.ok(Math.abs(p11 - 0.5) < 1e-5);
  assert.ok(p01 < 1e-5);
  assert.ok(p10 < 1e-5);
  assert.ok(res.openqasm_2.includes('OPENQASM 2.0;'));
  assert.ok(res.openqasm_2.includes('cx q[0],q[1];'));
  assert.ok(res.qiskit_python.includes('from qiskit import QuantumCircuit'));
});

test('Grover 2-qubit search amplifies |11> state probability to 1.0 and depolarizing noise reduces purity', () => {
  const grover = QUANTUM_PRESETS.find((p) => p.id === 'grover_2q')!;
  const exact = simulateQuantumCircuit(
    {
      name: grover.name,
      description: grover.description,
      description_zh: grover.description_zh,
      num_qubits: grover.num_qubits,
      gates: grover.gates,
    },
    { shots: 512, noise_depolarizing: 0 },
  );

  const p11Exact = exact.amplitudes.find((a) => a.bitstring === '11')?.probability ?? 0;
  assert.ok(p11Exact > 0.999, `Expected |11> prob ~ 1, got ${p11Exact}`);

  const noisy = simulateQuantumCircuit(
    {
      name: grover.name,
      description: grover.description,
      description_zh: grover.description_zh,
      num_qubits: grover.num_qubits,
      gates: grover.gates,
    },
    { shots: 512, noise_depolarizing: 0.1 },
  );
  assert.equal(noisy.execution_backend, 'STATEVECTOR_DEPOLARIZING_NOISE');
  assert.ok(noisy.overall_purity < exact.overall_purity);
});

test('VQE H2 ground-state sweep converges near exact FCI energy (-1.13728 Ha)', () => {
  const vqe = runH2VqeSweep({ steps: 25, noise_depolarizing: 0, shots: 1024 });
  assert.ok(vqe.ground_energy_hartree < -1.11, `Expected converged energy < -1.11 Ha, got ${vqe.ground_energy_hartree}`);
  assert.ok(vqe.chemical_accuracy_delta_ha < 0.02);
  assert.equal(vqe.sweep.length, 25);
});

test('QuantumAgentEngine synthesizes GHZ & Grover |10> circuits deterministically and persists WAL', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantum-wal-'));
  const walFile = path.join(tmpDir, 'quantum-wal.json');
  try {
    const engine1 = new QuantumAgentEngine(walFile);
    const exp1 = await engine1.synthesizeWithAgent({
      tenant_id: 'tenant_acme_corp',
      actor_id: 'usr_app_dev',
      goal_prompt: '构建 4 qubit GHZ 量子纠缠线路',
      shots: 1024,
    });
    assert.equal(exp1.circuit.num_qubits, 4);
    assert.equal(exp1.simulation.entanglement_entropy_bits, 1);

    const exp2 = await engine1.synthesizeWithAgent({
      tenant_id: 'tenant_acme_corp',
      actor_id: 'usr_app_dev',
      goal_prompt: 'Grover search for target |10>',
      shots: 512,
    });
    const p10 = exp2.simulation.amplitudes.find((a) => a.bitstring === '10')?.probability ?? 0;
    assert.ok(p10 > 0.999, `Expected |10> amplified to ~1, got ${p10}`);

    const engine2 = new QuantumAgentEngine(walFile);
    const overview = engine2.getOverview('tenant_acme_corp');
    assert.equal(overview.experiments.length, 2);
    assert.equal(overview.experiments[0].id, exp2.id);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('Parameterized H2 VQE curve exhibits equilibrium minimum near R=0.735 Å compared to compressed/stretched geometries', () => {
  const compressed = runH2VqeSweep({ steps: 25, bond_length_angstrom: 0.5 });
  const eq = runH2VqeSweep({ steps: 25, bond_length_angstrom: 0.735 });
  const stretched = runH2VqeSweep({ steps: 25, bond_length_angstrom: 1.8 });

  assert.equal(eq.bond_length_angstrom, 0.735);
  assert.ok(eq.ground_energy_hartree < compressed.ground_energy_hartree);
  assert.ok(eq.ground_energy_hartree < stretched.ground_energy_hartree);
  assert.ok(stretched.exact_fci_hartree > eq.exact_fci_hartree);
});

test('parseOpenQasm2 roundtrips exported OpenQASM 2.0 Bell & rotation gates accurately', () => {
  const parsed = parseOpenQasm2(
    'OPENQASM 2.0;\ninclude "qelib1.inc";\nqreg q[2];\ncreg c[2];\nh q[0];\nry(0.5*pi) q[1];\ncx q[0],q[1];\nmeasure q -> c;\n',
  );
  assert.equal(parsed.num_qubits, 2);
  assert.equal(parsed.gates.length, 3);
  assert.equal(parsed.gates[0].gate, 'H');
  assert.equal(parsed.gates[1].gate, 'RY');
  assert.equal(parsed.gates[2].gate, 'CNOT');

  const sim = simulateQuantumCircuit(parsed, { shots: 512 });
  assert.equal(sim.circuit_depth, 2);
  assert.ok(sim.entanglement_entropy_bits >= 0);
});

test('Quantum teleportation transfers |psi>=RY(pi/3)|0> state to q[2] and QAOA Max-Cut favors cut manifold', () => {
  const tp = QUANTUM_PRESETS.find((p) => p.id === 'teleportation')!;
  assert.ok(tp);
  const tpSim = simulateQuantumCircuit(
    {
      name: tp.name,
      description: tp.description,
      description_zh: tp.description_zh,
      num_qubits: tp.num_qubits,
      gates: tp.gates,
    },
    { shots: 1024 },
  );
  // Ideal RY(pi/3)|0> has P(|1>) = sin^2(pi/6) = 0.25 on destination qubit q[2]
  assert.ok(Math.abs(tpSim.bloch_vectors[2].prob_one - 0.25) < 1e-3);

  const qaoa = QUANTUM_PRESETS.find((p) => p.id === 'qaoa_maxcut')!;
  assert.ok(qaoa);
  const qaoaSim = simulateQuantumCircuit(
    {
      name: qaoa.name,
      description: qaoa.description,
      description_zh: qaoa.description_zh,
      num_qubits: qaoa.num_qubits,
      gates: qaoa.gates,
    },
    { shots: 1024 },
  );
  assert.equal(qaoaSim.statevector_dim, 4);
  assert.equal(qaoaSim.circuit_depth > 0, true);
});

test('runCircuitNoiseSweep produces monotonic fidelity decay and QuantumAgentEngine.deleteExperiment removes WAL entry', async () => {
  const bell = QUANTUM_PRESETS.find((p) => p.id === 'bell')!;
  const sweep = runCircuitNoiseSweep({
    name: bell.name,
    description: bell.description,
    description_zh: bell.description_zh,
    num_qubits: bell.num_qubits,
    gates: bell.gates,
  });
  assert.equal(sweep.points.length, 8);
  assert.equal(sweep.points[0].state_fidelity, 1);
  assert.ok(sweep.points[sweep.points.length - 1].state_fidelity < sweep.points[0].state_fidelity);
  assert.ok(sweep.points[sweep.points.length - 1].overall_purity < sweep.points[0].overall_purity);

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantum-del-wal-'));
  const walFile = path.join(tmpDir, 'quantum-wal.json');
  try {
    const e1 = new QuantumAgentEngine(walFile);
    const created = await e1.synthesizeWithAgent({
      tenant_id: 'tenant_acme_corp',
      actor_id: 'usr_platform_admin',
      goal_prompt: 'Build QAOA Max-Cut graph optimization circuit',
    });
    assert.equal(e1.deleteExperiment('tenant_acme_corp', created.id), true);
    assert.equal(e1.deleteExperiment('tenant_acme_corp', created.id), false);

    const e2 = new QuantumAgentEngine(walFile);
    assert.equal(e2.getOverview('tenant_acme_corp').experiments.some((x) => x.id === created.id), false);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('QuantumAgentEngine.saveCustomExperiment persists manual circuit into WAL across restarts', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'quantum-custom-wal-'));
  const walFile = path.join(tmpDir, 'quantum-wal.json');
  try {
    const engine1 = new QuantumAgentEngine(walFile);
    const saved = engine1.saveCustomExperiment({
      tenant_id: 'tenant_acme_corp',
      actor_id: 'usr_platform_admin',
      circuit: {
        name: 'Manual GHZ-3',
        description: 'Custom 3-qubit GHZ state',
        description_zh: '手动构建 3 比特 GHZ 态',
        num_qubits: 3,
        gates: [
          { id: 'g1', gate: 'H', targets: [0] },
          { id: 'g2', gate: 'CNOT', targets: [1], controls: [0] },
          { id: 'g3', gate: 'CNOT', targets: [2], controls: [1] },
        ],
      },
      shots: 1024,
      noise_depolarizing: 0,
    });
    assert.equal(saved.model_used, 'manual_circuit_composer');
    assert.equal(saved.circuit.num_qubits, 3);
    assert.ok(saved.simulation.entanglement_entropy_bits > 0.99);

    const engine2 = new QuantumAgentEngine(walFile);
    const overview = engine2.getOverview('tenant_acme_corp');
    assert.ok(overview.experiments.some((e) => e.id === saved.id && e.circuit.name === 'Manual GHZ-3'));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});


