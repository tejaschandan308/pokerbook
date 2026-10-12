import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_CHIP_VALUE,
  classifyChipInput,
  parseChipValue,
  planEqualCorrection,
  summarizeCounts,
} from "../../src/lib/final-count.ts";

const rows = (chips: string[], buyIns = chips.map(() => 1)) =>
  chips.map((c, i) => ({ id: `p${i}`, name: `P${i}`, buyIns: buyIns[i], finalChips: c }));

// Regression: these used to be rewritten (digits kept, the rest stripped) and
// then saved as a different number: -500→500, 12.50→1250, 1e3→13, 1000000000→100000000.
test("malformed chip text is invalid, never rewritten into another number", () => {
  assert.deepEqual(classifyChipInput("-500"), { status: "invalid", reason: "format" });
  assert.deepEqual(classifyChipInput("12.50"), { status: "invalid", reason: "format" });
  assert.deepEqual(classifyChipInput("1e3"), { status: "invalid", reason: "format" });
  assert.deepEqual(classifyChipInput("1000000000"), { status: "invalid", reason: "too-large" });
  for (const raw of ["-500", "12.50", "1e3", "1000000000", "+500", "1,000", "5 00", "₹500", "５００", "0x10", "Infinity"]) {
    assert.equal(parseChipValue(raw), null, raw);
  }
});

test("whole non-negative rupees up to the limit are valid; zero is a real count", () => {
  assert.deepEqual(classifyChipInput("0"), { status: "valid", value: 0 });
  assert.deepEqual(classifyChipInput("700"), { status: "valid", value: 700 });
  assert.deepEqual(classifyChipInput(" 700 "), { status: "valid", value: 700 });
  assert.deepEqual(classifyChipInput("0500"), { status: "valid", value: 500 });
  assert.deepEqual(classifyChipInput(String(MAX_CHIP_VALUE)), { status: "valid", value: 999_999_999 });
});

test("blank is missing, not invalid and not zero", () => {
  assert.deepEqual(classifyChipInput(""), { status: "blank" });
  assert.deepEqual(classifyChipInput("   "), { status: "blank" });
  const s = summarizeCounts(rows(["1000", ""]), 500);
  assert.deepEqual(s.missingNames, ["P1"]);
  assert.deepEqual(s.invalidNames, []);
  assert.equal(s.delta, null);
});

test("each regression example blocks the total and the even split", () => {
  // Bank is 2 x 500 = 1000. With digit stripping, the first and third pairs looked balanced.
  const cases: [string, string][] = [
    ["500", "-500"], // was 500 + 500
    ["988", "12.50"], // was 988 + 1250
    ["987", "1e3"], // was 987 + 13
    ["0", "1000000000"], // was 0 + 100000000
  ];
  for (const [a, b] of cases) {
    const s = summarizeCounts(rows([a, b]), 500);
    assert.equal(s.delta, null, `${a}, ${b}`);
    assert.equal(s.totalChips, null);
    assert.ok(s.invalidNames.includes("P1"));
    const plan = planEqualCorrection(rows([a, b]), 1000);
    assert.equal(!plan.ok && plan.reason, "incomplete", "even split is not offered");
  }
});

test("invalid text replaces an earlier valid value; correcting it restores the total", () => {
  const valid = summarizeCounts(rows(["500", "500"]), 500);
  assert.equal(valid.delta, 0);
  const edited = summarizeCounts(rows(["500", "500.0"]), 500);
  assert.equal(edited.delta, null, "the old valid 500 must not stay eligible behind the invalid text");
  assert.deepEqual(edited.invalidNames, ["P1"]);
  const fixed = summarizeCounts(rows(["500", "500"]), 500);
  assert.equal(fixed.delta, 0);
  assert.deepEqual(fixed.invalidNames, []);
});

test("balanced table has zero delta", () => {
  const s = summarizeCounts(rows(["600", "400"]), 500);
  assert.equal(s.tableBank, 1000);
  assert.equal(s.totalChips, 1000);
  assert.equal(s.delta, 0);
});

test("all-even table is balanced", () => {
  const s = summarizeCounts(rows(["500", "500", "500"]), 500);
  assert.equal(s.delta, 0);
});

test("missing counts block the total and name who is missing", () => {
  const s = summarizeCounts(rows(["600", "", "100"]), 500);
  assert.equal(s.delta, null);
  assert.equal(s.totalChips, null);
  assert.deepEqual(s.missingNames, ["P1"]);
});

test("mismatch reports signed delta", () => {
  assert.equal(summarizeCounts(rows(["600", "300"]), 500).delta, -100);
  assert.equal(summarizeCounts(rows(["700", "400"]), 500).delta, 100);
});

test("equal correction spreads whole rupees and balances exactly", () => {
  const plan = planEqualCorrection(rows(["700", "400", "400"]), 1400); // over by 100
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  assert.deepEqual(plan.adjustments.map((a) => a.change), [-34, -33, -33]);
  assert.equal(plan.adjustments.reduce((s, a) => s + a.to, 0), 1400);
});

test("correction that would make a count negative is refused, not clamped", () => {
  // Over by 300 across 3 players means -100 each, but P1 only has 50.
  const plan = planEqualCorrection(rows(["1150", "50", "1100"]), 2000);
  assert.equal(plan.ok, false);
  if (plan.ok) return;
  assert.equal(plan.reason, "negative");
  assert.ok(plan.reason === "negative" && plan.blockedNames.includes("P1"));
});

test("correction is not offered for balanced, incomplete or large mismatches", () => {
  const balanced = planEqualCorrection(rows(["500", "500"]), 1000);
  assert.equal(!balanced.ok && balanced.reason, "balanced");
  const incomplete = planEqualCorrection(rows(["500", ""]), 1000);
  assert.equal(!incomplete.ok && incomplete.reason, "incomplete");
  const large = planEqualCorrection(rows(["1600", "0"]), 1000);
  assert.equal(!large.ok && large.reason, "too-large");
});

test("after applying a plan the recalculated delta is zero", () => {
  const start = rows(["2400", "0", "1400", "900", "1100", "500"], [3, 1, 2, 1, 4, 2]);
  const before = summarizeCounts(start, 500);
  assert.equal(before.delta, -200);
  const plan = planEqualCorrection(start, before.tableBank);
  assert.equal(plan.ok, true);
  if (!plan.ok) return;
  const applied = start.map((r, i) => ({ ...r, finalChips: String(plan.adjustments[i].to) }));
  assert.equal(summarizeCounts(applied, 500).delta, 0);
});
