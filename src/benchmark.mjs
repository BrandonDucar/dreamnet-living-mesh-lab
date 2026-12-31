/**
 * Deterministic reproducible benchmark runner comparing PhysarumMesh vs
 * CentralizedRouter across 3 topologies x 2 adversarial fault scenarios.
 *
 * Emits:
 *   - benchmarks/latest-results.json (with SHA-256 integrity receipt)
 *   - benchmarks/latest-report.md (Markdown summary table)
 *
 * Disclosure: Simulation/benchmark only — not a physical hardware deployment.
 */

import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  TOPOLOGY_NAMES,
  buildTopology,
  mulberry32,
  PhysarumMesh,
} from "./physarum_mesh.mjs";
import { CentralizedRouter } from "./centralized_router.mjs";

const SCHEMA_VERSION = "1.0.0";
const BENCHMARK_VERSION = "0.1.0";

const DEFAULT_CONFIG = Object.freeze({
  seed: 20261231,
  totalSteps: 20,
  packetsPerStep: 24,
  faultInjectStep: 6,
  faultRestoreStep: 15,
  recoveryThreshold: 0.9,
  recoveryConsecutiveSteps: 2,
});

const SCENARIO_NAMES = Object.freeze([
  "adversarial_link_cuts",
  "coordinator_loss_spof",
]);

function round(value, digits = 4) {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

/**
 * Canonical JSON serializer (recursively sorts object keys) for deterministic hashing.
 * @param {unknown} value
 * @returns {string}
 */
export function canonicalJson(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(canonicalJson).join(",") + "]";
  }
  const keys = Object.keys(value).sort();
  const entries = keys.map((k) => JSON.stringify(k) + ":" + canonicalJson(value[k]));
  return "{" + entries.join(",") + "}";
}

/**
 * Computes SHA-256 hex digest of the canonical payload.
 * @param {object} payload
 * @returns {string}
 */
export function computeReceiptHash(payload) {
  return createHash("sha256").update(canonicalJson(payload), "utf8").digest("hex");
}

/**
 * Verifies that a benchmark result object's SHA-256 receipt matches its signed core.
 * @param {object} result
 * @returns {boolean}
 */
export function verifyReceipt(result) {
  if (!result || typeof result !== "object" || typeof result.receiptSha256 !== "string") {
    return false;
  }
  const core = {
    schemaVersion: result.schemaVersion,
    benchmarkVersion: result.benchmarkVersion,
    commercialTag: result.commercialTag,
    disclosure: result.disclosure,
    config: result.config,
    matrix: result.matrix,
    summary: result.summary,
  };
  return computeReceiptHash(core) === result.receiptSha256;
}

function generateWorkload(nodeCount, config, seedOffset, excludeNodeId = null) {
  const rand = mulberry32((config.seed + seedOffset) >>> 0);
  const pool = [];
  for (let i = 0; i < nodeCount; i++) {
    if (i !== excludeNodeId) pool.push(i);
  }
  const steps = [];
  for (let s = 0; s < config.totalSteps; s++) {
    const packets = [];
    for (let p = 0; p < config.packetsPerStep; p++) {
      const srcIdx = Math.floor(rand() * pool.length);
      let dstIdx = Math.floor(rand() * (pool.length - 1));
      if (dstIdx >= srcIdx) dstIdx += 1;
      packets.push([pool[srcIdx], pool[dstIdx]]);
    }
    steps.push(packets);
  }
  return steps;
}

function computeRecoverySteps(stepRates, faultInjectStep, threshold, consecutive) {
  let streak = 0;
  for (let s = faultInjectStep; s < stepRates.length; s++) {
    if (stepRates[s] >= threshold) {
      streak += 1;
      if (streak >= consecutive) {
        return s - faultInjectStep - consecutive + 1;
      }
    } else {
      streak = 0;
    }
  }
  return null;
}

function runRouterScenario(router, topology, scenarioName, workload, config) {
  let attempted = 0;
  let delivered = 0;
  let hopSum = 0;
  let latencySum = 0;
  let faultAttempted = 0;
  let faultDelivered = 0;
  const stepRates = [];
  const dropReasons = {};

  for (let s = 0; s < config.totalSteps; s++) {
    if (s === config.faultInjectStep) {
      if (scenarioName === "adversarial_link_cuts") {
        for (const [u, v] of topology.adversarialCuts) {
          router.killLink(u, v);
        }
      } else if (scenarioName === "coordinator_loss_spof") {
        router.killNode(topology.coordinatorId);
        for (const [u, v] of topology.spofCuts) {
          router.killLink(u, v);
        }
      }
    }

    if (s === config.faultRestoreStep) {
      if (scenarioName === "adversarial_link_cuts") {
        for (const [u, v] of topology.adversarialCuts) {
          router.restoreLink(u, v);
        }
      } else if (scenarioName === "coordinator_loss_spof") {
        router.restoreNode(topology.coordinatorId);
        for (const [u, v] of topology.spofCuts) {
          router.restoreLink(u, v);
        }
      }
    }

    let stepDelivered = 0;
    const packets = workload[s];
    for (const [src, dst] of packets) {
      const res = router.routePacket(src, dst);
      attempted += 1;
      const inFaultWindow = s >= config.faultInjectStep && s < config.faultInjectStep + 8;
      if (inFaultWindow) faultAttempted += 1;
      if (res.delivered) {
        delivered += 1;
        stepDelivered += 1;
        hopSum += res.hops;
        latencySum += res.latencyMs;
        if (inFaultWindow) faultDelivered += 1;
      } else {
        dropReasons[res.reason] = (dropReasons[res.reason] ?? 0) + 1;
      }
    }

    stepRates.push(round(stepDelivered / packets.length, 4));
    router.tick();
  }

  const recoverySteps = computeRecoverySteps(
    stepRates,
    config.faultInjectStep,
    config.recoveryThreshold,
    config.recoveryConsecutiveSteps
  );

  return {
    attempted,
    delivered,
    deliveryRate: round(attempted > 0 ? delivered / attempted : 0, 4),
    faultWindowDeliveryRate: round(faultAttempted > 0 ? faultDelivered / faultAttempted : 0, 4),
    meanHops: round(delivered > 0 ? hopSum / delivered : 0, 3),
    meanLatencyMs: round(delivered > 0 ? latencySum / delivered : 0, 3),
    recoverySteps,
    dropReasons: Object.fromEntries(
      Object.entries(dropReasons).sort((a, b) => a[0].localeCompare(b[0]))
    ),
  };
}

function summarizeRouter(matrix, key) {
  const rows = matrix.map((m) => m[key]);
  const n = rows.length;
  const meanDelivery = rows.reduce((acc, r) => acc + r.deliveryRate, 0) / n;
  const meanFaultDelivery = rows.reduce((acc, r) => acc + r.faultWindowDeliveryRate, 0) / n;
  const meanHops = rows.reduce((acc, r) => acc + r.meanHops, 0) / n;
  const meanLatencyMs = rows.reduce((acc, r) => acc + r.meanLatencyMs, 0) / n;
  const recovered = rows.filter((r) => r.recoverySteps !== null);
  const meanRecoverySteps =
    recovered.length > 0
      ? round(recovered.reduce((acc, r) => acc + r.recoverySteps, 0) / recovered.length, 3)
      : null;

  return {
    scenariosCompleted: n,
    scenariosRecovered: recovered.length,
    meanDeliveryRate: round(meanDelivery, 4),
    meanFaultWindowDeliveryRate: round(meanFaultDelivery, 4),
    meanHops: round(meanHops, 3),
    meanLatencyMs: round(meanLatencyMs, 3),
    meanRecoverySteps,
  };
}

/**
 * Runs the full deterministic benchmark suite.
 * @param {Partial<typeof DEFAULT_CONFIG>} [overrides]
 */
export function runBenchmark(overrides = {}) {
  const config = { ...DEFAULT_CONFIG, ...overrides };
  const matrix = [];

  for (let tIdx = 0; tIdx < TOPOLOGY_NAMES.length; tIdx++) {
    const topologyName = TOPOLOGY_NAMES[tIdx];
    const topology = buildTopology(topologyName);

    for (let sIdx = 0; sIdx < SCENARIO_NAMES.length; sIdx++) {
      const scenarioName = SCENARIO_NAMES[sIdx];
      // Exclude coordinator node 0 as an endpoint in SPOF scenario so both routers
      // are scored fairly only on traffic between surviving peer nodes.
      const excludeNode = scenarioName === "coordinator_loss_spof" ? topology.coordinatorId : null;
      const workload = generateWorkload(
        topology.nodeCount,
        config,
        tIdx * 1009 + sIdx * 97,
        excludeNode
      );

      const physarum = new PhysarumMesh(topology, {
        seed: (config.seed + tIdx * 31 + sIdx * 7) >>> 0,
      });
      const centralized = new CentralizedRouter(topology);

      const physarumResult = runRouterScenario(physarum, topology, scenarioName, workload, config);
      const centralizedResult = runRouterScenario(centralized, topology, scenarioName, workload, config);

      matrix.push({
        topology: topologyName,
        nodeCount: topology.nodeCount,
        edgeCount: topology.edges.length,
        scenario: scenarioName,
        physarum: physarumResult,
        centralized: centralizedResult,
        deltaDeliveryRate: round(physarumResult.deliveryRate - centralizedResult.deliveryRate, 4),
        deltaFaultWindowDeliveryRate: round(
          physarumResult.faultWindowDeliveryRate - centralizedResult.faultWindowDeliveryRate,
          4
        ),
      });
    }
  }

  const physarumSummary = summarizeRouter(matrix, "physarum");
  const centralizedSummary = summarizeRouter(matrix, "centralized");

  const core = {
    schemaVersion: SCHEMA_VERSION,
    benchmarkVersion: BENCHMARK_VERSION,
    commercialTag: {
      entity: "Brandon Ducar (Sole Proprietor)",
      pricing: null,
      authority_granted: false,
      self_certification_forbidden: true,
    },
    disclosure: "Simulation/benchmark only — not a physical hardware deployment or production network.",
    config,
    matrix,
    summary: {
      physarum: physarumSummary,
      centralized: centralizedSummary,
      deltaMeanDeliveryRate: round(
        physarumSummary.meanDeliveryRate - centralizedSummary.meanDeliveryRate,
        4
      ),
      deltaMeanFaultWindowDeliveryRate: round(
        physarumSummary.meanFaultWindowDeliveryRate -
          centralizedSummary.meanFaultWindowDeliveryRate,
        4
      ),
    },
  };

  const receiptSha256 = computeReceiptHash(core);

  return {
    ...core,
    receiptScope: "canonical_json(schemaVersion,benchmarkVersion,commercialTag,disclosure,config,matrix,summary)",
    receiptSha256,
  };
}

/**
 * Formats benchmark results into a crisp Markdown report.
 * @param {ReturnType<typeof runBenchmark>} result
 * @returns {string}
 */
export function formatMarkdownReport(result) {
  const lines = [
    "# DreamNet Living Mesh Lab — Benchmark Report",
    "",
    `> **Disclosure:** ${result.disclosure}`,
    "",
    `- **Seed:** \`${result.config.seed}\` (${result.config.totalSteps} steps x ${result.config.packetsPerStep} packets/step)`,
    `- **Fault Window:** inject step \`${result.config.faultInjectStep}\`, restore step \`${result.config.faultRestoreStep}\``,
    `- **SHA-256 Receipt:** \`${result.receiptSha256}\``,
    "",
    "## Aggregate Summary (3 Topologies x 2 Adversarial Scenarios)",
    "",
    "| Router | Mean Delivery | Fault-Window Delivery | Mean Hops | Mean Latency (ms) | Mean Recovery Steps |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    `| PhysarumMesh (adaptive, no SPOF) | ${(result.summary.physarum.meanDeliveryRate * 100).toFixed(2)}% | ${(result.summary.physarum.meanFaultWindowDeliveryRate * 100).toFixed(2)}% | ${result.summary.physarum.meanHops.toFixed(3)} | ${result.summary.physarum.meanLatencyMs.toFixed(3)} | ${result.summary.physarum.meanRecoverySteps ?? "N/A"} |`,
    `| CentralizedRouter (Dijkstra baseline) | ${(result.summary.centralized.meanDeliveryRate * 100).toFixed(2)}% | ${(result.summary.centralized.meanFaultWindowDeliveryRate * 100).toFixed(2)}% | ${result.summary.centralized.meanHops.toFixed(3)} | ${result.summary.centralized.meanLatencyMs.toFixed(3)} | ${result.summary.centralized.meanRecoverySteps ?? "N/A"} |`,
    "",
    "## Per-Scenario Matrix",
    "",
    "| Topology | Scenario | Physarum Delivery | Centralized Delivery | Fault-Window Δ | Physarum Hops | Centralized Hops | Recovery (P / C steps) |",
    "| --- | --- | ---: | ---: | ---: | ---: | ---: | :---: |",
  ];

  for (const row of result.matrix) {
    const pRec = row.physarum.recoverySteps === null ? "N/A" : String(row.physarum.recoverySteps);
    const cRec = row.centralized.recoverySteps === null ? "N/A" : String(row.centralized.recoverySteps);
    const deltaPct = `${row.deltaFaultWindowDeliveryRate >= 0 ? "+" : ""}${(row.deltaFaultWindowDeliveryRate * 100).toFixed(2)}pp`;
    lines.push(
      `| \`${row.topology}\` | \`${row.scenario}\` | ${(row.physarum.deliveryRate * 100).toFixed(2)}% | ${(row.centralized.deliveryRate * 100).toFixed(2)}% | ${deltaPct} | ${row.physarum.meanHops.toFixed(3)} | ${row.centralized.meanHops.toFixed(3)} | ${pRec} / ${cRec} |`
    );
  }

  lines.push(
    "",
    "## Commercial Tag (19:05Z)",
    "",
    `- \`entity: ${result.commercialTag.entity}\``,
    `- \`pricing: ${result.commercialTag.pricing}\``,
    `- \`authority_granted: ${result.commercialTag.authority_granted}\``,
    `- \`self_certification_forbidden: ${result.commercialTag.self_certification_forbidden}\``,
    ""
  );

  return lines.join("\n");
}

function main() {
  const __filename = fileURLToPath(import.meta.url);
  const __dirname = path.dirname(__filename);
  const rootDir = path.resolve(__dirname, "..");
  const outDir = path.join(rootDir, "benchmarks");
  mkdirSync(outDir, { recursive: true });

  const result = runBenchmark();
  const report = formatMarkdownReport(result);

  const jsonPath = path.join(outDir, "latest-results.json");
  const mdPath = path.join(outDir, "latest-report.md");

  writeFileSync(jsonPath, JSON.stringify(result, null, 2) + "\n", "utf8");
  writeFileSync(mdPath, report, "utf8");

  console.log(report);
  console.log(`Wrote ${jsonPath}`);
  console.log(`Wrote ${mdPath}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
