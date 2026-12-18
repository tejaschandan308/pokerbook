"use client";
import Link from "next/link";
import { useState, useEffect, type FormEvent } from "react";
import { Log, Nav } from "@/components/desk";
import { supabase } from "@/lib/supabase";
import { formatPnL, formatCurrency } from "@/lib/format";

type Seat = {
  session_id: string;
  sessions: {
    name: string | null;
    status: string;
    ended_at: string | null;
    buy_in_amount: number;
  } | null;
  players: { total_buy_ins: number; final_chips: number | null } | null;
};
function LinkedTables() {
  const [rows, setRows] = useState<Seat[] | null>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const db = supabase;
    if (!db) {
      setRows(null);
      return;
    }
    let revision = 0;
    async function refresh() {
      const turn = ++revision;
      const {
        data: { session },
      } = await db!.auth.getSession();
      if (turn !== revision) return;
      if (!session) {
        setRows(null);
        setFailed(false);
        return;
      }
      const { data, error } = await db!
        .from("pb_games")
        .select(
          "session_id,sessions(name,status,ended_at,buy_in_amount),players(total_buy_ins,final_chips)",
        )
        .order("session_id")
        .abortSignal(AbortSignal.timeout(10000));
      if (turn !== revision) return;
      setFailed(!!error);
      setRows((data ?? []) as unknown as Seat[]);
    }
    void refresh();
    window.addEventListener("focus", refresh);
    const listener = db.auth.onAuthStateChange((type) => {
      if (type === "SIGNED_OUT") {
        revision++;
        setRows(null);
        setFailed(false);
      }
    });
    return () => {
      revision++;
      window.removeEventListener("focus", refresh);
      listener.data.subscription.unsubscribe();
    };
  }, []);
  if (rows === undefined) return <p role="status">Checking your tables…</p>;
  if (!rows) return <Log compact />;
  const active = rows.filter((r) => r.sessions && r.sessions.status !== "ended");
  const history = rows
    .filter((r) => r.sessions?.status === "ended" && r.players?.final_chips != null)
    .sort((a, b) => (b.sessions?.ended_at ?? "").localeCompare(a.sessions?.ended_at ?? ""))
    .slice(0, 5);
  return (
    <section className="roomHistory">
      <div className="logHead">
        <h2>Your tables</h2>
        <Link href="/account">All games →</Link>
      </div>
      {failed ? (
        <p role="alert">Couldn’t load games. Refresh to try again.</p>
      ) : !active.length && !history.length ? (
        <p>Open a table with your seat to track it here.</p>
      ) : null}
      {[...active, ...history].map(({ session_id, sessions, players }) => {
        if (!sessions) return null;
        const live = sessions.status !== "ended";
        const paid = (players?.total_buy_ins ?? 0) * sessions.buy_in_amount;
        const net = (players?.final_chips ?? 0) - paid;
        return (
          <Link
            className="roomRow"
            key={session_id}
            href={"/session/" + session_id + (live ? "" : "/summary")}
          >
            <span>
              {live ? (
                <b>● Live</b>
              ) : (
                new Date(sessions.ended_at!).toLocaleDateString("en-IN", {
                  day: "numeric",
                  month: "short",
                })
              )}
            </span>
            <strong>{sessions.name || "Poker night"}</strong>
            <span>{formatCurrency(paid)} in</span>
            <b style={{ color: live ? "var(--gold)" : net < 0 ? "var(--neg)" : "var(--pos)" }}>
              {live ? "Resume →" : formatPnL(net)}
            </b>
          </Link>
        );
      })}
    </section>
  );
}

export default function Home() {
  const [notice, setNotice] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  async function join(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    if (!/^[A-Za-z0-9]{8}$/.test(code)) {
      setNotice("Enter all 8 characters, including capitals.");
      return;
    }
    setBusy(true);
    setNotice("");
    try {
      const result = await supabase
        ?.from("sessions")
        .select("id,status")
        .eq("short_code", code)
        .abortSignal(AbortSignal.timeout(10000))
        .maybeSingle();
      if (!result || result.error) throw Error();
      if (!result.data) setNotice("Check the code and capital letters. For club games, sign in first.");
      else
        location.assign(
          "/session/" + result.data.id + (result.data.status === "ended" ? "/summary" : ""),
        );
    } catch {
      setNotice("Couldn’t reach the table. Please try again.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <main className="desk ledger ledgerHome">
      <Nav />
      <div className="wrap room">
        <div className="roomGrid">
          <section className="hostMat">
            <p className="ledgerKicker"><span aria-hidden="true" /> Poker with friends</p>
            <h1>Game night.</h1>
            <p>Track buy-ins as you play. See who pays whom at the end.</p>
            <Link href="/new" className="solid">
              Start a game <span aria-hidden="true">→</span>
            </Link>
          </section>
          <section className="joinDesk">
            <h2>Join a table</h2>
            <p>Enter your host’s 8-character code.</p>
            <form onSubmit={join}>
              <input
                aria-label="Session code"
                id="code"
                placeholder="Table code"
                value={code}
                spellCheck={false}
                autoComplete="off"
                autoCapitalize="none"
                maxLength={8}
                onChange={(e) => {
                  setNotice("");
                  setCode(e.target.value.trim());
                }}
                onPaste={(e) => {
                  const value = e.clipboardData.getData("text").trim();
                  const match = value.match(/(?:^|\/s\/)([a-zA-Z0-9]{8})\/?(?:[?#].*)?$/);
                  if (match) {
                    e.preventDefault();
                    setCode(match[1]);
                    setNotice("");
                  }
                }}
              />
              <button className="outlineBtn" disabled={busy}>
                {busy ? "Joining…" : "Join →"}
              </button>
            </form>
            {notice && <p className="ledgerError" role="status">{notice}</p>}
          </section>
        </div>
        <LinkedTables />
        <footer className="ledgerExtras"><Link href="/practice">Practice hands →</Link></footer>
      </div>
    </main>
  );
}
