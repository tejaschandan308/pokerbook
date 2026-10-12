const storageKey = (sessionId: string) => `pokerbook_auth_${sessionId}`;

// A stored PIN is only a convenience so the host doesn't retype it. It is
// re-verified with the server before edit controls are shown (see
// host-access.ts), and every write is still checked server-side.

export function getStoredPin(sessionId: string): string | null {
  if (typeof window === "undefined") return null;
  try {
    return localStorage.getItem(storageKey(sessionId));
  } catch {
    return null;
  }
}

export function storePin(sessionId: string, pin: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.setItem(storageKey(sessionId), pin);
  } catch {
    // localStorage not available
  }
}

export function clearStoredPin(sessionId: string): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(storageKey(sessionId));
  } catch {
    // localStorage not available
  }
}
