import test from "node:test";
import assert from "node:assert/strict";
import {
  TOPOLOGY_NAMES,
  buildTopology,
  mulberry32,
  PhysarumMesh,
} from "../src/physarum_mesh.mjs";
import {
  CentralizedRouter,
  computeDijkstra,
} from "../src/centralized_router.mjs";
import { runBenchmark, verifyReceipt, canonicalJson } from "../src/benchmark.mjs";

test("mulberry32 is deterministic for identical seeds and diverges across seeds", () => {
  const a = mulberry32(123456);
  const b = mulberry32(123456);
  const c = mulberry32(654321);
  const seqA = Array.from({ length: 10 }, () => a());
  const seqB = Array.from({ length: 10 }, () => b());
  const seqC = Array.from({ length: 10 }, () => c());

  assert.deepEqual(seqA, seqB);
  assert.notDeepEqual(seqA, seqC);
  for (const x of seqA) {
    assert.ok(x >= 0 && x < 1, "PRNG output must stay within [0, 1)");
  }
});

test("buildTopology yields valid connected undirected graphs for all 3 topologies", () => {
  assert.equal(TOPOLOGY_NAMES.length, 3);
  for (const name of TOPOLOGY_NAMES) {
    const topo = buildTopology(name);
    assert.ok(topo.nodeCount >= 16);
    assert.ok(topo.edges.length >= topo.nodeCount);
    assert.equal(topo.coordinatorId, 0);

    const adj = Array.from({ length: topo.nodeCount }, () => []);
    for (const e of topo.edges) {
      assert.ok(e.latency > 0);
      assert.ok(e.u !== e.v);
      adj[e.u].push(e.v);
      adj[e.v].push(e.u);
    }

    // BFS connectivity check from node 0
    const seen = new Set([0]);
    const queue = [0];
    while (queue.length > 0) {
      const u = queue.shift();
      for (const v of adj[u]) {
        if (!seen.has(v)) {
          seen.add(v);
          queue.push(v);
        }
      }
    }
    assert.equal(seen.size, topo.nodeCount, `Topology ${name} must be fully connected`);
  }
});

test("PhysarumMesh routing and conductance snapshots are strictly deterministic", () => {
  const topo = buildTopology("torus_grid");
  const m1 = new PhysarumMesh(topo, { seed: 777 });
  const m2 = new PhysarumMesh(topo, { seed: 777 });

  const pairs = [
    [0, 15],
    [3, 12],
    [2, 13],
    [5, 10],
  ];
  for (let step = 0; step < 5; step++) {
    for (const [s, d] of pairs) {
      assert.deepEqual(m1.routePacket(s, d), m2.routePacket(s, d));
    }
    m1.tick();
    m2.tick();
  }
  assert.deepEqual(m1.snapshot(), m2.snapshot());
});

test("PhysarumMesh reinforces traversed path conductance and clamps at maxConductance", () => {
  const topo = buildTopology("torus_grid");
  const mesh = new PhysarumMesh(topo, { seed: 42, reinforceGain: 1.5, maxConductance: 4.0 });
  const link = mesh.getLink(0, 1);
  const before = link.conductance;

  const res = mesh.routePacket(0, 1);
  assert.equal(res.delivered, true);
  assert.deepEqual(res.path, [0, 1]);
  assert.ok(link.conductance > before, "Direct traversed link conductance must increase");

  for (let i = 0; i < 20; i++) {
    mesh.routePacket(0, 1);
  }
  assert.ok(link.conductance <= 4.0, "Conductance must remain clamped at maxConductance");
});

test("PhysarumMesh decays unused link conductance down to minConductance floor", () => {
  const topo = buildTopology("torus_grid");
  const mesh = new PhysarumMesh(topo, {
    seed: 10,
    decayRate: 0.25,
    minConductance: 0.05,
    initialConductance: 1.0,
  });

  const before = mesh.getLink(5, 6).conductance;
  mesh.tick();
  const afterOne = mesh.getLink(5, 6).conductance;
  assert.ok(afterOne < before);

  for (let i = 0; i < 40; i++) mesh.tick();
  assert.equal(mesh.getLink(5, 6).conductance, 0.05);
});

test("PhysarumMesh zeroes cut link conductance and routes around adversarial cuts", () => {
  const topo = buildTopology("torus_grid");
  const mesh = new PhysarumMesh(topo, { seed: 99 });

  for (const [u, v] of topo.adversarialCuts) {
    assert.equal(mesh.killLink(u, v), true);
    assert.equal(mesh.getLink(u, v).conductance, 0);
  }

  const res = mesh.routePacket(5, 6);
  assert.equal(res.delivered, true);
  assert.ok(res.hops > 1, "Packet must detour via surviving links after direct cut");

  for (const [u, v] of topo.adversarialCuts) {
    for (let i = 0; i < res.path.length - 1; i++) {
      const a = res.path[i];
      const b = res.path[i + 1];
      const sameEdge = (a === u && b === v) || (a === v && b === u);
      assert.equal(sameEdge, false, "Delivered path must never traverse a cut link");
    }
  }
});

test("PhysarumMesh handles isolated partition gracefully and recovers after link restore", () => {
  const topo = buildTopology("torus_grid");
  const mesh = new PhysarumMesh(topo, { seed: 101 });

  // Cut all 4 links incident to node 0
  const neighbors = [...mesh.adj[0]];
  for (const n of neighbors) mesh.killLink(0, n);

  const failed = mesh.routePacket(0, 10);
  assert.equal(failed.delivered, false);
  assert.equal(failed.reason, "no_route");

  // Restore one link and verify recovery
  mesh.restoreLink(0, neighbors[0]);
  const recovered = mesh.routePacket(0, 10);
  assert.equal(recovered.delivered, true);
  assert.ok(recovered.hops >= 1);
});

test("PhysarumMesh survives coordinator node 0 kill with zero SPOF outage", () => {
  const topo = buildTopology("hierarchical_cluster");
  const mesh = new PhysarumMesh(topo, { seed: 314 });

  mesh.killNode(0);
  const res = mesh.routePacket(1, 12);
  assert.equal(res.delivered, true);
  assert.equal(res.path.includes(0), false);
});

test("CentralizedRouter Dijkstra finds exact shortest-latency path on healthy graph", () => {
  const topo = buildTopology("torus_grid");
  const router = new CentralizedRouter(topo);
  const d = computeDijkstra(router.nodeCount, router.adj, router.links, router.nodes, 0, 1);
  assert.equal(d.found, true);
  assert.deepEqual(d.path, [0, 1]);
  assert.equal(d.latencyMs, router.getLink(0, 1).latency);
});

test("CentralizedRouter incurs stale-route recompute delay on link cut and SPOF outage on coordinator loss", () => {
  const topo = buildTopology("torus_grid");
  const router = new CentralizedRouter(topo, { recomputeDelaySteps: 2, spofFailoverSteps: 4 });

  // Direct link cut creates stale cached route until recompute finishes
  router.killLink(0, 1);
  const stale = router.routePacket(0, 1);
  assert.equal(stale.delivered, false);
  assert.equal(stale.reason, "stale_route");

  router.tick();
  router.tick();
  const afterRecompute = router.routePacket(0, 1);
  assert.equal(afterRecompute.delivered, true);
  assert.ok(afterRecompute.hops > 1);

  // Killing coordinator node 0 triggers SPOF failover outage
  router.killNode(0);
  const outage = router.routePacket(2, 15);
  assert.equal(outage.delivered, false);
  assert.equal(outage.reason, "coordinator_spof_outage");

  for (let i = 0; i < 4; i++) router.tick();
  const postFailover = router.routePacket(2, 15);
  assert.equal(postFailover.delivered, true);
});

test("runBenchmark is fully reproducible and emits identical SHA-256 receipts", () => {
  const run1 = runBenchmark();
  const run2 = runBenchmark();
  assert.equal(run1.receiptSha256, run2.receiptSha256);
  assert.equal(canonicalJson(run1.summary), canonicalJson(run2.summary));
  assert.equal(run1.receiptSha256.length, 64);
  assert.match(run1.receiptSha256, /^[a-f0-9]{64}$/);
});

test("verifyReceipt validates authentic receipts and rejects tampered payloads", () => {
  const result = runBenchmark();
  assert.equal(verifyReceipt(result), true);

  const tamperedSummary = structuredClone(result);
  tamperedSummary.summary.physarum.meanDeliveryRate = Number(
    (result.summary.physarum.meanDeliveryRate - 0.1234).toFixed(4)
  );
  assert.equal(verifyReceipt(tamperedSummary), false);

  const tamperedMatrix = structuredClone(result);
  tamperedMatrix.matrix[0].centralized.delivered += 1;
  assert.equal(verifyReceipt(tamperedMatrix), false);
});

test("benchmark matrix covers 3 topologies x 2 adversarial scenarios with commercial metadata", () => {
  const result = runBenchmark();
  assert.equal(result.matrix.length, 6);
  assert.equal(result.commercialTag.entity, "Brandon Ducar (Sole Proprietor)");
  assert.equal(result.commercialTag.pricing, null);
  assert.equal(result.commercialTag.authority_granted, false);
  assert.equal(result.commercialTag.self_certification_forbidden, true);
  for (const row of result.matrix) {
    assert.ok(row.physarum.deliveryRate >= 0 && row.physarum.deliveryRate <= 1);
    assert.ok(row.centralized.deliveryRate >= 0 && row.centralized.deliveryRate <= 1);
    assert.ok(row.physarum.faultWindowDeliveryRate >= row.centralized.faultWindowDeliveryRate);
  }
});
