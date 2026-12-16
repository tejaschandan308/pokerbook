export type Game = {
  session_id: string;
  sessions: { name: string | null; buy_in_amount: number; status: string; ended_at: string | null };
  players: { name: string; total_buy_ins: number; final_chips: number | null };
};

const calendar = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
});

export function monthOf(date: string | null) {
  if (!date || !Number.isFinite(Date.parse(date))) return null;
  const [month, year] = calendar.format(new Date(date)).split("/");
  return year + "-" + month;
}

export function playerStats(games: Game[]) {
  const results: number[] = [];
  const months = new Map<string, { count: number; net: number }>();
  let invested = 0,
    buyIns = 0,
    net = 0,
    wins = 0,
    biggestWin = 0;
  for (const { sessions: s, players: p } of games) {
    if (s.status !== "ended" || p.final_chips === null) continue;
    const paid = p.total_buy_ins * s.buy_in_amount;
    const result = p.final_chips - paid;
    results.push(result);
    invested += paid;
    buyIns += p.total_buy_ins;
    net += result;
    if (result > 0) wins++;
    biggestWin = Math.max(biggestWin, result);
    const key = monthOf(s.ended_at);
    if (!key) continue;
    const bucket = months.get(key) ?? { count: 0, net: 0 };
    months.set(key, { count: bucket.count + 1, net: bucket.net + result });
  }
  return {
    results,
    months,
    net,
    invested,
    wins,
    biggestWin: biggestWin || null,
    averageBuyIn: buyIns ? invested / buyIns : null,
    averagePerGame: results.length ? invested / results.length : null,
    roi: invested ? (100 * net) / invested : null,
  };
}
