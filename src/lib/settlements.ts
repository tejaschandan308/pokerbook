export type PlayerInput = {
  playerId: string;
  name: string;
  netPnL: number;
};

export type Settlement = {
  fromPlayerId: string;
  fromName: string;
  toPlayerId: string;
  toName: string;
  amount: number;
};

/**
 * Greedy settlement: the largest remaining debtor pays the largest remaining
 * creditor until everyone is square.
 *
 * Produces at most N-1 payments for N players with a non-zero result and is
 * usually close to the fewest possible, but it does NOT guarantee the globally
 * minimum number of payments (finding that is NP-hard in general).
 *
 * Players are identified by playerId, never by name, so two players with the
 * same display name settle correctly. Ties are broken by playerId so the
 * output is deterministic.
 *
 * Precondition: every netPnL is a whole number of rupees and they sum to 0.
 * Throws a RangeError otherwise — callers must only settle a balanced table.
 */
export function computeSettlements(players: PlayerInput[]): Settlement[] {
  let total = 0;
  for (const player of players) {
    if (!Number.isSafeInteger(player.netPnL)) {
      throw new RangeError(`net result for ${player.playerId} is not a whole rupee amount`);
    }
    total += player.netPnL;
  }
  if (total !== 0) {
    throw new RangeError(`table is not balanced (off by ${total})`);
  }
  if (new Set(players.map((p) => p.playerId)).size !== players.length) {
    throw new RangeError("player ids must be unique");
  }

  const byIdThenAmount = (direction: 1 | -1) =>
    (a: PlayerInput, b: PlayerInput) =>
      direction * (b.netPnL - a.netPnL) ||
      (a.playerId < b.playerId ? -1 : a.playerId > b.playerId ? 1 : 0);

  const creditors = players
    .filter((p) => p.netPnL > 0)
    .map((p) => ({ ...p }))
    .sort(byIdThenAmount(1));

  const debtors = players
    .filter((p) => p.netPnL < 0)
    .map((p) => ({ ...p }))
    .sort(byIdThenAmount(-1));

  const settlements: Settlement[] = [];
  let ci = 0;
  let di = 0;

  while (ci < creditors.length && di < debtors.length) {
    const creditor = creditors[ci];
    const debtor = debtors[di];
    const amount = Math.min(creditor.netPnL, -debtor.netPnL);

    settlements.push({
      fromPlayerId: debtor.playerId,
      fromName: debtor.name,
      toPlayerId: creditor.playerId,
      toName: creditor.name,
      amount,
    });

    creditor.netPnL -= amount;
    debtor.netPnL += amount;

    if (creditor.netPnL === 0) ci++;
    if (debtor.netPnL === 0) di++;
  }

  return settlements;
}

/**
 * Returns a list of problems with a settlement plan (empty when it is sound):
 * every payment is a positive whole-rupee amount between two distinct known
 * players, and applying all payments leaves every player at exactly zero.
 */
export function checkSettlements(
  players: PlayerInput[],
  settlements: Settlement[],
): string[] {
  const problems: string[] = [];
  const remaining = new Map(players.map((p) => [p.playerId, p.netPnL]));

  for (const s of settlements) {
    if (!Number.isSafeInteger(s.amount) || s.amount <= 0) {
      problems.push(`payment ${s.fromPlayerId}->${s.toPlayerId} has invalid amount ${s.amount}`);
    }
    if (s.fromPlayerId === s.toPlayerId) {
      problems.push(`player ${s.fromPlayerId} pays themselves`);
    }
    if (!remaining.has(s.fromPlayerId) || !remaining.has(s.toPlayerId)) {
      problems.push(`payment references an unknown player`);
      continue;
    }
    remaining.set(s.fromPlayerId, remaining.get(s.fromPlayerId)! + s.amount);
    remaining.set(s.toPlayerId, remaining.get(s.toPlayerId)! - s.amount);
  }

  for (const [playerId, left] of remaining) {
    if (left !== 0) problems.push(`player ${playerId} is left at ${left}`);
  }
  return problems;
}
