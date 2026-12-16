import test from "node:test";
import assert from "node:assert/strict";
import { playerStats, monthOf } from "../../src/lib/player-stats.ts";

function game(
  ended_at: string,
  buy_in_amount: number,
  total_buy_ins: number,
  final_chips: number | null,
  status = "ended",
) {
  return {
    session_id: "test",
    sessions: { name: null, ended_at, buy_in_amount, status },
    players: { name: "Sam", total_buy_ins, final_chips },
  };
}

test("weighted buy-ins, session cost, and ROI count rebuys and zero cash-outs", () => {
  const stats = playerStats([
    game("2026-01-01", 500, 2, 1600),
    game("2026-01-15", 200, 1, 0),
    game("2026-01-16", 500, 2, null),
    game("2026-01-17", 500, 2, 2000, "active"),
  ]);
  assert.equal(stats.biggestWin, 600);
  assert.equal(stats.averageBuyIn, 400);
  assert.equal(stats.averagePerGame, 600);
  assert.equal(stats.net, 400);
  assert.equal(stats.roi, 100 / 3);
  assert.deepEqual(stats.months.get("2026-01"), { net: 400, count: 2 });
});

test("India time rollover, negative months and no wins", () => {
  assert.equal(monthOf("2025-12-31T18:29:59Z"), "2025-12");
  assert.equal(monthOf("2025-12-31T18:30:00Z"), "2026-01");
  const stats = playerStats([game("2026-01-01", 100, 1, 0), game("2025-01-01", 500, 1, 500)]);
  assert.deepEqual(stats.months.get("2026-01"), { net: -100, count: 1 });
  assert.deepEqual(stats.months.get("2025-01"), { net: 0, count: 1 });
  assert.equal(stats.biggestWin, null);
  assert.equal(playerStats([]).roi, null);
  assert.equal(playerStats([]).averageBuyIn, null);
});
