# DreamNet Living Mesh Lab — Benchmark Report

> **Disclosure:** Simulation/benchmark only — not a physical hardware deployment or production network.

- **Seed:** `20261231` (20 steps x 24 packets/step)
- **Fault Window:** inject step `6`, restore step `15`
- **SHA-256 Receipt:** `3deb7536e5d652b31e3908ce10253b33f50c02314aaf60588a6af28b8a8a70de`

## Aggregate Summary (3 Topologies x 2 Adversarial Scenarios)

| Router | Mean Delivery | Fault-Window Delivery | Mean Hops | Mean Latency (ms) | Mean Recovery Steps |
| --- | ---: | ---: | ---: | ---: | ---: |
| PhysarumMesh (adaptive, no SPOF) | 100.00% | 100.00% | 3.675 | 10.857 | 0 |
| CentralizedRouter (Dijkstra baseline) | 86.39% | 65.97% | 2.118 | 9.226 | 3.167 |

## Per-Scenario Matrix

| Topology | Scenario | Physarum Delivery | Centralized Delivery | Fault-Window Δ | Physarum Hops | Centralized Hops | Recovery (P / C steps) |
| --- | --- | ---: | ---: | ---: | ---: | ---: | :---: |
| `torus_grid` | `adversarial_link_cuts` | 100.00% | 98.13% | +4.69pp | 3.392 | 2.219 | 0 / 2 |
| `torus_grid` | `coordinator_loss_spof` | 100.00% | 75.00% | +62.50pp | 3.477 | 2.172 | 0 / 5 |
| `scale_free_mesh` | `adversarial_link_cuts` | 100.00% | 99.79% | +0.52pp | 1.994 | 1.695 | 0 / 0 |
| `scale_free_mesh` | `coordinator_loss_spof` | 100.00% | 75.00% | +62.50pp | 2.421 | 1.836 | 0 / 5 |
| `hierarchical_cluster` | `adversarial_link_cuts` | 100.00% | 95.42% | +11.46pp | 5.825 | 2.380 | 0 / 2 |
| `hierarchical_cluster` | `coordinator_loss_spof` | 100.00% | 75.00% | +62.50pp | 4.940 | 2.403 | 0 / 5 |

## Commercial Tag (19:05Z)

- `entity: Brandon Ducar (Sole Proprietor)`
- `pricing: null`
- `authority_granted: false`
- `self_certification_forbidden: true`
