import type { SupabaseClient } from "@supabase/supabase-js";
import type { Game } from "./player-stats";

export async function allGames(db: SupabaseClient, signal: AbortSignal) {
  const rows: Game[] = [];
  const pageSize = 500;
  for (;;) {
    const { data, error } = await db
      .from("pb_games")
      .select(
        "session_id,sessions(name,buy_in_amount,status,ended_at),players(name,total_buy_ins,final_chips)",
      )
      .order("session_id")
      .range(rows.length, rows.length + pageSize - 1)
      .abortSignal(signal);
    if (error) throw error;
    rows.push(...(data as unknown as Game[]));
    if (data.length < pageSize) return rows;
  }
}
