# Switch Fabric and Routing Domains

Status: product-fixed constants. These are **not** tenant settings and must not
be exposed as editable fields in the GUI.

## Reserved address plan

| Purpose | Fixed range | Rule |
|---|---|---|
| Switch Underlay | `10.254.0.0/16` | Every Spine/Leaf/Border-Leaf L3 link is a `/31` inside this range |
| Switch Loopback | `10.255.0.0/16` | Every switch owns one unique `/32`; this address is the iBGP peer address |

If a tenant network already uses either range, deployment is rejected with
`NETWORK_FABRIC_UNDERLAY_CIDR_RESERVED` or
`NETWORK_FABRIC_LOOPBACK_CIDR_RESERVED`. The platform never re-maps, borrows or
silently shifts an address; the operator must resolve the conflict first.

## Fixed routing rules

1. Spine is the Route Reflector; Leaf and Border Leaf are RR clients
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

## Implementation

- Go validator: `backend-go/pkg/fabricrouting` (`ValidateTopology`,
  `ValidateCalico`).
- API: `POST /api/v1/metal3/fabric/routing/validate`, requires `CLUSTER_MANAGE`
  and the `FabricRouting/Validate` capability. Returns normalized topology plus
  the Calico domain, or a stable error code.
- The validator enforces `/31` underlay links, `/32` loopbacks, unique device
  IDs, unique loopback and endpoint addresses, non-overlapping link ranges,
  complete node inventory, and control-plane-only Calico route reflectors.

## Not yet implemented

- Target Agent generation and read-back of the switch underlay/iBGP config.
- Live Calico `BGPConfiguration` / `BGPPeer` reconciliation through the
  Kubernetes API.
- React editors are read-only placeholders until the above exist; they must
  display the reserved ranges without allowing edits.
