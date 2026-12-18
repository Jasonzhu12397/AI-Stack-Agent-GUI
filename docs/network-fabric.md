# Network Fabric — Fixed Underlay, Switch iBGP and Calico Domain

This document is the product contract for the switch fabric. The two CIDRs below
are reserved addresses owned by the product. They are **not** user-editable
configuration, are not exposed as writable fields in the GUI, and are never
silently renumbered.

| Purpose | Fixed range | Rule |
| --- | --- | --- |
| Switch Underlay | `10.254.0.0/16` | L3 links between Spine, Leaf and Border Leaf; every link is a `/31` |
| Switch Loopback | `10.255.0.0/16` | Stable switch loopback; every device uses a unique `/32`, also its iBGP peer address |

Fixed rules:

1. Spine acts as the Route Reflector; Leaf and Border Leaf are RR clients
   (`NETWORK_FABRIC_SPINE_ROUTE_REFLECTOR_REQUIRED`).
2. Switch iBGP peers use Loopback `/32` addresses, never physical link addresses.
3. Calico iBGP is an independent domain; every Kubernetes control-plane and
   worker node participates.
4. MetalLB/FRR-K8s Worker to Border Leaf uses a separate workload eBGP domain.
5. Customer/DC Edge eBGP is configured only on Border Leaf.
6. Five routing domains are isolated: switch fabric iBGP, Calico iBGP, workload
   eBGP, customer edge eBGP and tenant/CNI routing. ASNs, peers, policies and
   address pools must not be mixed.
7. Address conflicts fail closed and block deployment; no automatic range
   substitution.

## Physical data-fabric bond contract

The host-level data fabrics use dedicated product-owned bonds:

| Plane | Required interface | Linux/service behavior |
| --- | --- | --- |
| External business data / ordinary OVS | `bond-data` | Carries ordinary OVS and service traffic; no DPDK binding is required |
| OVS-DPDK | `bond-dpdk` | Dedicated VFIO/DPDK data interface; no Linux IP or default route |
| RoCEv2 | `bond-roce` | Dedicated RDMA interface using the `mlx5_core` kernel driver |

When OVS-DPDK is enabled, its `service_interface` must be exactly
`bond-data`; it cannot point to `bond-dpdk` or `bond-roce`. The three
physical data interfaces are independent and cannot be reused. Disabling
OVS-DPDK leaves ordinary OVS on `bond-data` and does not require a DPDK
service-interface setting. These names are validated by the shared
`network_fabric` contract before a plan is accepted.

## Implementation

### Validation and planning (Go)

- `backend-go/pkg/fabricrouting` — `ValidateTopology`, `ValidateCalico`.
  Enforces `/31` underlay links, unique `/32` loopbacks, unique device IDs,
  non-overlapping link ranges, complete Calico node inventory and
  control-plane-only Calico route reflectors.
- `backend-go/pkg/fabric` — `Plan` renders FRR switch configuration and Calico
  `BGPConfiguration` / `BGPPeer` manifests. Fabric ASN, per-device underlay ASN
  and Calico ASN are mutually exclusive.
- `backend-go/pkg/fabric/domains.go` — renders the workload eBGP domain
  (MetalLB/FRR-K8s workers peering only with Border Leaf loopbacks) and the
  customer/DC edge domain (Border Leaf only, prefix-list bounded). ASNs are
  claimed across all five domains; reusing one fails with
  `FABRIC_ASN_MIXED_ACROSS_DOMAINS`.
- `backend-go/pkg/fabric/deployment.go` — expands a plan into per-device
  `switch_apply` / `switch_verify`, per-worker `workload_apply` /
  `workload_verify` and one `calico_apply` / `calico_verify` pair, and
  enforces the task state machine.

### API (all require `CLUSTER_MANAGE`)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/v1/metal3/fabric/constants` | Read-only reserved ranges, `/31`, `/32`, five domains, `editable:false` |
| POST | `/api/v1/metal3/fabric/routing/validate` | Validate topology and Calico domain without persisting |
| POST | `/api/v1/metal3/fabric/plan` | Render switch configs and Calico manifests without persisting |
| GET/POST | `/api/v1/metal3/fabric/topologies` | List / create validated topology records |
| GET/DELETE | `/api/v1/metal3/fabric/topologies/{id}` | Read / delete a topology |
| POST | `/api/v1/metal3/fabric/topologies/{id}/replan` | Recompute plan and plan hash from the stored request |
| POST | `/api/v1/metal3/fabric/topologies/{id}/deployments` | Create a deployment with per-device tasks |
| GET | `/api/v1/metal3/fabric/topologies/{id}/deployments` | List deployments for a topology |
| GET | `/api/v1/metal3/fabric/deployments/{id}` | Read a deployment and its task states |
| POST | `/api/v1/metal3/fabric/deployments/{id}/tasks/{task}/approve` | Approve one task |
| POST | `/api/v1/metal3/fabric/deployments/{id}/tasks/{task}/result` | Report `RUNNING` / `SUCCEEDED` / `FAILED` / rollback states |
| POST | `/api/v1/metal3/fabric/deployments/{id}/rollback` | Move failed or succeeded tasks into `ROLLING_BACK` |
| POST | `/api/v1/metal3/fabric/deployments/{id}/tasks/{task}/execute` | Execute an approved Calico task through kubectl; switch/workload tasks return `FABRIC_TASK_EXECUTOR_UNAVAILABLE` |

Task lifecycle:

```
PENDING_APPROVAL -> APPROVED -> RUNNING -> SUCCEEDED
                                        -> FAILED -> ROLLING_BACK -> ROLLED_BACK
PENDING_APPROVAL / APPROVED -> CANCELLED
```

Any other transition returns `FABRIC_TASK_TRANSITION_INVALID` (409). A
deployment never reports `SUCCEEDED` while any task is pending, running or
failed; the aggregate is `PENDING_APPROVAL`, `RUNNING`, `PARTIAL`, `FAILED`,
`ROLLING_BACK`, `CANCELLED` or `SUCCEEDED`.

### GUI

`src/components/metal3/SwitchFabricPanel.tsx` reads the reserved ranges from
`/fabric/constants`, shows them as locked values, creates validated topologies,
and lists deployments and task states. It never offers an editable CIDR field.

## Not yet implemented

- Live switch SSH/NETCONF apply and read-back: configuration is rendered and
  task payloads are produced, but execution still belongs to the Target Agent
  action `target.network.fabric.switch.apply` / `.status`.
- Live Calico reconciliation is implemented in `backend-go/pkg/fabric/exec`
  (`kubectl apply -f -` per manifest, then read-back of BGPConfiguration ASN and
  BGPPeer names). It is exercised against a fake runner only; no live cluster
  has been reconciled yet.
- Live workload eBGP apply on workers
  (`target.network.fabric.workload.apply` / `.status` is declared, not executed).
- Real hardware verification: no switch or BMC has been exercised end to end.
