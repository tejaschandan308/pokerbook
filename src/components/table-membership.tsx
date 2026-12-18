"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { supabase } from "@/lib/supabase";
import type { LivePlayer } from "@/hooks/use-live-session";

type Seat = { handle: string; seat: string };
type Join =
  | { state: "profile" | "closed" }
  | ({ state: "linked" } & Seat)
  | { state: "viewer"; handle: string; available: string[]; requested: string | null };

function useVisibleRefresh(refresh: () => void, enabled: boolean) {
  useEffect(() => {
    if (!enabled) return;
    const update = () => {
      if (!document.hidden) refresh();
    };
    const timer = setInterval(update, 10000);
    window.addEventListener("focus", update);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", update);
    };
  }, [enabled, refresh]);
}

type Props = { sessionId: string; players: LivePlayer[]; pin: string | null };

export function TableMembership({ sessionId, players, pin }: Props) {
  const [user, setUser] = useState<string | null>();
  useEffect(() => {
    const listener = supabase?.auth.onAuthStateChange((_, session) => setUser(session?.user.id ?? null));
    return () => listener?.data.subscription.unsubscribe();
  }, []);
  if (!supabase) return null;
  return (
    <>
      {user === null && (
        <div className="seatNotice">
          <span>{pin ? "Save this game to your history" : "Watching as a guest"}</span>
          <Link href={`/account?join=${sessionId}#login`}>Sign in to track this game →</Link>
        </div>
      )}
      {user && <MySeat key={user + sessionId} sessionId={sessionId} players={players} />}
      {pin && <HostRequests key={sessionId + pin} sessionId={sessionId} players={players} pin={pin} />}
    </>
  );
}

function MySeat({ sessionId, players }: Omit<Props, "pin">) {
  const [join, setJoin] = useState<Join>();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const version = useRef(0);
  const roster = JSON.stringify(players.map((p) => [p.id, p.name]));
  const update = useCallback(
    async (action = "join", seat?: string) => {
      const current = ++version.current;
      setBusy(true);
      try {
        const { data, error } = await supabase!
          .rpc("pb_join_table", {
            p_session_id: sessionId,
            p_action: action,
            p_player_id: seat ?? null,
          })
          .abortSignal(AbortSignal.timeout(12000));
        if (current !== version.current) return;
        if (error || !data) throw new Error();
        setJoin(data);
        setFailed(false);
      } catch {
        if (current === version.current) setFailed(true);
      } finally {
        if (current === version.current) setBusy(false);
      }
    },
    [sessionId],
  );
  useEffect(() => {
    void update();
  }, [roster, update]);
  useVisibleRefresh(update, !busy && join?.state === "viewer" && !!join.requested);
  if (failed)
    return (
      <div className="seatNotice" role="alert">
        Couldn’t confirm your seat.{" "}
        <button disabled={busy} onClick={() => void update()}>
          Retry
        </button>
      </div>
    );
  if (!join || join.state === "closed") return null;
  if (join.state === "profile")
    return (
      <div className="seatNotice">
        <Link href={`/account?join=${sessionId}#login`}>Choose a handle to track this game →</Link>
      </div>
    );
  if (join.state === "linked")
    return (
      <div className="seatNotice" role="status">
        <span>
          ✓ Playing as <strong>{players.find((p) => p.id === join.seat)?.name}</strong> · Results save
          automatically
        </span>
        <Link href="/account">My games →</Link>
      </div>
    );
  if (join.state !== "viewer") return null;
  const options = players.filter((p) => join.available.includes(p.id));
  if (join.requested)
    return (
      <div className="seatNotice" role="status">
        Waiting for host approval · {players.find((p) => p.id === join.requested)?.name}
        <button disabled={busy} onClick={() => void update("cancel")}>
          Cancel request
        </button>
      </div>
    );
  return (
    <div className="seatNotice">
      <span>
        Playing? Ask the host to add <strong>@{join.handle}</strong>
        {options.length ? " or request your existing seat." : "."}
      </span>
      {options.length > 0 && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void update("request", String(new FormData(event.currentTarget).get("seat")));
          }}
        >
          <select name="seat" required aria-label="Your seat" defaultValue="">
            <option value="">Choose your seat</option>
            {options.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <button disabled={busy}>Request seat</button>
        </form>
      )}
    </div>
  );
}

function HostRequests({ sessionId, players, pin }: Props) {
  const [requests, setRequests] = useState<Seat[]>([]);
  const [failed, setFailed] = useState(false);
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const check = useCallback(
    async (request?: Seat, approve?: boolean) => {
      if (pending.current) return;
      pending.current = true;
      if (request) setBusy(true);
      try {
        const { data, error } = await supabase!
          .rpc("pb_host_seats", {
            p_session_id: sessionId,
            p_pin: pin,
            p_player_id: request?.seat ?? null,
            p_handle: request?.handle ?? null,
            p_approve: approve ?? null,
          })
          .abortSignal(AbortSignal.timeout(10000));
        if (error) throw new Error();
        setRequests(data);
        setFailed(false);
      } catch {
        setFailed(true);
      } finally {
        pending.current = false;
        setBusy(false);
      }
    },
    [sessionId, pin],
  );
  useEffect(() => {
    void check();
  }, [check]);
  useVisibleRefresh(check, true);
  if (failed)
    return (
      <div className="seatNotice" role="alert">
        Seat requests unavailable. <button onClick={() => void check()}>Refresh requests</button>
      </div>
    );
  return requests.map((request) => (
    <div className="seatNotice" key={request.handle}>
      <span>
        <strong>@{request.handle}</strong> wants to play as{" "}
        <strong>{players.find((p) => p.id === request.seat)?.name}</strong>
      </span>
      <div>
        <button disabled={busy} onClick={() => void check(request, false)}>
          Decline
        </button>
        <button className="solid" disabled={busy} onClick={() => void check(request, true)}>
          Approve
        </button>
      </div>
    </div>
  ));
}
