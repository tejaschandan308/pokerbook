"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import { clearStoredPin, getStoredPin, storePin } from "@/lib/pin-auth";
import { resolveHostAccess, type HostAccess } from "@/lib/host-access";
import type { UnlockResult } from "@/components/ui/pin-dialog";

async function checkHasPin(sessionId: string) {
  if (!supabase) throw new Error("not configured");
  const { data, error } = await supabase.rpc("session_has_pin", { p_session_id: sessionId });
  if (error) throw error;
  return Boolean(data);
}

async function verifyPin(sessionId: string, pin: string) {
  if (!supabase) throw new Error("not configured");
  const { data, error } = await supabase.rpc("verify_session_pin", { p_session_id: sessionId, p_pin: pin });
  if (error) throw error;
  return data === true;
}

/**
 * Edit access for this browser. A stored PIN is re-verified with the server
 * before host controls appear; a stale or wrong PIN is cleared and the page
 * falls back to view-only with a way to unlock again.
 */
export function useHostAccess(sessionId: string) {
  const [access, setAccess] = useState<HostAccess>({ mode: "checking" });
  const runRef = useRef(0);

  const check = useCallback(async () => {
    const run = ++runRef.current;
    setAccess({ mode: "checking" });
    const { access: next, clearStoredPin: shouldClear } = await resolveHostAccess({
      checkHasPin: () => checkHasPin(sessionId),
      storedPin: getStoredPin(sessionId),
      verifyPin: (pin) => verifyPin(sessionId, pin),
    });
    if (run !== runRef.current) return;
    if (shouldClear) clearStoredPin(sessionId);
    setAccess(next);
  }, [sessionId]);

  useEffect(() => {
    void check();
    const runs = runRef;
    return () => {
      // Invalidate any check still in flight.
      runs.current++;
    };
  }, [check]);

  const unlock = useCallback(
    async (pin: string): Promise<UnlockResult> => {
      try {
        const ok = await verifyPin(sessionId, pin);
        if (!ok) return "wrong";
        storePin(sessionId, pin);
        runRef.current++;
        setAccess({ mode: "host", pin });
        return "ok";
      } catch {
        return "error";
      }
    },
    [sessionId],
  );

  /** Call when the server rejects the PIN on a write. */
  const revoke = useCallback(() => {
    clearStoredPin(sessionId);
    runRef.current++;
    setAccess({ mode: "viewer", reason: "invalid-pin" });
  }, [sessionId]);

  return {
    access,
    isHost: access.mode === "host",
    isChecking: access.mode === "checking",
    pin: access.mode === "host" ? access.pin : null,
    unlock,
    revoke,
    retry: check,
  };
}

export function viewOnlyMessage(access: HostAccess) {
  if (access.mode !== "viewer") return null;
  switch (access.reason) {
    case "invalid-pin":
      return "Your saved PIN no longer works. Enter it again to edit.";
    case "check-failed":
      return "Couldn't confirm edit access. You can still follow along.";
    default:
      return "Following along. Enter the host PIN to edit.";
  }
}
