import test from "node:test";
import assert from "node:assert";
import {
  stableStringify,
  assembleExplainContext,
  verifyExplainReceipt,
} from "../src/explain_context_receipt.mjs";

test("1. priority ordering: optional items with higher priority are included before lower priority", () => {
  const candidates = [
    { id: "low", text: "Low priority text", priority: 1 },
    { id: "high", text: "High priority text", priority: 10 },
    { id: "med", text: "Medium priority text", priority: 5 },
  ];
  const receipt = assembleExplainContext(candidates, { budgetChars: 40 });
  assert.strictEqual(receipt.included.length, 2);
  assert.strictEqual(receipt.included[0].id, "high");
  assert.strictEqual(receipt.included[1].id, "med");
  assert.strictEqual(receipt.dropped[0].id, "low");
});

test("2. budget cutoff: items exceeding budgetChars are dropped", () => {
  const candidates = [
    { id: "a", text: "1234567890", priority: 10 },
    { id: "b", text: "1234567890", priority: 5 },
  ];
  const receipt = assembleExplainContext(candidates, { budgetChars: 15 });
  assert.strictEqual(receipt.included.length, 1);
  assert.strictEqual(receipt.included[0].id, "a");
  assert.strictEqual(receipt.dropped.length, 1);
  assert.strictEqual(receipt.dropped[0].id, "b");
  assert.strictEqual(receipt.stats.used_chars, 10);
});

test("3. required-item priority: required: true items are included first regardless of order", () => {
  const candidates = [
    { id: "opt1", text: "Optional", priority: 100, required: false },
    { id: "req1", text: "Required", priority: 1, required: true },
  ];
  const receipt = assembleExplainContext(candidates, { budgetChars: 20 });
  assert.strictEqual(receipt.included.length, 2);
  const reqIncluded = receipt.included.find((c) => c.id === "req1");
  assert.ok(reqIncluded);
  assert.strictEqual(receipt.stats.overflow_required, false);
});

test("4. BUDGET_OVERFLOW_REQUIRED fail-loud flag: required items exceeding budgetChars flag overflow_required: true", () => {
  const candidates = [
    { id: "req-huge", text: "This is a very long required text that exceeds budget.", priority: 10, required: true },
    { id: "opt-small", text: "Small", priority: 5, required: false },
  ];
  const receipt = assembleExplainContext(candidates, { budgetChars: 20 });
  assert.strictEqual(receipt.stats.overflow_required, true);
  assert.strictEqual(receipt.included.length, 1);
  assert.strictEqual(receipt.included[0].id, "req-huge");
  assert.strictEqual(receipt.dropped.length, 1);
  assert.strictEqual(receipt.dropped[0].id, "opt-small");
});

test("5. deterministic SHA-256: identical inputs produce identical sha256 hashes", () => {
  const candidates = [
    { id: "c1", text: "Deterministic test data", priority: 5, required: false },
    { id: "c2", text: "Core fact", priority: 10, required: true },
  ];
  const r1 = assembleExplainContext(candidates, { budgetChars: 100, timestamp: 1700000000000 });
  const r2 = assembleExplainContext(candidates, { budgetChars: 100, timestamp: 1700000000000 });
  assert.strictEqual(r1.sha256, r2.sha256);
  
  const verification = verifyExplainReceipt(r1);
  assert.strictEqual(verification.valid, true);
  assert.strictEqual(verification.expected, r1.sha256);
});

test("6. nested mutation breaks verifyExplainReceipt", () => {
  const candidates = [
    { id: "c1", text: "Data", priority: 5, required: false },
  ];
  const receipt = assembleExplainContext(candidates, { budgetChars: 50 });
  assert.strictEqual(verifyExplainReceipt(receipt).valid, true);

  const tampered = JSON.parse(JSON.stringify(receipt));
  tampered.included[0].text = "Tampered Data";
  const v = verifyExplainReceipt(tampered);
  assert.strictEqual(v.valid, false);
  assert.notStrictEqual(v.expected, v.actual);
});

test("7. negative budget throw: passing negative or non-integer budgetChars throws an error", () => {
  const candidates = [{ id: "c1", text: "Test", priority: 1 }];
  assert.throws(() => {
    assembleExplainContext(candidates, { budgetChars: -10 });
  }, /Invalid budgetChars/);

  assert.throws(() => {
    assembleExplainContext(candidates, { budgetChars: 10.5 });
  }, /Invalid budgetChars/);

  assert.throws(() => {
    assembleExplainContext(candidates, { budgetChars: "100" });
  }, /Invalid budgetChars/);
});

test("8. minPriority filter: optional items below minPriority are dropped", () => {
  const candidates = [
    { id: "p1", text: "Below min", priority: 2, required: false },
    { id: "p2", text: "Above min", priority: 8, required: false },
    { id: "p3", text: "Low req", priority: 1, required: true },
  ];
  const receipt = assembleExplainContext(candidates, { budgetChars: 100, minPriority: 5 });
  const ids = receipt.included.map((c) => c.id);
  assert.ok(ids.includes("p2"));
  assert.ok(ids.includes("p3"));
  assert.ok(!ids.includes("p1"));
  
  const droppedIds = receipt.dropped.map((c) => c.id);
  assert.ok(droppedIds.includes("p1"));
});

test("stableStringify handles nested objects and keys order deterministically", () => {
  const obj1 = { b: 2, a: { d: 4, c: 3 }, arr: [2, 1] };
  const obj2 = { a: { c: 3, d: 4 }, arr: [2, 1], b: 2 };
  assert.strictEqual(stableStringify(obj1), stableStringify(obj2));
});
