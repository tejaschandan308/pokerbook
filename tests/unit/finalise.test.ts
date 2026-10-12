import { test } from "node:test";
import assert from "node:assert/strict";
import { finaliseCounts, type FinalCount, type FinaliseApi, type ServerPlayer } from "../../src/lib/finalise.ts";

const ENDED_AT = "2026-10-10T18:45:00.000Z";

// In-memory server. finalizeAtomic mirrors the checks in
// supabase/pending/20261011000000_finalize_session_with_pin.sql. `beforeSave`
// runs after the client's revalidation read and immediately before the save
// request is handled — the window where another device's buy-in can land.
function fakeServer({ atomic = true, players }: { atomic?: boolean; players?: ServerPlayer[] } = {}) {
  const state = {
    status: "active",
    endedAt: null as string | null,
    buyInAmount: 500,
    players:
      players ??
      ([
        { id: "a", name: "Aman", total_buy_ins: 2, final_chips: null },
        { id: "b", name: "Bina", total_buy_ins: 1, final_chips: null },
        { id: "c", name: "Chirag", total_buy_ins: 1, final_chips: null },
      ] as ServerPlayer[]),
  };
  const control = {
    atomic,
    pinWrong: false,
    failLoad: 0,
    /** fail the next N loads that happen after a successful save */
    failLoadAfterSave: 0,
    failSave: 0,
    /** commit, then lose the response (client sees an error) */
    loseResponse: 0,
    beforeSave: null as null | (() => void),
    saveCalls: 0,
    writes: 0,
    saved: false,
  };
  const clone = () => ({ status: state.status, buyInAmount: state.buyInAmount, players: state.players.map((p) => ({ ...p })) });
  const raise = (message: string) => ({ ok: false as const, unavailable: false, error: { message } });

  const api: FinaliseApi = {
    async loadState() {
      if (control.failLoad > 0) {
        control.failLoad--;
        throw new Error("offline");
      }
      if (control.saved && control.failLoadAfterSave > 0) {
        control.failLoadAfterSave--;
        throw new Error("offline");
      }
      return clone();
    },
    async finalizeAtomic(counts) {
      control.saveCalls++;
      const hook = control.beforeSave;
      control.beforeSave = null;
      hook?.();
      if (!control.atomic) return { ok: false, unavailable: true, error: { code: "PGRST202" } };
      if (control.failSave > 0) {
        control.failSave--;
        return raise("connection reset");
      }
      if (control.pinWrong) return raise("invalid pin");
      if (counts.length !== state.players.length || state.players.some((p) => !counts.some((c) => c.id === p.id))) {
        return raise("players changed");
      }
      if (state.players.some((p) => counts.find((c) => c.id === p.id)!.buyIns !== p.total_buy_ins)) return raise("buy-ins changed");
      if (counts.some((c) => !Number.isInteger(c.finalChips) || c.finalChips < 0)) return raise("invalid chips");
      const bank = state.players.reduce((s, p) => s + p.total_buy_ins, 0) * state.buyInAmount;
      if (counts.reduce((s, c) => s + c.finalChips, 0) !== bank) return raise("counts do not match bank");
      for (const p of state.players) p.final_chips = counts.find((c) => c.id === p.id)!.finalChips;
      if (state.status !== "ended") {
        state.status = "ended";
        state.endedAt = ENDED_AT;
      }
      control.writes++;
      control.saved = true;
      if (control.loseResponse > 0) {
        control.loseResponse--;
        return raise("network error");
      }
      return { ok: true };
    },
    isInvalidPin: (e) => typeof e === "object" && e !== null && (e as { message?: string }).message === "invalid pin",
  };
  return { state, control, api };
}

const counts: FinalCount[] = [
  { id: "a", name: "Aman", buyIns: 2, finalChips: 1200 },
  { id: "b", name: "Bina", buyIns: 1, finalChips: 300 },
  { id: "c", name: "Chirag", buyIns: 1, finalChips: 500 },
];

/* ─── Regression: a buy-in landing between revalidation and save ───────── */

function twoPlayerTable(atomic: boolean) {
  // Two players with one ₹500 buy-in each; the final counts total ₹1,000.
  const server = fakeServer({
    atomic,
    players: [
      { id: "a", name: "Aman", total_buy_ins: 1, final_chips: null },
      { id: "b", name: "Bina", total_buy_ins: 1, final_chips: null },
    ],
  });
  const stale: FinalCount[] = [
    { id: "a", name: "Aman", buyIns: 1, finalChips: 600 },
    { id: "b", name: "Bina", buyIns: 1, finalChips: 400 },
  ];
  // Revalidation has already passed when another device adds Aman's second buy-in.
  server.control.beforeSave = () => {
    server.state.players[0].total_buy_ins = 2;
  };
  return { ...server, stale };
}

test("race, atomic RPC installed: the late buy-in is kept and the stale counts are refused", async () => {
  const { state, control, api, stale } = twoPlayerTable(true);
  const result = await finaliseCounts(stale, api);

  assert.equal(result.ok, false);
  assert.ok(!result.ok && result.stage === "conflict", "reported as a table change, not success");
  assert.ok(!result.ok && result.latest?.players[0].total_buy_ins === 2, "fresh numbers are returned for the UI");
  assert.equal(state.players[0].total_buy_ins, 2, "the successful buy-in is still stored");
  assert.equal(state.status, "active", "the session is not ended");
  assert.deepEqual(state.players.map((p) => p.final_chips), [null, null], "no final chips written");
  assert.equal(control.writes, 0);

  // After the screen refreshes, the host recounts against the new bank and saves.
  const recount: FinalCount[] = [
    { id: "a", name: "Aman", buyIns: 2, finalChips: 1100 },
    { id: "b", name: "Bina", buyIns: 1, finalChips: 400 },
  ];
  const retried = await finaliseCounts(recount, api);
  assert.deepEqual(retried, { ok: true, endedNow: true });
  assert.equal(state.players[0].total_buy_ins, 2);
  assert.equal(state.status, "ended");
});

test("race, atomic RPC missing: nothing is written, the buy-in is kept and the session stays open", async () => {
  const { state, control, api, stale } = twoPlayerTable(false);
  const result = await finaliseCounts(stale, api);

  assert.deepEqual(result, { ok: false, stage: "unavailable", invalidPin: false });
  assert.equal(state.players[0].total_buy_ins, 2, "the successful buy-in is still stored");
  assert.equal(state.status, "active");
  assert.deepEqual(state.players.map((p) => p.final_chips), [null, null]);
  assert.equal(control.writes, 0);
  assert.equal(control.saveCalls, 1, "the only request is the atomic attempt; there is no per-player fallback");
});

test("atomic RPC missing refuses every save, even with nothing racing", async () => {
  const { state, control, api } = fakeServer({ atomic: false });
  const result = await finaliseCounts(counts, api);
  assert.ok(!result.ok && result.stage === "unavailable");
  assert.equal(state.status, "active");
  assert.equal(control.writes, 0);
  // Retrying keeps failing safely until the RPC exists, then succeeds.
  assert.ok(!(await finaliseCounts(counts, api)).ok);
  control.atomic = true;
  assert.deepEqual(await finaliseCounts(counts, api), { ok: true, endedNow: true });
});

/* ─── Normal behaviour ─────────────────────────────────────────────────── */

test("happy path saves every count and ends the session in one call", async () => {
  const { state, control, api } = fakeServer();
  const result = await finaliseCounts(counts, api);
  assert.deepEqual(result, { ok: true, endedNow: true });
  assert.equal(state.status, "ended");
  assert.deepEqual(state.players.map((p) => p.final_chips), [1200, 300, 500]);
  assert.deepEqual(state.players.map((p) => p.total_buy_ins), [2, 1, 1]);
  assert.equal(control.saveCalls, 1);
});

test("a failed save writes nothing, keeps the session open, and retry finishes", async () => {
  const { state, control, api } = fakeServer();
  control.failSave = 1;
  const failed = await finaliseCounts(counts, api);
  assert.ok(!failed.ok && failed.stage === "save" && !failed.invalidPin);
  assert.equal(state.status, "active");
  assert.deepEqual(state.players.map((p) => p.final_chips), [null, null, null]);

  const retried = await finaliseCounts(counts, api);
  assert.equal(retried.ok, true);
  assert.equal(state.status, "ended");
});

test("a lost response after commit is retried safely and keeps the first end time", async () => {
  const { state, control, api } = fakeServer();
  control.loseResponse = 1;
  const failed = await finaliseCounts(counts, api);
  assert.ok(!failed.ok && failed.stage === "save");
  assert.equal(state.endedAt, ENDED_AT);
  state.endedAt = "sentinel"; // any later write to ended_at would replace this
  const retried = await finaliseCounts(counts, api);
  assert.deepEqual(retried, { ok: true, endedNow: false });
  assert.equal(state.endedAt, "sentinel");
});

test("if the result can't be confirmed it says so, and retry confirms", async () => {
  const { control, api } = fakeServer();
  control.failLoadAfterSave = 1;
  const failed = await finaliseCounts(counts, api);
  assert.ok(!failed.ok && failed.stage === "verify");
  assert.equal((await finaliseCounts(counts, api)).ok, true);
});

test("buy-ins already changed at revalidation are reported without a save request", async () => {
  const { state, control, api } = fakeServer();
  state.players[1].total_buy_ins = 2;
  const result = await finaliseCounts(counts, api);
  assert.ok(!result.ok && result.stage === "conflict" && result.latest?.players[1].total_buy_ins === 2);
  assert.equal(control.saveCalls, 0);
});

test("a player added elsewhere is detected", async () => {
  const { state, api } = fakeServer();
  state.players.push({ id: "d", name: "Dev", total_buy_ins: 1, final_chips: null });
  const result = await finaliseCounts(counts, api);
  assert.ok(!result.ok && result.stage === "conflict");
});

test("counts that don't match the bank are never sent", async () => {
  const { control, api } = fakeServer();
  const off = counts.map((c, i) => (i === 0 ? { ...c, finalChips: c.finalChips - 100 } : c));
  const result = await finaliseCounts(off, api);
  assert.ok(!result.ok && result.stage === "unbalanced");
  assert.equal(control.saveCalls, 0);
});

test("non-whole, negative or out-of-range counts are refused before any request", async () => {
  for (const bad of [-500, 12.5, Number.NaN, 1_000_000_000]) {
    const { control, api } = fakeServer();
    const off = counts.map((c, i) => (i === 0 ? { ...c, finalChips: bad } : c));
    const result = await finaliseCounts(off, api);
    assert.ok(!result.ok && result.stage === "invalid", String(bad));
    assert.equal(control.saveCalls, 0);
  }
});

test("being offline before saving is reported without writes", async () => {
  const { control, api } = fakeServer();
  control.failLoad = 1;
  const result = await finaliseCounts(counts, api);
  assert.ok(!result.ok && result.stage === "revalidate");
  assert.equal(control.saveCalls, 0);
});

test("an invalid PIN is surfaced so the UI can drop to view-only", async () => {
  const { control, api } = fakeServer();
  control.pinWrong = true;
  const result = await finaliseCounts(counts, api);
  assert.ok(!result.ok && result.invalidPin);
});

test("editing an already-ended session keeps its end time", async () => {
  const { state, api } = fakeServer();
  state.status = "ended";
  state.endedAt = ENDED_AT;
  state.players.forEach((p) => (p.final_chips = 0));
  const result = await finaliseCounts(counts, api);
  assert.deepEqual(result, { ok: true, endedNow: false });
  assert.equal(state.endedAt, ENDED_AT);
  assert.deepEqual(state.players.map((p) => p.final_chips), [1200, 300, 500]);
});
