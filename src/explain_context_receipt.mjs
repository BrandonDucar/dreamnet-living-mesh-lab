/**
 * Astra-inspired EXPLAIN ANALYZE budgeted context receipt module.
 * Provides deterministic stable serialization, priority & budget context packing,
 * overflow handling, and SHA-256 verification.
 *
 * Offline heuristic budget trace, not an LLM tokenizer.
 */

import { createHash } from "node:crypto";

/**
 * Recursively serializes a value into a deterministic JSON string with sorted keys.
 * Never uses array replacer.
 * @param {unknown} value
 * @returns {string}
 */
export function stableStringify(value) {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return "[" + value.map(stableStringify).join(",") + "]";
  }
  const keys = Object.keys(value).sort();
  const entries = [];
  for (const k of keys) {
    const v = value[k];
    if (v !== undefined && typeof v !== "function") {
      entries.push(JSON.stringify(k) + ":" + stableStringify(v));
    }
  }
  return "{" + entries.join(",") + "}";
}

/**
 * Computes SHA-256 hex digest of an object using stableStringify.
 * @param {object} payload
 * @returns {string}
 */
export function computeReceiptHash(payload) {
  return createHash("sha256").update(stableStringify(payload), "utf8").digest("hex");
}

/**
 * Assembles a budgeted explain context receipt from candidates.
 * @param {Array<{ id: string, text: string, priority?: number, source?: string, required?: boolean }>} candidates
 * @param {Object} options
 * @param {number} options.budgetChars
 * @param {number} [options.minPriority=0]
 * @param {number} [options.timestamp]
 * @returns {Object} receipt
 */
export function assembleExplainContext(candidates, { budgetChars, minPriority = 0, timestamp = Date.now() } = {}) {
  if (typeof budgetChars !== "number" || !Number.isInteger(budgetChars) || budgetChars < 0) {
    throw new Error(`Invalid budgetChars: expected non-negative integer, got ${budgetChars}`);
  }

  const rawList = Array.isArray(candidates) ? candidates : [];

  // Normalize candidates
  const normalized = rawList.map((c) => ({
    id: String(c.id ?? ""),
    text: String(c.text ?? ""),
    priority: Number(c.priority ?? 0),
    source: String(c.source ?? "unknown"),
    required: Boolean(c.required),
  }));

  const included = [];
  const dropped = [];

  // Separate required and optional candidates
  const requiredCandidates = normalized.filter((c) => c.required);
  const optionalCandidates = normalized.filter((c) => !c.required && c.priority >= minPriority);
  const belowMinPriority = normalized.filter((c) => !c.required && c.priority < minPriority);

  // Add belowMinPriority to dropped immediately
  dropped.push(...belowMinPriority);

  // Sort required: priority desc, id asc
  requiredCandidates.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.id.localeCompare(b.id);
  });

  // Sort optional: priority desc, id asc
  optionalCandidates.sort((a, b) => {
    if (b.priority !== a.priority) return b.priority - a.priority;
    return a.id.localeCompare(b.id);
  });

  let currentChars = 0;
  let overflowRequired = false;

  // Process required items first
  for (const item of requiredCandidates) {
    const itemLen = item.text.length;
    included.push(item);
    currentChars += itemLen;
  }

  // Check if required items alone exceed budgetChars
  if (currentChars > budgetChars) {
    overflowRequired = true;
  }

  // Process optional items if no required overflow and budget permits
  if (!overflowRequired) {
    for (const item of optionalCandidates) {
      const itemLen = item.text.length;
      if (currentChars + itemLen <= budgetChars) {
        included.push(item);
        currentChars += itemLen;
      } else {
        dropped.push(item);
      }
    }
  } else {
    // If required overflowed, all optional items are dropped
    dropped.push(...optionalCandidates);
  }

  const stats = {
    budget_chars: budgetChars,
    used_chars: currentChars,
    dropped_count: dropped.length,
    overflow_required: overflowRequired,
  };

  const core = {
    receipt_version: "dreamnet.explain_context.v1",
    included,
    dropped,
    stats,
    disclaimer: "Offline heuristic budget trace, not an LLM tokenizer.",
    timestamp,
  };

  const sha256 = computeReceiptHash(core);

  return {
    ...core,
    sha256,
  };
}

/**
 * Verifies an explain context receipt's SHA-256 integrity.
 * @param {Object} receipt
 * @returns {{ valid: boolean, expected: string|null, actual: string|null }}
 */
export function verifyExplainReceipt(receipt) {
  if (!receipt || typeof receipt !== "object" || typeof receipt.sha256 !== "string") {
    return {
      valid: false,
      expected: null,
      actual: receipt?.sha256 ?? null,
    };
  }

  const { sha256: actual, ...core } = receipt;
  const expected = computeReceiptHash(core);

  return {
    valid: actual === expected,
    expected,
    actual,
  };
}
