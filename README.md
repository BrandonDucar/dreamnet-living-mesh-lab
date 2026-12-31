# DreamNet Living Mesh Lab

Zero-dependency Node.js (`>=20`, ESM) deterministic simulation comparing a **Physarum-inspired adaptive conductance mesh** against a **centralized Dijkstra shortest-path baseline** under adversarial link cuts and coordinator single-point-of-failure (SPOF) loss.

> **Disclosure:** This repository is a **simulation and deterministic benchmark only**, not a physical hardware deployment, RF/BLE mesh implementation, or production network.

## Why It Matters (`AI Systems & Computing` + `AI Agents`)

Multi-agent systems relying on a single coordinator gain optimal shortest paths during steady state, but suffer stale-route drops during link churn and global outages when the coordinator fails. This lab measures the exact engineering **resilience-vs-efficiency tradeoff** in a reproducible, zero-dependency, Apache-2.0 harness with verifiable **SHA-256 receipts**.

## Quickstart

```bash
npm test      # 13 node:test checks (determinism, decay/reinforce, link cut, SPOF, receipt tamper check)
npm run bench # regenerates benchmarks/latest-results.json and benchmarks/latest-report.md
```

Requires Node.js `>=20`. Zero runtime or dev dependencies.

## Architecture

| File | Role |
| --- | --- |
| `src/physarum_mesh.mjs` | Deterministic `mulberry32` PRNG, 3 multi-node topologies (`torus_grid`, `scale_free_mesh`, `hierarchical_cluster`), and local conductance-weighted routing with reinforcement, decay, and zero central coordinator. |
| `src/centralized_router.mjs` | Apples-to-apples baseline using exact Dijkstra shortest-latency routing with simulated control-plane overhead, link-state recompute delay (`2` steps), and coordinator SPOF failover outage (`5` steps). |
| `src/benchmark.mjs` | Runs the `3 topologies x 2 adversarial scenarios` matrix (`20` steps x `24` packets/step, seed `20261231`), writes JSON + Markdown reports, and signs canonical output with a SHA-256 receipt. |
| `test/living_mesh.test.mjs` | `node:test` + `node:assert/strict` verification suite (13 tests). |
| `.github/workflows/ci.yml` | Read-only CI running `npm test` and `npm run bench` on Node.js 20 and 22. |

## Latest Deterministic Benchmark Summary

- **Seed:** `20261231` (`20` steps x `24` packets/step; fault inject step `6`, restore step `15`)
- **SHA-256 Receipt:** `3deb7536e5d652b31e3908ce10253b33f50c02314aaf60588a6af28b8a8a70de`
- **Full Artifacts:** `benchmarks/latest-results.json`, `benchmarks/latest-report.md`

| Router | Mean Delivery | Fault-Window Delivery | Mean Hops | Mean Latency (ms) | Mean Recovery Steps |
| --- | ---: | ---: | ---: | ---: | ---: |
| PhysarumMesh (adaptive, no SPOF) | 100.00% | 100.00% | 3.675 | 10.857 | 0 |
| CentralizedRouter (Dijkstra baseline) | 86.39% | 65.97% | 2.118 | 9.226 | 3.167 |

| Topology | Scenario | Physarum Delivery | Centralized Delivery | Fault-Window Δ | Physarum Hops | Centralized Hops | Recovery (P / C steps) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | :---: |
| `torus_grid` | `adversarial_link_cuts` | 100.00% | 98.13% | +4.69pp | 3.392 | 2.219 | 0 / 2 |
| `torus_grid` | `coordinator_loss_spof` | 100.00% | 75.00% | +62.50pp | 3.477 | 2.172 | 0 / 5 |
| `scale_free_mesh` | `adversarial_link_cuts` | 100.00% | 99.79% | +0.52pp | 1.994 | 1.695 | 0 / 0 |
| `scale_free_mesh` | `coordinator_loss_spof` | 100.00% | 75.00% | +62.50pp | 2.421 | 1.836 | 0 / 5 |
| `hierarchical_cluster` | `adversarial_link_cuts` | 100.00% | 95.42% | +11.46pp | 5.825 | 2.380 | 0 / 2 |
| `hierarchical_cluster` | `coordinator_loss_spof` | 100.00% | 75.00% | +62.50pp | 4.940 | 2.403 | 0 / 5 |

**Honest Tradeoff:** Under undisturbed or rapidly converged links, Dijkstra achieves fewer mean hops (`2.118` vs `3.675`) and lower mean latency (`9.226ms` vs `10.857ms`). Under simultaneous adversarial cuts and coordinator loss, the decentralized Physarum-inspired mesh avoids global failover drops (`100.00%` vs `65.97%` fault-window delivery) by trading path optimality for local survivability.

## Receipt Verification

`verifyReceipt(result)` recomputes SHA-256 over the canonical key-sorted JSON of:
`schemaVersion`, `benchmarkVersion`, `commercialTag`, `disclosure`, `config`, `matrix`, and `summary`.
Any post-run edit to metrics, configuration, or metadata invalidates `receiptSha256`.

## Limitations & Non-Claims

- Discrete-step logical graph simulation; does not model RF interference, packet serialization, OS sockets, power budgets, or hardware failure modes.
- Adaptive routing uses local conductance-weighted forwarding with bounded backtracking—inspired by Physarum network adaptation, not a full continuum PDE solver.
- Coordinator recompute (`2` steps) and SPOF failover (`5` steps) penalties are modeled simulation parameters; real distributed control planes (e.g., Raft/OSPF) vary by cluster topology and timeouts.

## Commercial Tag (19:05Z)

- `entity: Brandon Ducar (Sole Proprietor)`
- `pricing: null`
- `authority_granted: false`
- `self_certification_forbidden: true`
- Spend: `$0.00` | License: `Apache-2.0` (`LICENSE`)
