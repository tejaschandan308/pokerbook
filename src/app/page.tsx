"use client";

import Link from "next/link";
import { useState, useEffect, useCallback, type FormEvent } from "react";
import { Log, Nav, type Result } from "@/components/desk";
import { PlayerAvatar } from "@/components/ui/avatar";
import { ClubPreview, type ClubHome } from "@/components/club-preview";
import { useLiveSession } from "@/hooks/use-live-session";
import { supabase } from "@/lib/supabase";
import { formatPnL, formatCurrency, plural } from "@/lib/format";
import { allGames } from "@/lib/linked-games";
import { playerStats, type Game } from "@/lib/player-stats";
import type { Profile } from "./account/profile-editor";

function LiveCard({ game, refresh }: { game: Game; refresh: () => void }) {
  const { session, players, loadState, sync } = useLiveSession(game.session_id, { onEnded: refresh });
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  const buyIn = game.sessions.buy_in_amount;
  // The sessions read grant excludes created_at. Players are ordered by seat creation.
  const minutes = Math.max(0, Math.floor((now - Date.parse(players[0]?.created_at)) / 60000));
  const ready = loadState === "ready";
  if (session?.status === "ended") return null;
  return (
    <Link href={"/session/" + game.session_id} className="activeTable">
      <div>
        <span className="liveBadge">{sync === "offline" ? "Offline" : "Live"}</span>
        <h3>{game.sessions.name || "Poker night"}</h3>
        {ready && <small>{plural(players.length, "player")} at the table</small>}
        <div className="faces">
          {players.slice(0, 5).map((p) => (
            <PlayerAvatar key={p.id} name={p.name.replace(/^@/, "")} />
          ))}
          {players.length > 5 && <span>+{players.length - 5}</span>}
        </div>
      </div>
      <div className="tableNumbers">
        <span>
          Buy-in <b>{formatCurrency(buyIn)}</b>
        </span>
        {ready && (
          <span>
            Current pot{" "}
            <b>{formatCurrency(players.reduce((sum, p) => sum + p.total_buy_ins * buyIn, 0))}</b>
          </span>
        )}
        {Number.isFinite(minutes) && (
          <span>
            Since first seat{" "}
            <b>
              {minutes >= 60 && Math.floor(minutes / 60) + "h "}
              {minutes % 60}m
            </b>
          </span>
        )}
      </div>
      <span className="goldAction">Resume session →</span>
    </Link>
  );
}

function QuickStats({ games, local }: { games: Game[]; local: Result[] | null }) {
  const stats = playerStats(games);
  const results = local ? local.map((r) => r.out - r.paid) : stats.results;
  const count = results.length;
  const net = local ? results.reduce((a, b) => a + b, 0) : stats.net;
  const invested = local ? local.reduce((sum, r) => sum + r.paid, 0) : stats.invested;
  const biggest = results.reduce((n, value) => Math.max(n, value), 0);
  return (
    <section className="sideCard quickStats">
      <h2>{local ? "Device stats" : "Quick stats"} &amp; lifetime net</h2>
      {count ? (
        <>
          <strong style={{ color: net < 0 ? "var(--neg)" : "var(--gold)" }}>{formatPnL(net)}</strong>
          <small>
            {plural(count, "game")} · {plural(results.filter((n) => n > 0).length, "win")}
          </small>
          <dl>
            <div>
              <dt>Biggest win</dt>
              <dd>{formatCurrency(biggest)}</dd>
            </div>
            <div>
              <dt>ROI</dt>
              <dd style={{ color: net < 0 ? "var(--neg)" : undefined }}>
                {invested ? ((100 * net) / invested).toFixed(1) + "%" : "N/A"}
              </dd>
            </div>
            <div>
              <dt>Net / game</dt>
              <dd style={{ color: net < 0 ? "var(--neg)" : undefined }}>{formatPnL(net / count)}</dd>
            </div>
            <div>
              <dt>Invested</dt>
              <dd>{formatCurrency(invested)}</dd>
            </div>
          </dl>
        </>
      ) : (
        <p>
          {local
            ? "Log your first result to see your net and return on investment."
            : "Finish a linked game to see your wins, net and return on investment."}
        </p>
      )}
      <Link href="/account">View {local ? "all results" : "detailed analytics"} →</Link>
    </section>
  );
}

export default function Home() {
  const [notice, setNotice] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [rows, setRows] = useState<Game[] | null>();
  const [failed, setFailed] = useState(false);
  const [local, setLocal] = useState<Result[]>([]);
  const [clubs, setClubs] = useState<ClubHome | null>(null);
  const [revision, setRevision] = useState(0);
  const refresh = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    const db = supabase;
    if (!db) {
      setRows(null);
      return;
    }
    let active = true;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15000)]);
    async function load() {
      const {
        data: { session },
      } = await db!.auth.getSession();
      if (!active) return;
      if (!session) {
        setRows(null);
        setClubs(null);
        return;
      }
      void db!
        .rpc("pb_clubs_home")
        .abortSignal(signal)
        .then(({ data }) => {
          if (active) setClubs(data?.clubs ? data : null);
        });
      const history = await allGames(db!, signal);
      if (active) {
        setRows(history.filter((g) => g.sessions && g.players));
        setFailed(false);
      }
    }
    void load().catch(() => {
      if (active) setFailed(true);
    });
    window.addEventListener("focus", refresh);
    const listener = db.auth.onAuthStateChange((event) => {
      if (event === "SIGNED_OUT") {
        active = false;
        setRows(null);
        setClubs(null);
        setFailed(false);
      }
      if (event === "SIGNED_IN" || event === "SIGNED_OUT") refresh();
    });
    return () => {
      active = false;
      controller.abort();
      window.removeEventListener("focus", refresh);
      listener.data.subscription.unsubscribe();
    };
  }, [refresh, revision]);
  const active = rows?.filter((g) => g.sessions.status !== "ended") ?? [];
  const history =
    rows
      ?.filter((g) => g.sessions.status === "ended" && g.players.final_chips != null)
      .sort((a, b) => (b.sessions.ended_at ?? "").localeCompare(a.sessions.ended_at ?? "")) ?? [];
  const joined = clubs?.clubs.filter((c) => c.accepted) ?? [];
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
      <Nav onProfile={setProfile} />
      <div className="wrap dashboard">
        <header className="welcome">
          <h1>
            {profile
              ? "Welcome back, " + (profile.display_name || profile.handle)
              : "Welcome to Pokerbook"}
          </h1>
          <p>Manage your poker nights, track buy-ins, and view club standings.</p>
        </header>
        <section className="hero">
          <div>
            <span className="roleBadge">♠ Host game</span>
            <h2>Game Night.</h2>
            <p>Track buy-ins as you play. See who pays whom at the end.</p>
            <Link className="goldAction" href="/new">
              Start a game <span aria-hidden="true">→</span>
            </Link>
            <small>Set up buy-ins, players and host PIN</small>
          </div>
          <span className="divider">or</span>
          <div>
            <span className="roleBadge">♣ Join table</span>
            <h2>Join a Table</h2>
            <p>Enter your host’s 8-character code or paste an invite link.</p>
            <form onSubmit={join}>
              <input
                aria-label="Session code"
                id="code"
                placeholder="Enter table code…"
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
                  e.preventDefault();
                  if (match) setCode(match[1]);
                  setNotice(match ? "" : "Paste an 8-character code or table link.");
                }}
              />
              <button disabled={busy}>{busy ? "Joining…" : "Join Table →"}</button>
            </form>
            {notice && (
              <p className="ledgerError" role="status">
                {notice}
              </p>
            )}
          </div>
        </section>
        <div className="roomColumns">
          <div>
            {failed ? (
              <p role="alert">
                Couldn’t load games. <button onClick={refresh}>Try again</button>
              </p>
            ) : rows === undefined ? (
              <p role="status">Checking your tables…</p>
            ) : rows === null ? (
              <Log compact onResults={setLocal} />
            ) : (
              <>
                <div className="sectionTitle">
                  <h2>
                    Your active tables{" "}
                    {active.length > 0 && <span className="roleBadge">{active.length} live</span>}
                  </h2>
                  <Link href="/account">All games →</Link>
                </div>
                {active.map((game) => (
                  <LiveCard key={game.session_id} game={game} refresh={refresh} />
                ))}
                {!active.length && (
                  <div className="sideCard">
                    <h3>No tables in progress</h3>
                    <p>Start a game or join with your handle to keep your table here.</p>
                  </div>
                )}
              </>
            )}
            <section className="learnPanel">
              <h2>Practice &amp; learning</h2>
              <Link href="/practice" className="sideCard">
                <div>
                  <h3>Practice hands →</h3>
                  <p>Compare Hold’em hands and learn which five cards win.</p>
                </div>
                <span>Solo practice</span>
              </Link>
            </section>
            {!!history.length && (
              <section className="recent">
                <h2>Recent results</h2>
                {history.slice(0, 5).map(({ session_id, sessions, players }) => {
                  const paid = players.total_buy_ins * sessions.buy_in_amount;
                  const net = players.final_chips! - paid;
                  return (
                    <Link
                      className="roomRow"
                      key={session_id}
                      href={"/session/" + session_id + "/summary"}
                    >
                      <span>
                        {sessions.ended_at &&
                          new Date(sessions.ended_at).toLocaleDateString("en-IN", {
                            day: "numeric",
                            month: "short",
                          })}
                      </span>
                      <strong>{sessions.name || "Poker night"}</strong>
                      <span>{formatCurrency(paid)} in</span>
                      <b style={{ color: net < 0 ? "var(--neg)" : "var(--pos)" }}>{formatPnL(net)}</b>
                    </Link>
                  );
                })}
              </section>
            )}
          </div>
          <aside>
            <section className="sideCard">
              <div className="sectionTitle">
                <h2>My clubs</h2>
                <Link href={clubs ? "/clubs#create" : "/clubs"}>
                  {clubs ? "＋ Create club" : "Explore clubs →"}
                </Link>
              </div>
              {joined.slice(0, 2).map((c) => (
                <ClubPreview key={c.id} club={c} handle={clubs!.handle} />
              ))}
              {!joined.length && (
                <p>
                  {clubs
                    ? "Create a private club to schedule your next game."
                    : "Play with your regulars, schedule games and follow standings."}
                </p>
              )}
              {clubs && (joined.length > 2 || clubs.clubs.length > joined.length) && (
                <Link href="/clubs">All clubs &amp; invites →</Link>
              )}
            </section>
            {!failed && rows !== undefined && (
              <QuickStats games={history} local={rows === null ? local : null} />
            )}
          </aside>
        </div>
      </div>
    </main>
  );
}
