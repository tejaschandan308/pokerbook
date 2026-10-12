// Pure helpers for the final-count screen. All amounts are whole rupees.

/** Largest final-chip amount accepted (nine digits; the column is a 32-bit integer). */
export const MAX_CHIP_VALUE = 999_999_999;

export type ChipInput =
  | { status: "blank" }
  | { status: "valid"; value: number }
  | { status: "invalid"; reason: "format" | "too-large" };

/**
 * Reads a final-chip field exactly as typed. Only plain ASCII digits (with
 * surrounding spaces) are accepted; anything else — a sign, decimal point,
 * exponent, grouping comma — is invalid rather than rewritten into some other
 * number, so the host can see and fix what they entered.
 */
export function classifyChipInput(raw: string): ChipInput {
  const trimmed = raw.trim();
  if (trimmed === "") return { status: "blank" };
  if (!/^[0-9]+$/.test(trimmed)) return { status: "invalid", reason: "format" };
  const value = Number(trimmed);
  if (value > MAX_CHIP_VALUE) return { status: "invalid", reason: "too-large" };
  return { status: "valid", value };
}

/** Whole, non-negative rupee amount, or null when blank/invalid. */
export function parseChipValue(raw: string): number | null {
  const input = classifyChipInput(raw);
  return input.status === "valid" ? input.value : null;
}

export type CountRow = { id: string; name: string; buyIns: number; finalChips: string };

export type CountSummary = {
  totalBuyIns: number;
  tableBank: number;
  /** null until every player has a valid count */
  totalChips: number | null;
  missingNames: string[];
  invalidNames: string[];
  /** totalChips - tableBank, or null while counts are incomplete */
  delta: number | null;
};

export function summarizeCounts(rows: CountRow[], buyInAmount: number): CountSummary {
  const totalBuyIns = rows.reduce((sum, r) => sum + r.buyIns, 0);
  const tableBank = totalBuyIns * buyInAmount;
  const missingNames: string[] = [];
  const invalidNames: string[] = [];
  let totalChips = 0;

  for (const row of rows) {
    const input = classifyChipInput(row.finalChips);
    if (input.status === "blank") missingNames.push(row.name);
    else if (input.status === "invalid") invalidNames.push(row.name);
    else totalChips += input.value;
  }

  const complete = rows.length > 0 && missingNames.length === 0 && invalidNames.length === 0;
  return {
    totalBuyIns,
    tableBank,
    totalChips: complete ? totalChips : null,
    missingNames,
    invalidNames,
    delta: complete ? totalChips - tableBank : null,
  };
}

export type Adjustment = { id: string; name: string; from: number; to: number; change: number };

export type CorrectionPlan =
  | { ok: true; delta: number; adjustments: Adjustment[] }
  | { ok: false; reason: "balanced" | "incomplete" | "too-large"; delta: number | null }
  | { ok: false; reason: "negative"; delta: number; blockedNames: string[] };

/** Mismatches above this share of the bank are treated as a recount, not a rounding error. */
export const MAX_CORRECTION_SHARE = 0.5;

/**
 * Proposes spreading a chip-count mismatch evenly across every player.
 * Whole rupees only: the remainder goes one rupee at a time to players in
 * table order. Refuses (never clamps) when any count would drop below zero,
 * so the result is either exactly balanced or not offered at all.
 */
export function planEqualCorrection(
  rows: { id: string; name: string; finalChips: string }[],
  tableBank: number,
): CorrectionPlan {
  const values = rows.map((r) => parseChipValue(r.finalChips));
  if (rows.length === 0 || values.some((v) => v === null)) {
    return { ok: false, reason: "incomplete", delta: null };
  }
  const total = (values as number[]).reduce((a, b) => a + b, 0);
  const delta = total - tableBank;
  if (delta === 0) return { ok: false, reason: "balanced", delta };
  if (tableBank <= 0 || Math.abs(delta) / tableBank > MAX_CORRECTION_SHARE) {
    return { ok: false, reason: "too-large", delta };
  }

  const n = rows.length;
  const magnitude = Math.abs(delta);
  const base = Math.floor(magnitude / n);
  const remainder = magnitude - base * n;
  const direction = delta > 0 ? -1 : 1;

  const adjustments = rows.map((row, index) => {
    const from = values[index] as number;
    const change = direction * (base + (index < remainder ? 1 : 0));
    return { id: row.id, name: row.name, from, to: from + change, change };
  });

  const blockedNames = adjustments.filter((a) => a.to < 0).map((a) => a.name);
  if (blockedNames.length > 0) {
    return { ok: false, reason: "negative", delta, blockedNames };
  }

  const newTotal = adjustments.reduce((sum, a) => sum + a.to, 0);
  if (newTotal !== tableBank) {
    // Defensive: should be unreachable, but never offer a plan that doesn't balance.
    return { ok: false, reason: "incomplete", delta };
  }
  return { ok: true, delta, adjustments };
}
