// Saves final counts and closes the table, reporting exactly how far it got.
//
// Requires the `finalize_session_with_pin` RPC (supabase/pending/), which
// checks buy-ins and writes every count plus the end-of-session update in one
// transaction. There is deliberately no client-side fallback: saving players
// one at a time with `update_player_with_pin` also rewrites `total_buy_ins`,
// so a buy-in added on another device between our revalidation and that write
// would be silently erased. Extra client reads can narrow that window but
// never close it. When the RPC is missing, nothing is written and the host
// keeps their counts.

import { MAX_CHIP_VALUE } from "./final-count.ts";

export type FinalCount = { id: string; name: string; buyIns: number; finalChips: number };

export type ServerPlayer = { id: string; name: string; total_buy_ins: number; final_chips: number | null };
export type ServerState = { status: string; buyInAmount: number; players: ServerPlayer[] };

/** `unavailable`: the RPC isn't installed (or doesn't match this client's call). */
export type AtomicResult = { ok: true } | { ok: false; unavailable: boolean; error: unknown };

export interface FinaliseApi {
  loadState(): Promise<ServerState>;
  /** Single-transaction save + end (`finalize_session_with_pin`). */
  finalizeAtomic(counts: FinalCount[]): Promise<AtomicResult>;
  isInvalidPin(error: unknown): boolean;
}

export type FinaliseStage = "invalid" | "revalidate" | "conflict" | "unbalanced" | "unavailable" | "save" | "verify" | "end";

export type FinaliseResult =
  | { ok: true; endedNow: boolean }
  | {
      ok: false;
      stage: FinaliseStage;
      invalidPin: boolean;
      /** fresh server state when the table changed underneath us */
      latest?: ServerState;
    };

export function diffAgainstServer(counts: FinalCount[], players: ServerPlayer[]) {
  const server = new Map(players.map((p) => [p.id, p]));
  const local = new Set(counts.map((c) => c.id));
  const added = players.filter((p) => !local.has(p.id)).map((p) => p.name);
  const removed = counts.filter((c) => !server.has(c.id)).map((c) => c.name);
  const buyInsChanged = counts
    .filter((c) => server.has(c.id) && server.get(c.id)!.total_buy_ins !== c.buyIns)
    .map((c) => c.name);
  return { added, removed, buyInsChanged, changed: added.length + removed.length + buyInsChanged.length > 0 };
}

export async function finaliseCounts(counts: FinalCount[], api: FinaliseApi): Promise<FinaliseResult> {
  const fail = (stage: FinaliseStage, extra: Partial<Extract<FinaliseResult, { ok: false }>> = {}): FinaliseResult => ({
    ok: false,
    stage,
    invalidPin: false,
    ...extra,
  });

  // 0. Never send anything but whole, non-negative, in-range rupees.
  if (counts.some((c) => !Number.isSafeInteger(c.finalChips) || c.finalChips < 0 || c.finalChips > MAX_CHIP_VALUE)) {
    return fail("invalid");
  }

  // 1. Revalidate against the server before writing anything. This gives a
  //    clear message for changes we can already see; the RPC re-checks under
  //    row locks, which is what actually protects concurrent buy-ins.
  let before: ServerState;
  try {
    before = await api.loadState();
  } catch {
    return fail("revalidate");
  }

  if (diffAgainstServer(counts, before.players).changed) {
    return fail("conflict", { latest: before });
  }

  const bank = counts.reduce((sum, c) => sum + c.buyIns, 0) * before.buyInAmount;
  const chips = counts.reduce((sum, c) => sum + c.finalChips, 0);
  if (chips !== bank) {
    return fail("unbalanced", { latest: before });
  }

  const wasEnded = before.status === "ended";

  // 2. Save every count and end the session in one transaction.
  const result = await api.finalizeAtomic(counts);
  if (!result.ok) {
    if (result.unavailable) return fail("unavailable");
    if (api.isInvalidPin(result.error)) return fail("save", { invalidPin: true });
    // The server refuses when players/buy-ins changed; reload to show why.
    try {
      const latest = await api.loadState();
      if (diffAgainstServer(counts, latest.players).changed) return fail("conflict", { latest });
    } catch {
      // fall through
    }
    return fail("save");
  }

  // 3. Confirm the server holds exactly what was entered and the table is closed.
  let after: ServerState;
  try {
    after = await api.loadState();
  } catch {
    return fail("verify");
  }
  if (diffAgainstServer(counts, after.players).changed) {
    return fail("conflict", { latest: after });
  }
  const mismatch = counts.find((c) => after.players.find((p) => p.id === c.id)?.final_chips !== c.finalChips);
  if (mismatch) return fail("verify");
  if (after.status !== "ended") return fail("end");

  return { ok: true, endedNow: !wasEnded };
}
