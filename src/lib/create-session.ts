// Creates a session and its starting roster through ONE server call
// (`create_session_with_players`, supabase/pending/). The server validates the
// inputs again and writes the session and every player in a single
// transaction, so there is no client-side compensating delete and no way to
// leave an orphan session or a partial roster.
//
// A short-code collision comes back as SQLSTATE 23505 and is retried with a
// fresh code, as the direct-insert version did. Any other failure is final:
// the server rolled everything back, so retrying could only create a second
// session if the first response was merely lost (see the pending README).

export const SESSION_CODE_ATTEMPTS = 5;

export type CreateSessionInput = {
  name: string;
  buyInAmount: number;
  pin: string;
  /** already trimmed and whitespace-collapsed */
  players: string[];
};

export type CreateSessionResult =
  | { ok: true; id: string }
  | { ok: false; reason: "unavailable" | "failed" };

export type CreateSessionRpc = (args: {
  p_name: string | null;
  p_buy_in_amount: number;
  p_host_pin: string;
  p_short_code: string;
  p_players: string[];
}) => PromiseLike<{ data: unknown; error: { code?: string; message?: string } | null }>;

/** The RPC isn't installed or doesn't match this client's call. */
function isUnavailable(error: { code?: string }) {
  return error.code === "PGRST202" || error.code === "42883";
}

export async function createSession(
  input: CreateSessionInput,
  rpc: CreateSessionRpc,
  makeCode: () => string,
): Promise<CreateSessionResult> {
  for (let attempt = 0; attempt < SESSION_CODE_ATTEMPTS; attempt += 1) {
    const { data, error } = await rpc({
      p_name: input.name.trim() || null,
      p_buy_in_amount: input.buyInAmount,
      p_host_pin: input.pin,
      p_short_code: makeCode(),
      p_players: input.players,
    });

    if (!error) {
      // `.single()` gives one object; a plain rpc gives an array of one.
      const row = Array.isArray(data) ? data[0] : data;
      const id = (row as { id?: unknown } | null | undefined)?.id;
      return typeof id === "string" && id ? { ok: true, id } : { ok: false, reason: "failed" };
    }
    if (isUnavailable(error)) return { ok: false, reason: "unavailable" };
    if (error.code !== "23505") return { ok: false, reason: "failed" };
  }
  return { ok: false, reason: "failed" };
}
