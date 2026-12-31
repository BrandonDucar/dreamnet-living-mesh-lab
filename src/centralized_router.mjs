/**
 * Baseline centralized Dijkstra shortest-path router with simulated
 * coordinator bottleneck and single-point-of-failure (SPOF) failover penalty.
 *
 * Simulation model only (not a physical hardware or production network).
 */

import { canonicalEdgeKey } from "./physarum_mesh.mjs";

/**
 * Pure Dijkstra shortest-latency path computation over active nodes/links.
 *
 * @param {number} nodeCount
 * @param {number[][]} adj
 * @param {Map<string, {active: boolean, latency: number}>} links
 * @param {Array<{active: boolean}>} nodes
 * @param {number} src
 * @param {number} dst
 * @returns {{ found: boolean, path: number[], latencyMs: number }}
 */
export function computeDijkstra(nodeCount, adj, links, nodes, src, dst) {
  if (!nodes[src]?.active || !nodes[dst]?.active) {
    return { found: false, path: [], latencyMs: Infinity };
  }
  if (src === dst) {
    return { found: true, path: [src], latencyMs: 0 };
  }

  const dist = new Array(nodeCount).fill(Infinity);
  const prev = new Array(nodeCount).fill(-1);
  const visited = new Array(nodeCount).fill(false);
  dist[src] = 0;

  for (let iter = 0; iter < nodeCount; iter++) {
    let u = -1;
    let best = Infinity;
    for (let i = 0; i < nodeCount; i++) {
      if (!visited[i] && nodes[i].active && dist[i] < best) {
        best = dist[i];
        u = i;
      }
    }
    if (u === -1 || u === dst) break;
    visited[u] = true;

    for (const v of adj[u]) {
      if (visited[v] || !nodes[v].active) continue;
      const link = links.get(canonicalEdgeKey(u, v));
      if (!link || !link.active) continue;
      const cand = dist[u] + link.latency;
      if (cand < dist[v]) {
        dist[v] = cand;
        prev[v] = u;
      }
    }
  }

  if (!Number.isFinite(dist[dst])) {
    return { found: false, path: [], latencyMs: Infinity };
  }

  const path = [];
  for (let cur = dst; cur !== -1; cur = prev[cur]) {
    path.push(cur);
  }
  path.reverse();
  return { found: true, path, latencyMs: dist[dst] };
}

export class CentralizedRouter {
  /**
   * @param {ReturnType<import("./physarum_mesh.mjs").buildTopology>} topology
   * @param {object} [options]
   */
  constructor(topology, options = {}) {
    this.topologyName = topology.name;
    this.nodeCount = topology.nodeCount;
    this.primaryCoordinatorId = topology.coordinatorId ?? 0;
    this.backupCoordinatorId = options.backupCoordinatorId ?? 1;
    this.activeCoordinatorId = this.primaryCoordinatorId;

    // Simulated control-plane overhead & convergence penalties
    this.controlPlaneBaseLatencyMs = options.controlPlaneBaseLatencyMs ?? 1.5;
    this.loadPenaltyPerPacketMs = options.loadPenaltyPerPacketMs ?? 0.08;
    this.recomputeDelaySteps = options.recomputeDelaySteps ?? 2;
    this.spofFailoverSteps = options.spofFailoverSteps ?? 5;

    this.nodes = new Array(this.nodeCount).fill(null).map((_, id) => ({
      id,
      active: true,
    }));
    this.adj = new Array(this.nodeCount).fill(null).map(() => []);
    this.links = new Map();

    for (const edge of topology.edges) {
      const key = canonicalEdgeKey(edge.u, edge.v);
      this.links.set(key, {
        key,
        u: edge.u,
        v: edge.v,
        latency: edge.latency,
        capacity: edge.capacity ?? 10,
        active: true,
      });
      this.adj[edge.u].push(edge.v);
      this.adj[edge.v].push(edge.u);
    }

    // Active forwarding table snapshot (can become stale during recompute/failover)
    this.routeCache = new Map();
    this.recomputeCountdown = 0;
    this.failoverCountdown = 0;
    this.packetsThisStep = 0;
    this.stepCount = 0;

    this.rebuildTable();
  }

  getLink(u, v) {
    return this.links.get(canonicalEdgeKey(u, v)) ?? null;
  }

  isNodeActive(id) {
    return id >= 0 && id < this.nodeCount && this.nodes[id].active;
  }

  rebuildTable() {
    this.routeCache.clear();
    for (let src = 0; src < this.nodeCount; src++) {
      if (!this.nodes[src].active) continue;
      for (let dst = 0; dst < this.nodeCount; dst++) {
        if (!this.nodes[dst].active || src === dst) continue;
        const result = computeDijkstra(
          this.nodeCount,
          this.adj,
          this.links,
          this.nodes,
          src,
          dst
        );
        if (result.found) {
          this.routeCache.set(`${src}->${dst}`, result.path);
        }
      }
    }
  }

  killLink(u, v) {
    const link = this.getLink(u, v);
    if (!link) return false;
    link.active = false;
    // Control plane requires link-state propagation before table convergence
    this.recomputeCountdown = Math.max(this.recomputeCountdown, this.recomputeDelaySteps);
    return true;
  }

  restoreLink(u, v) {
    const link = this.getLink(u, v);
    if (!link) return false;
    link.active = true;
    this.recomputeCountdown = Math.max(this.recomputeCountdown, 1);
    return true;
  }

  killNode(id) {
    if (id < 0 || id >= this.nodeCount) return false;
    this.nodes[id].active = false;
    if (id === this.activeCoordinatorId) {
      // SPOF hit: enter failover outage window before backup coordinator takes over
      this.failoverCountdown = this.spofFailoverSteps;
      this.recomputeCountdown = 0;
      this.routeCache.clear();
    } else {
      this.recomputeCountdown = Math.max(this.recomputeCountdown, this.recomputeDelaySteps);
    }
    return true;
  }

  restoreNode(id) {
    if (id < 0 || id >= this.nodeCount) return false;
    this.nodes[id].active = true;
    if (this.failoverCountdown === 0) {
      this.recomputeCountdown = Math.max(this.recomputeCountdown, 1);
    }
    return true;
  }

  /**
   * Routes a packet using the coordinator's current table snapshot.
   * Drops packets when coordinator is in SPOF failover or when cached path is stale.
   *
   * @param {number} src
   * @param {number} dst
   * @returns {{ delivered: boolean, path: number[], hops: number, latencyMs: number, reason: string }}
   */
  routePacket(src, dst) {
    if (!this.isNodeActive(src) || !this.isNodeActive(dst)) {
      return { delivered: false, path: [], hops: 0, latencyMs: 0, reason: "endpoint_down" };
    }
    if (src === dst) {
      return { delivered: true, path: [src], hops: 0, latencyMs: 0, reason: "ok" };
    }

    if (this.failoverCountdown > 0) {
      return { delivered: false, path: [], hops: 0, latencyMs: 0, reason: "coordinator_spof_outage" };
    }

    const path = this.routeCache.get(`${src}->${dst}`);
    if (!path || path.length < 2) {
      return { delivered: false, path: [], hops: 0, latencyMs: 0, reason: "no_route" };
    }

    let dataLatency = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const u = path[i];
      const v = path[i + 1];
      const link = this.getLink(u, v);
      if (!link || !link.active || !this.nodes[u].active || !this.nodes[v].active) {
        return { delivered: false, path: [], hops: 0, latencyMs: 0, reason: "stale_route" };
      }
      dataLatency += link.latency;
    }

    this.packetsThisStep += 1;
    const coordinatorOverhead =
      this.controlPlaneBaseLatencyMs + this.packetsThisStep * this.loadPenaltyPerPacketMs;

    return {
      delivered: true,
      path: [...path],
      hops: path.length - 1,
      latencyMs: dataLatency + coordinatorOverhead,
      reason: "ok",
    };
  }

  /**
   * Advances simulation by one tick: resolves pending coordinator failover or recompute.
   */
  tick() {
    this.stepCount += 1;
    this.packetsThisStep = 0;

    if (this.failoverCountdown > 0) {
      this.failoverCountdown -= 1;
      if (this.failoverCountdown === 0) {
        // Elect backup coordinator (or fallback to lowest active node)
        if (this.nodes[this.primaryCoordinatorId]?.active) {
          this.activeCoordinatorId = this.primaryCoordinatorId;
        } else if (this.nodes[this.backupCoordinatorId]?.active) {
          this.activeCoordinatorId = this.backupCoordinatorId;
        } else {
          const fallback = this.nodes.find((n) => n.active);
          this.activeCoordinatorId = fallback ? fallback.id : -1;
        }
        if (this.activeCoordinatorId !== -1) {
          this.rebuildTable();
        }
      }
      return;
    }

    if (this.recomputeCountdown > 0) {
      this.recomputeCountdown -= 1;
      if (this.recomputeCountdown === 0) {
        this.rebuildTable();
      }
    }
  }
}
