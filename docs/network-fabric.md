# Network Fabric — Fixed Underlay, Switch iBGP and Data Fabric Contract

Chinese design: [Data Fabric and Network Architecture](network-fabric.zh-CN.md)

- Repository: AI-Stack-Agent-GUI
- Baseline: 2026-12-18
- Scope: management/control, dedicated switch fabric, host data planes, Kubernetes routing, MetalLB and Day-2 fabric operations.
- Status: product design contract; see the implementation boundary below before treating any capability as production-ready.

## 1. Network-plane separation

| Plane | Host/device attachment | Purpose | Reuse policy |
|---|---|---|---|
| Management/control | Host bond-control; switch management port/VRF | Management, agent control traffic, control APIs and operations | Must not be merged with workload, DPDK, RoCE or switch fabric underlay |
| Switch fabric underlay | Dedicated L3 links between Spine, Leaf and Border Leaf | Switch-to-switch reachability | Product-reserved; never reuse an existing network |
| Switch loopback | Unique loopback per switch | Stable router ID and iBGP peer endpoint | Product-reserved; never assign to nodes, VIPs or services |
| Ordinary workload data | Host bond-data | Ordinary OVS and external workload traffic | Dedicated from control, DPDK and RoCE |
| OVS-DPDK | Host bond-dpdk | DPDK/VFIO data plane, HugePages and CPU isolation | Dedicated NICs; no Linux management IP or default route |
| RoCEv2 | Host bond-roce | RDMA high-speed east-west traffic | Dedicated RDMA NICs |
| Kubernetes Pod/Service | Calico/CNI and Kubernetes Service CIDR | Cluster overlay and service networking | Separate from physical underlay, loopbacks and MetalLB pool |
| MetalLB LoadBalancer | MetalLB pool advertised through FRR-K8s/Border Leaf | External Kubernetes service VIPs | Dedicated routable VIP pool; no overlap with any other plane |

These planes are separate security and failure domains. They must not be collapsed into one VLAN or CIDR for convenience.

## 2. Fixed host bond contract

| Function | Required bond | Contract |
|---|---|---|
| Management/control | bond-control | Dedicated management/control path |
| Ordinary workload data / ordinary OVS | bond-data | Ordinary OVS uses this interface; DPDK is not required |
| OVS-DPDK | bond-dpdk | Dedicated NICs for DPDK/VFIO |
| RoCEv2 | bond-roce | Dedicated RDMA NICs using the mlx5 driver where applicable |

Mandatory bindings:

- external_data.interface = bond-data
- ovs_dpdk.interface = bond-dpdk
- ovs_dpdk.service_interface = bond-data
- roce_v2.interface = bond-roce
- All four bonds must map to distinct physical NIC/PCI BDF inventories.
- bond-dpdk must not carry ordinary Linux IP configuration, a default route or ordinary OVS traffic.
- bond-roce must not fall back to bond-data.
- When DPDK is disabled, its service-interface setting is not required; ordinary OVS remains on bond-data.
- Ironic provisioning is outside this bond contract: PXE boot uses the `eth0.101` VLAN sub-interface and `pxe-br`, never `bond-control`. Management/control on `bond-control` and provisioning are separate planes.

## 3. Fixed Spine-Leaf address plan

| Purpose | Reserved CIDR | Allocation |
|---|---|---|
| Switch Underlay | 10.254.0.0/16 | One /31 per routed point-to-point switch link |
| Switch Loopback | 10.255.0.0/16 | One unique /32 per switch |

These are product-owned ranges, not user-editable site settings. They are reserved exclusively for the switch fabric and must never be assigned to management, bond-control, Kubernetes Node/Pod/Service, Calico, MetalLB, workload, DPDK, RoCE, storage or tenant networks. Any overlap blocks planning and deployment; no silent renumbering or fallback range is allowed.

Allocation rules:

- Every routed physical link gets a unique /31 and a unique endpoint mapping.
- Fabric IPAM owns the allocation and records both devices, interfaces and the link identity.
- Every switch gets a unique /32 loopback. The loopback is the stable router ID and iBGP peer endpoint.
- iBGP peers use remote loopback addresses, not physical underlay interface addresses.
- Topology changes must not silently reassign addresses. Release requires explicit audited action.
- Validate CIDR overlap, duplicate addresses, duplicate link endpoints, device roles and ASN relationships before planning.

Spine is the iBGP Route Reflector; Leaf and Border Leaf are Route Reflector Clients. Multi-Spine designs must explicitly model RR redundancy and the complete client adjacency matrix.

## 4. Isolated routing domains

Manage ASN, router ID, peers, prefix policy and address pools independently for:
1. Switch fabric iBGP — Spine/Leaf/Border Leaf over the dedicated underlay and loopbacks.
2. Calico iBGP — Kubernetes node routing.
3. Workload eBGP — MetalLB/FRR-K8s workers to Border Leaf.
4. Customer/DC edge eBGP — external DC/customer edge peers on Border Leaf only.
5. Tenant/CNI routing — Pod and tenant network domains.

No implicit route import or redistribution is allowed. Cross-domain routing requires an explicit boundary and prefix policy. ASN collisions, invalid peer roles, unauthorized redistribution and prefixes outside allow-lists fail closed.

## 5. Kubernetes, Calico and MetalLB

Kubernetes Node, Pod and Service CIDRs must be modeled separately and must not overlap with switch Underlay/Loopback or the MetalLB VIP pool. Calico iBGP remains independent from switch fabric iBGP.

MetalLB is the LoadBalancer VIP allocator/advertiser, not the switch underlay or Calico Pod pool. Its IPAddressPool must be a site-reserved, independently routable workload VIP range. In BGP mode, FRR-K8s/MetalLB advertises only approved VIP prefixes to designated Border Leaf peers. Explicitly model ASN, peer, source address, allowed prefixes, communities, local preference and maximum-prefix limits. Never leak Pod, Node, Service CIDRs or a default route to the external fabric. L2 and BGP advertisement modes must be explicit.

The VIP pool CIDR, gateway and VLAN are site LLD inputs; do not invent a fixed value before an approved site address plan exists.

## 6. GUI requirements — EFA/XCO-style fabric operations

The Data Fabric GUI must be a real lifecycle console, not a static diagram or YAML editor. It must cover:

**UI ownership boundaries:**

- Spine–Leaf switch fabric, fabric iBGP, Calico iBGP, workload eBGP, customer/DC edge eBGP and MetalLB BGP advertisement belong in the dedicated Network Fabric Management Center. Do not embed a duplicate Switch Fabric panel in the Metal3 dual-network / Multi-CNI view.
- Metal3 Site Network LLD owns host network-plane parameters and uses one compact matrix for BMC OOB, PXE provisioning, K8s Init, workload data, OVS-DPDK, RoCEv2, Ceph External and Ceph Init.
- Workload data, OVS-DPDK and RoCEv2 are three independent data planes. Each has its own NIC and PCI BDF row in the Site LLD matrix; do not expose a second duplicate editor for the same planes.
- OVS-DPDK is an isolated L2 plane with no Linux CIDR/gateway; Kubernetes Service traffic remains on bond-data. Workload traffic uses the kernel netdevice, while RoCEv2 uses a dedicated RDMA NIC.
- A physical NIC or PCI BDF may belong to only one plane. Validate interactively in the UI and enforce the same rule again on backend save and deployment.



- Inventory: Site, Fabric, Spine, Leaf, Border Leaf, model, management address, role, ASN, router ID, software version and health.
- Topology: physical links, /31 underlay, /32 loopbacks, link state, speed, MTU and discovered neighbors.
- BGP Groups: routing-domain scoped groups, ASN, peer role, RR/client role, timers, BFD, credential references and policy templates.
- BGP Peers: peer address, remote ASN, state, advertised/received prefixes, last error and BFD status.
- Policy: prefix lists, route maps, communities, import/export policy, maximum-prefix and diff preview.
- Address management: fixed pools, /31 and /32 allocation, occupancy, conflict detection and audit.
- Configuration preview: per-device config, diff, impact, validation and plan hash.
- Deployment: approval, staged rollout, concurrency control, timeout, idempotency, retry, read-back and stop-on-failure.
- Day-2: drift detection, peer flap, link/prefix anomalies, health, audit and rollback.
- Load Balancer: MetalLB pools, advertisements, FRR-K8s peers, Border Leaf advertisement state and VIP-to-Service mapping.

All write operations require RBAC, audit and plan-hash confirmation. A rendered config is not a successful deployment; device execution and read-back evidence are required.

## 7. API and execution lifecycle

The API surface must include Fabric/Device/Link/Topology CRUD and validation; address allocation; BGP Group/Peer and routing policy; config render/diff/plan hash/approve/deploy/verify/rollback; and MetalLB pool/advertisement/FRR-K8s peer management. Device credentials are server-side Vault references only.

Persist each stage: inventory/topology validation, address validation, BGP/policy validation, render and hash, approval, device apply (SSH/NETCONF/API adapter), device read-back, postflight (neighbors/routes/prefixes/VIP reachability), then success or rollback. Per-device task state is durable; partial success must never be reported as global success. An unavailable executor must return an explicit NOT_IMPLEMENTED/EXECUTOR_UNAVAILABLE result.

## 8. Site LLD inputs not yet fixed by the product

Do not infer or fabricate these values:

- bond-control management/control CIDR, gateway, VLAN and MTU.
- bond-data workload CIDR, gateway, VLAN and MTU.
- Kubernetes Node, Pod and Service CIDRs; Calico ASN and peer plan.
- MetalLB VIP pool and Border Leaf peer parameters.
- RoCEv2 VLAN, PFC/ECN, MTU, GID and QoS.
- DPDK PCI BDF, NUMA, HugePages, CPU cores and application addressing where required.

All site inputs must be checked against the product-reserved switch fabric ranges.

## 9. Current implementation boundary

The repository contains network planning/validation, Go fabric routing/deployment code, Python Agent network contracts and a Switch Fabric GUI component. The following are not yet proven as production-complete:

- Switch configuration rendering/task generation exists, but live SSH/NETCONF apply and running-config read-back are not a complete production loop.
- Calico execution has an adapter, but tests use a fake runner; this is not evidence of live cluster reconciliation.
- Live workload eBGP/MetalLB application and read-back from Worker to Border Leaf remain to be completed.
- BGP Group/Peer, policy, config diff, device state and topology GUI must be verified against real APIs; a page existing is not a completed feature.
- No real switch or physical network hardware end-to-end acceptance evidence is currently recorded.

Treat this document as the target contract. Report implementation status only from code, tests and device-side evidence.
