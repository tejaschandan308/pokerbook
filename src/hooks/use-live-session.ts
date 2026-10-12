"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { RealtimeChannel } from "@supabase/supabase-js";
import { supabase } from "@/lib/supabase";
import { createFreshnessGate } from "@/lib/freshness";

export type LiveSession = {
  id: string;
  name: string | null;
  buy_in_amount: number;
  short_code: string | null;
  status: "active" | "ended" | string;
  ended_at: string | null;
};

export type LivePlayer = {
  id: string;
  name: string;
  total_buy_ins: number;
  final_chips: number | null;
  created_at: string;
};

export type LoadState = "loading" | "ready" | "missing" | "error";
/**
 * live      — realtime channel joined; changes made in Pokerbook arrive instantly
 * fallback  — realtime unavailable; refreshing on a timer, on focus and on reconnect
 * offline   — the last refresh failed; showing the last known numbers
 */
export type SyncState = "connecting" | "live" | "fallback" | "offline";

const SESSION_COLUMNS = "id,name,buy_in_amount,short_code,status,ended_at";
const PLAYER_COLUMNS = "id,name,total_buy_ins,final_chips,created_at";
const POLL_WHEN_LIVE_MS = 30_000;
const POLL_WHEN_DEGRADED_MS = 8_000;
const REFRESH_DEBOUNCE_MS = 150;

function byCreated(a: LivePlayer, b: LivePlayer) {
  return a.created_at < b.created_at ? -1 : a.created_at > b.created_at ? 1 : 0;
}

/**
 * Keeps a session and its players current across tabs and devices.
 *
 * Realtime events are treated as "something changed" signals and always
 * followed by an authoritative refetch, so a missed or partial payload can't
 * leave the screen wrong. Three signals feed it:
 *  1. postgres_changes on `players` — only delivered if the table is in the
 *     `supabase_realtime` publication (not verifiable from this repo).
 *     DELETE is subscribed unfiltered because Supabase can't filter DELETE
 *     events; we only react to ids already on screen.
 *  2. broadcast "refresh" pings sent by Pokerbook after every edit — these
 *     need no database configuration. `sessions` is deliberately NOT
 *     subscribed: its rows contain host_pin.
 *  3. A refresh on focus, visibility, reconnect and a polling timer.
 * A freshness gate drops responses older than data already shown.
 */
export function useLiveSession(sessionId: string, { onEnded }: { onEnded?: (session: LiveSession) => void } = {}) {
  const [session, setSession] = useState<LiveSession | null>(null);
  const [players, setPlayers] = useState<LivePlayer[]>([]);
  const [loadState, setLoadState] = useState<LoadState>("loading");
  const [sync, setSync] = useState<SyncState>("connecting");

  const gateRef = useRef(createFreshnessGate());
  const playersRef = useRef<LivePlayer[]>([]);
  const onEndedRef = useRef(onEnded);
  const channelRef = useRef<RealtimeChannel | null>(null);
  const realtimeOkRef = useRef(false);
  const mountedRef = useRef(true);
  const debounceRef = useRef<number | null>(null);
  const lastRefreshRef = useRef(0);
  onEndedRef.current = onEnded;

  const refresh = useCallback(async (): Promise<boolean> => {
    if (!supabase) {
      if (process.env.NODE_ENV !== "production") {
        console.warn("[pokerbook] Supabase env vars are not set; see README.");
      }
      setLoadState((s) => (s === "ready" ? s : "error"));
      setSync("offline");
      return false;
    }
    const token = gateRef.current.begin();
    lastRefreshRef.current = Date.now();
    const [sessionRes, playersRes] = await Promise.all([
      supabase.from("sessions").select(SESSION_COLUMNS).eq("id", sessionId).maybeSingle(),
      supabase.from("players").select(PLAYER_COLUMNS).eq("session_id", sessionId).order("created_at", { ascending: true }),
    ]);
    if (!mountedRef.current) return false;

    if (sessionRes.error || playersRes.error) {
      setSync("offline");
      setLoadState((s) => (s === "ready" ? s : "error"));
      return false;
    }
    if (!sessionRes.data) {
      if (gateRef.current.tryApply(token)) setLoadState("missing");
      return false;
    }
    if (!gateRef.current.tryApply(token)) {
      // A newer write landed while this read was in flight; read again.
      scheduleRefreshRef.current();
      return false;
    }

    const nextSession = sessionRes.data as LiveSession;
    const nextPlayers = (playersRes.data ?? []) as LivePlayer[];
    playersRef.current = nextPlayers;
    setSession(nextSession);
    setPlayers(nextPlayers);
    setLoadState("ready");
    setSync(realtimeOkRef.current ? "live" : "fallback");
    if (nextSession.status === "ended") onEndedRef.current?.(nextSession);
    return true;
  }, [sessionId]);

  const scheduleRefresh = useCallback(() => {
    if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    debounceRef.current = window.setTimeout(() => {
      debounceRef.current = null;
      void refresh();
    }, REFRESH_DEBOUNCE_MS);
  }, [refresh]);
  const scheduleRefreshRef = useRef(scheduleRefresh);
  scheduleRefreshRef.current = scheduleRefresh;

  // Initial load.
  useEffect(() => {
    mountedRef.current = true;
    void refresh();
    return () => {
      mountedRef.current = false;
      if (debounceRef.current !== null) window.clearTimeout(debounceRef.current);
    };
  }, [refresh]);

  // Realtime signals.
  useEffect(() => {
    if (!supabase) return;
    const client = supabase;
    const channel = client
      .channel(`pokerbook-session-${sessionId}`, { config: { broadcast: { self: false } } })
      .on(
        "postgres_changes",
        { event: "INSERT", schema: "public", table: "players", filter: `session_id=eq.${sessionId}` },
        () => scheduleRefresh(),
      )
      .on(
        "postgres_changes",
        { event: "UPDATE", schema: "public", table: "players", filter: `session_id=eq.${sessionId}` },
        () => scheduleRefresh(),
      )
      .on("postgres_changes", { event: "DELETE", schema: "public", table: "players" }, (payload) => {
        const id = (payload.old as { id?: string } | null)?.id;
        if (id && playersRef.current.some((p) => p.id === id)) scheduleRefresh();
      })
      .on("broadcast", { event: "refresh" }, () => scheduleRefresh())
      .subscribe((status) => {
        if (status === "SUBSCRIBED") {
          realtimeOkRef.current = true;
          setSync("live");
          // Catch anything that changed between the last read and (re)joining.
          scheduleRefresh();
        } else if (status === "CHANNEL_ERROR" || status === "TIMED_OUT" || status === "CLOSED") {
          realtimeOkRef.current = false;
          setSync((s) => (s === "offline" ? s : "fallback"));
        }
      });
    channelRef.current = channel;
    return () => {
      channelRef.current = null;
      realtimeOkRef.current = false;
      void client.removeChannel(channel);
    };
  }, [sessionId, scheduleRefresh]);

  // Focus / visibility / reconnect refresh plus a polling safety net.
  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === "visible") scheduleRefresh();
    };
    window.addEventListener("focus", scheduleRefresh);
    window.addEventListener("online", scheduleRefresh);
    document.addEventListener("visibilitychange", onVisible);
    const timer = window.setInterval(() => {
      if (document.visibilityState !== "visible") return;
      const interval = realtimeOkRef.current ? POLL_WHEN_LIVE_MS : POLL_WHEN_DEGRADED_MS;
      if (Date.now() - lastRefreshRef.current >= interval) void refresh();
    }, 2_000);
    return () => {
      window.removeEventListener("focus", scheduleRefresh);
      window.removeEventListener("online", scheduleRefresh);
      document.removeEventListener("visibilitychange", onVisible);
      window.clearInterval(timer);
    };
  }, [refresh, scheduleRefresh]);

  /** Apply an authoritative row returned by a write (e.g. a buy-in RPC). */
  const applyPlayer = useCallback((row: LivePlayer) => {
    gateRef.current.markLocalWrite();
    setPlayers((current) => {
      const exists = current.some((p) => p.id === row.id);
      const next = exists ? current.map((p) => (p.id === row.id ? row : p)) : [...current, row].sort(byCreated);
      playersRef.current = next;
      return next;
    });
  }, []);

  const removePlayer = useCallback((id: string) => {
    gateRef.current.markLocalWrite();
    setPlayers((current) => {
      const next = current.filter((p) => p.id !== id);
      playersRef.current = next;
      return next;
    });
  }, []);

  /** Tell other open tabs/devices to refresh (no-op when realtime is down). */
  const notifyPeers = useCallback(() => {
    const channel = channelRef.current;
    if (!channel || !realtimeOkRef.current) return;
    void channel.send({ type: "broadcast", event: "refresh", payload: {} }).catch(() => {});
  }, []);

  return { session, players, loadState, sync, refresh, applyPlayer, removePlayer, notifyPeers };
}
