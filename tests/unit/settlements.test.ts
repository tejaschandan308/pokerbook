import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSettlements, computeSettlements, type PlayerInput } from "../../src/lib/settlements.ts";

function p(playerId: string, netPnL: number, name = playerId): PlayerInput {
  return { playerId, name, netPnL };
}

test("balanced table settles with ID-based, positive whole-rupee payments", () => {
  const players = [p("a", 1100), p("b", -500), p("c", 400), p("d", 400), p("e", -900), p("f", -500)];
  const settlements = computeSettlements(players);
  assert.deepEqual(checkSettlements(players, settlements), []);
  assert.ok(settlements.length <= players.length - 1);
  for (const s of settlements) {
    assert.ok(Number.isInteger(s.amount) && s.amount > 0);
    assert.notEqual(s.fromPlayerId, s.toPlayerId);
  }
});

test("all-even table produces no payments", () => {
  const players = [p("a", 0), p("b", 0), p("c", 0)];
  assert.deepEqual(computeSettlements(players), []);
});

test("unbalanced or fractional input is refused rather than settled", () => {
  assert.throws(() => computeSettlements([p("a", 500), p("b", -400)]), RangeError);
  assert.throws(() => computeSettlements([p("a", 0.5), p("b", -0.5)]), RangeError);
  assert.throws(() => computeSettlements([p("a", 100), p("a", -100)]), RangeError);
});

test("players with identical names settle by ID", () => {
  const players = [p("id-1", 700, "Aman"), p("id-2", -700, "Aman"), p("id-3", 300, "aman"), p("id-4", -300, "Bina")];
  const settlements = computeSettlements(players);
  assert.deepEqual(checkSettlements(players, settlements), []);
  const ids = new Set(settlements.flatMap((s) => [s.fromPlayerId, s.toPlayerId]));
  assert.deepEqual([...ids].sort(), ["id-1", "id-2", "id-3", "id-4"]);
  // Aman (id-2) must pay Aman (id-1), not themselves.
  assert.ok(settlements.some((s) => s.fromPlayerId === "id-2" && s.toPlayerId === "id-1"));
});

test("checkSettlements catches broken plans", () => {
  const players = [p("a", 500), p("b", -500)];
  assert.notDeepEqual(checkSettlements(players, []), []);
  assert.notDeepEqual(
    checkSettlements(players, [{ fromPlayerId: "b", fromName: "b", toPlayerId: "a", toName: "a", amount: 400 }]),
    [],
  );
  assert.notDeepEqual(
    checkSettlements(players, [{ fromPlayerId: "b", fromName: "b", toPlayerId: "a", toName: "a", amount: 500.5 }]),
    [],
  );
});

test("conservation holds across many synthetic balanced tables", () => {
  // Deterministic PRNG so failures are reproducible.
  let seed = 20261011;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return seed / 2 ** 31;
  };

  for (let table = 0; table < 500; table++) {
    const size = 2 + Math.floor(rand() * 9); // 2..10 players
    const buyIn = [100, 200, 500, 1000][Math.floor(rand() * 4)];
    const buyIns = Array.from({ length: size }, () => 1 + Math.floor(rand() * 5));
    const bank = buyIns.reduce((a, b) => a + b, 0) * buyIn;
    // Random split of the bank into whole-rupee chip counts.
    const cuts = Array.from({ length: size - 1 }, () => Math.floor(rand() * (bank + 1))).sort((a, b) => a - b);
    const chips = [...cuts, bank].map((c, i) => c - (i === 0 ? 0 : cuts[i - 1]));
    const players = buyIns.map((n, i) => p(`p${table}-${i}`, chips[i] - n * buyIn, i % 3 === 0 ? "Same Name" : `P${i}`));

    const settlements = computeSettlements(players);
    assert.deepEqual(checkSettlements(players, settlements), [], `table ${table}`);
    const nonZero = players.filter((x) => x.netPnL !== 0).length;
    assert.ok(settlements.length <= Math.max(0, nonZero - 1), `table ${table} used ${settlements.length} payments`);
  }
});

test("output is deterministic regardless of input order", () => {
  const players = [p("a", 300), p("b", 300), p("c", -300), p("d", -300)];
  const forward = computeSettlements(players);
  const reversed = computeSettlements([...players].reverse());
  assert.deepEqual(forward, reversed);
});
