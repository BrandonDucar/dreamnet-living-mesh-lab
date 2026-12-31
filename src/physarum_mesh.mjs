/**
 * Deterministic Physarum-inspired adaptive conductance routing mesh.
 *
 * Simulation model only (not a physical hardware or production network).
 * Inspired by adaptive tube conductance dynamics: surviving, low-latency paths
 * reinforce conductance while unused or failed edges decay.
 */

export const TOPOLOGY_NAMES = Object.freeze([
  "torus_grid",
  "scale_free_mesh",
  "hierarchical_cluster",
]);

/**
 * Deterministic 32-bit seeded PRNG (mulberry32).
 * @param {number} seed
 * @returns {() => number}
 */
export function mulberry32(seed) {
  let state = seed >>> 0;
  return function nextRandom() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Canonical undirected edge key.
 * @param {number} a
 * @param {number} b
 * @returns {string}
 */
export function canonicalEdgeKey(a, b) {
  return a < b ? `${a}::${b}` : `${b}::${a}`;
}

/**
 * Builds one of the three benchmark topologies with deterministic link weights.
 * Node 0 is reserved as the designated coordinator in the centralized baseline.
 *
 * @param {string} name
 * @returns {{ name: string, nodeCount: number, coordinatorId: number, edges: Array<{u: number, v: number, latency: number, capacity: number}>, adversarialCuts: Array<[number, number]>, spofCuts: Array<[number, number]> }}
 */
export function buildTopology(name) {
  if (name === "torus_grid") {
    const side = 4;
    const nodeCount = side * side;
    const edges = [];
    const seen = new Set();
    const add = (u, v, latency, capacity = 10) => {
      const k = canonicalEdgeKey(u, v);
      if (u === v || seen.has(k)) return;
      seen.add(k);
      edges.push({ u: Math.min(u, v), v: Math.max(u, v), latency, capacity });
    };
    for (let r = 0; r < side; r++) {
      for (let c = 0; c < side; c++) {
        const u = r * side + c;
        const right = r * side + ((c + 1) % side);
        const down = ((r + 1) % side) * side + c;
        add(u, right, 2 + ((r + c) % 3));
        add(u, down, 2 + ((r * 2 + c) % 3));
      }
    }
    return {
      name,
      nodeCount,
      coordinatorId: 0,
      edges,
      adversarialCuts: [
        [5, 6],
        [5, 9],
        [10, 11],
      ],
      spofCuts: [
        [1, 5],
        [4, 8],
      ],
    };
  }

  if (name === "scale_free_mesh") {
    // 16-node redundant mesh with hubs (0, 1, 2, 3) and ring/chord backup edges.
    const nodeCount = 16;
    const edges = [];
    const seen = new Set();
    const add = (u, v, latency, capacity = 10) => {
      const k = canonicalEdgeKey(u, v);
      if (u === v || seen.has(k)) return;
      seen.add(k);
      edges.push({ u: Math.min(u, v), v: Math.max(u, v), latency, capacity });
    };
    // Core backbone clique across hubs
    const hubs = [0, 1, 2, 3];
    for (let i = 0; i < hubs.length; i++) {
      for (let j = i + 1; j < hubs.length; j++) {
        add(hubs[i], hubs[j], 2 + ((i + j) % 2), 16);
      }
    }
    // Outer ring across non-hubs for surviving mesh redundancy
    for (let n = 4; n < nodeCount; n++) {
      const next = n === nodeCount - 1 ? 4 : n + 1;
      add(n, next, 4 + (n % 2), 8);
      // Primary hub attachment
      add(n, hubs[n % hubs.length], 3 + (n % 3), 10);
      // Secondary backup hub attachment
      add(n, hubs[(n + 1) % hubs.length], 5 + (n % 2), 10);
    }
    // Cross-chords
    add(5, 11, 4, 8);
    add(7, 13, 4, 8);
    add(6, 14, 5, 8);
    return {
      name,
      nodeCount,
      coordinatorId: 0,
      edges,
      adversarialCuts: [
        [1, 2],
        [2, 3],
        [6, 14],
      ],
      spofCuts: [
        [1, 5],
        [2, 10],
      ],
    };
  }

  if (name === "hierarchical_cluster") {
    // 18 nodes: 3 clusters (0..5, 6..11, 12..17) with dual inter-cluster bridges.
    const nodeCount = 18;
    const edges = [];
    const seen = new Set();
    const add = (u, v, latency, capacity = 10) => {
      const k = canonicalEdgeKey(u, v);
      if (u === v || seen.has(k)) return;
      seen.add(k);
      edges.push({ u: Math.min(u, v), v: Math.max(u, v), latency, capacity });
    };
    for (let c = 0; c < 3; c++) {
      const base = c * 6;
      // Local ring inside cluster
      for (let i = 0; i < 6; i++) {
        add(base + i, base + ((i + 1) % 6), 2 + (i % 2), 12);
      }
      // Cluster hub spokes
      add(base, base + 2, 3, 12);
      add(base, base + 3, 3, 12);
      add(base, base + 4, 3, 12);
      add(base + 1, base + 4, 4, 10);
      add(base + 2, base + 5, 4, 10);
    }
    // Primary + backup inter-cluster bridges
    add(0, 6, 3, 14);
    add(3, 9, 5, 10);
    add(6, 12, 3, 14);
    add(10, 15, 5, 10);
    add(12, 1, 4, 14);
    add(16, 4, 5, 10);
    return {
      name,
      nodeCount,
      coordinatorId: 0,
      edges,
      adversarialCuts: [
        [0, 6],
        [6, 12],
        [1, 12],
      ],
      spofCuts: [
        [3, 9],
        [6, 12],
      ],
    };
  }

  throw new Error(`Unknown topology: ${name}`);
}

export class PhysarumMesh {
  /**
   * @param {ReturnType<typeof buildTopology>} topology
   * @param {object} [options]
   */
  constructor(topology, options = {}) {
    this.topologyName = topology.name;
    this.nodeCount = topology.nodeCount;
    this.coordinatorId = topology.coordinatorId ?? 0;
    this.seed = options.seed ?? 42;
    this.rand = mulberry32(this.seed);

    this.decayRate = options.decayRate ?? 0.12;
    this.reinforceGain = options.reinforceGain ?? 0.45;
    this.minConductance = options.minConductance ?? 0.05;
    this.maxConductance = options.maxConductance ?? 8.0;
    this.initialConductance = options.initialConductance ?? 1.0;
    this.latencyExponent = options.latencyExponent ?? 1.15;
    this.explorationEpsilon = options.explorationEpsilon ?? 0.06;
    this.maxHops = options.maxHops ?? 24;
    this.maxBacktracks = options.maxBacktracks ?? 16;

    this.nodes = new Array(this.nodeCount).fill(null).map((_, id) => ({
      id,
      active: true,
    }));

    this.adj = new Array(this.nodeCount).fill(null).map(() => []);
    this.links = new Map();

    for (const edge of topology.edges) {
      const key = canonicalEdgeKey(edge.u, edge.v);
      const link = {
        key,
        u: edge.u,
        v: edge.v,
        latency: edge.latency,
        capacity: edge.capacity ?? 10,
        conductance: this.initialConductance,
        active: true,
        traversals: 0,
      };
      this.links.set(key, link);
      this.adj[edge.u].push(edge.v);
      this.adj[edge.v].push(edge.u);
    }

    this.stepCount = 0;
  }

  getLink(u, v) {
    return this.links.get(canonicalEdgeKey(u, v)) ?? null;
  }

  isNodeActive(id) {
    return id >= 0 && id < this.nodeCount && this.nodes[id].active;
  }

  killLink(u, v) {
    const link = this.getLink(u, v);
    if (!link) return false;
    link.active = false;
    link.conductance = 0;
    return true;
  }

  restoreLink(u, v) {
    const link = this.getLink(u, v);
    if (!link) return false;
    link.active = true;
    if (link.conductance < this.minConductance) {
      link.conductance = this.minConductance * 2;
    }
    return true;
  }

  killNode(id) {
    if (id < 0 || id >= this.nodeCount) return false;
    this.nodes[id].active = false;
    for (const nbr of this.adj[id]) {
      const link = this.getLink(id, nbr);
      if (link) {
        link.conductance = 0;
      }
    }
    return true;
  }

  restoreNode(id) {
    if (id < 0 || id >= this.nodeCount) return false;
    this.nodes[id].active = true;
    for (const nbr of this.adj[id]) {
      const link = this.getLink(id, nbr);
      if (link && link.active && this.nodes[nbr].active) {
        link.conductance = Math.max(link.conductance, this.minConductance * 2);
      }
    }
    return true;
  }

  /**
   * Computes local Physarum score for an active edge.
   * No global topology table or coordinator is consulted.
   * @param {number} u
   * @param {number} v
   */
  edgeScore(u, v) {
    const link = this.getLink(u, v);
    if (!link || !link.active || !this.nodes[u].active || !this.nodes[v].active) {
      return 0;
    }
    const base = Math.max(link.conductance, this.minConductance);
    const latencyFactor = Math.pow(Math.max(link.latency, 0.5), this.latencyExponent);
    const jitter = 1 + this.explorationEpsilon * (this.rand() - 0.5);
    return (base / latencyFactor) * jitter;
  }

  /**
   * Returns active neighbors of u sorted by descending adaptive score.
   * @param {number} u
   * @returns {number[]}
   */
  listActiveNeighbors(u) {
    if (!this.isNodeActive(u)) return [];
    const candidates = [];
    for (const v of this.adj[u]) {
      const link = this.getLink(u, v);
      if (link && link.active && this.nodes[v].active) {
        candidates.push({ v, score: this.edgeScore(u, v) });
      }
    }
    candidates.sort((a, b) => (b.score !== a.score ? b.score - a.score : a.v - b.v));
    return candidates.map((c) => c.v);
  }

  /**
   * Routes a single packet locally using conductance-weighted forwarding with
   * bounded backtracking (loop-free, no central coordinator).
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

    const visited = new Set([src]);
    const path = [src];
    let backtracks = 0;

    // Local adaptive DFS with conductance-weighted preference and bounded backtracking
    const stack = [{ node: src, neighbors: this.listActiveNeighbors(src), idx: 0 }];

    while (stack.length > 0) {
      const frame = stack[stack.length - 1];

      // Immediate local delivery if destination is a live direct neighbor
      if (this.adj[frame.node].includes(dst)) {
        const directLink = this.getLink(frame.node, dst);
        if (directLink && directLink.active && this.nodes[dst].active) {
          path.push(dst);
          const latencyMs = this.reinforcePath(path);
          return {
            delivered: true,
            path,
            hops: path.length - 1,
            latencyMs,
            reason: "ok",
          };
        }
      }

      if (path.length - 1 >= this.maxHops) {
        // Backtrack on hop budget exhaustion
        stack.pop();
        path.pop();
        backtracks++;
        if (backtracks > this.maxBacktracks) {
          return { delivered: false, path: [], hops: 0, latencyMs: 0, reason: "hop_limit" };
        }
        continue;
      }

      let advanced = false;
      while (frame.idx < frame.neighbors.length) {
        const next = frame.neighbors[frame.idx++];
        if (visited.has(next)) continue;
        visited.add(next);
        path.push(next);
        stack.push({ node: next, neighbors: this.listActiveNeighbors(next), idx: 0 });
        advanced = true;
        break;
      }

      if (!advanced) {
        stack.pop();
        path.pop();
        backtracks++;
        if (backtracks > this.maxBacktracks) {
          return { delivered: false, path: [], hops: 0, latencyMs: 0, reason: "no_route" };
        }
      }
    }

    return { delivered: false, path: [], hops: 0, latencyMs: 0, reason: "no_route" };
  }

  /**
   * Reinforces conductance along a successfully delivered path.
   * Returns total path latency in ms.
   * @param {number[]} path
   * @returns {number}
   */
  reinforcePath(path) {
    let latencyMs = 0;
    for (let i = 0; i < path.length - 1; i++) {
      const link = this.getLink(path[i], path[i + 1]);
      if (!link || !link.active) continue;
      latencyMs += link.latency;
      link.traversals += 1;
      const gain = this.reinforceGain / (1 + i * 0.05 + link.latency * 0.05);
      link.conductance = Math.min(this.maxConductance, link.conductance + gain);
    }
    return latencyMs;
  }

  /**
   * Advances simulation by one tick: applies conductance decay across all links.
   * Cut links or links touching dead nodes stay at 0 conductance.
   */
  tick() {
    this.stepCount += 1;
    for (const link of this.links.values()) {
      if (!link.active || !this.nodes[link.u].active || !this.nodes[link.v].active) {
        link.conductance = 0;
      } else {
        link.conductance = Math.max(
          this.minConductance,
          link.conductance * (1 - this.decayRate)
        );
      }
    }
  }

  snapshot() {
    const activeNodes = this.nodes.filter((n) => n.active).map((n) => n.id);
    const activeLinks = [];
    for (const link of this.links.values()) {
      if (link.active && this.nodes[link.u].active && this.nodes[link.v].active) {
        activeLinks.push({
          key: link.key,
          conductance: Number(link.conductance.toFixed(6)),
          traversals: link.traversals,
        });
      }
    }
    activeLinks.sort((a, b) => a.key.localeCompare(b.key));
    return {
      topologyName: this.topologyName,
      stepCount: this.stepCount,
      activeNodeCount: activeNodes.length,
      activeLinkCount: activeLinks.length,
      activeLinks,
    };
  }
}
