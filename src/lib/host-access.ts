// Decides whether this browser should show host (edit) controls.
//
// UI state is never authorisation: every write still goes through a
// PIN-checking RPC on the server. This only avoids showing edit controls
// that would fail, and gives a clear way back when a stored PIN is stale.

export type HostAccess =
  | { mode: "checking" }
  | { mode: "host"; pin: string | null }
  | { mode: "viewer"; reason: "no-pin" | "invalid-pin" | "check-failed" };

export function isWellFormedPin(pin: string | null | undefined): pin is string {
  return typeof pin === "string" && /^\d{4}$/.test(pin);
}

export async function resolveHostAccess({
  checkHasPin,
  storedPin,
  verifyPin,
}: {
  /** Resolves true when the session has a host PIN; rejects on network/RPC failure. */
  checkHasPin: () => Promise<boolean>;
  storedPin: string | null;
  /** Resolves the server's verdict for a PIN; rejects on network/RPC failure. */
  verifyPin: (pin: string) => Promise<boolean>;
}): Promise<{ access: HostAccess; clearStoredPin: boolean }> {
  let hasPin: boolean;
  try {
    hasPin = await checkHasPin();
  } catch {
    return { access: { mode: "viewer", reason: "check-failed" }, clearStoredPin: false };
  }

  // Legacy sessions created before host PINs existed are editable by anyone;
  // the RPCs accept a null PIN for them.
  if (!hasPin) return { access: { mode: "host", pin: null }, clearStoredPin: false };

  if (!storedPin) return { access: { mode: "viewer", reason: "no-pin" }, clearStoredPin: false };
  if (!isWellFormedPin(storedPin)) {
    return { access: { mode: "viewer", reason: "invalid-pin" }, clearStoredPin: true };
  }

  try {
    const ok = await verifyPin(storedPin);
    return ok
      ? { access: { mode: "host", pin: storedPin }, clearStoredPin: false }
      : { access: { mode: "viewer", reason: "invalid-pin" }, clearStoredPin: true };
  } catch {
    return { access: { mode: "viewer", reason: "check-failed" }, clearStoredPin: false };
  }
}

/** The RPCs raise `invalid pin` when the PIN is wrong or missing. */
export function isInvalidPinError(error: unknown) {
  return (
    typeof error === "object" &&
    error !== null &&
    "message" in error &&
    typeof (error as { message?: unknown }).message === "string" &&
    (error as { message: string }).message.toLowerCase().includes("invalid pin")
  );
}
