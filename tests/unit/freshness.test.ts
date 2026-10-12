import { test } from "node:test";
import assert from "node:assert/strict";
import { createFreshnessGate } from "../../src/lib/freshness.ts";

test("an older response arriving late is discarded", () => {
  const gate = createFreshnessGate();
  const first = gate.begin();
  const second = gate.begin();
  assert.equal(gate.tryApply(second), true);
  assert.equal(gate.tryApply(first), false);
});

test("a read that started before a local write cannot overwrite it", () => {
  const gate = createFreshnessGate();
  const inFlight = gate.begin();
  gate.markLocalWrite(); // e.g. buy-in RPC result applied
  assert.equal(gate.tryApply(inFlight), false);
  const fresh = gate.begin();
  assert.equal(gate.tryApply(fresh), true);
});

test("the same response is never applied twice", () => {
  const gate = createFreshnessGate();
  const token = gate.begin();
  assert.equal(gate.tryApply(token), true);
  assert.equal(gate.tryApply(token), false);
});
