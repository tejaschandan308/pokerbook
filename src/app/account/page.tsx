"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Log, Nav } from "@/components/desk";
import { supabase } from "@/lib/supabase";
import { Identity, ProfileEditor, type Profile } from "./profile-editor";
import { Performance } from "./performance";
import { allGames } from "@/lib/linked-games";
import { playerStats, monthOf, type Game } from "@/lib/player-stats";
import "./profile.css";
import { formatCurrency, formatPnL, plural } from "@/lib/format";

type Rank = { handle: string; games: number; wins: number };
type RequestRow = { sender: string; recipient: string };

function Trend({ results }: { results: number[] }) {
  const totals = [0];
  for (const net of results.slice().reverse()) totals.push(totals[totals.length - 1] + net);
  const high = Math.max(...totals);
  const low = Math.min(...totals);
  const y = (value: number) => 76 - ((value - low) * 68) / (high - low || 1);
  const points = totals.map((value, i) => `${(i * 300) / results.length},${y(value)}`).join(" ");
  return (
    <figure className="trend">
      <figcaption>Cumulative net · oldest to newest</figcaption>
      <svg
        role="img"
        aria-label={`Cumulative net from ₹0 to ${formatPnL(totals[totals.length - 1])}`}
        viewBox="0 0 300 84"
        preserveAspectRatio="none"
      >
        <line x1="0" x2="300" y1={y(0)} y2={y(0)} stroke="var(--rule-strong)" strokeDasharray="4 4" />
        <defs>
          <linearGradient id="netArea" x2="0" y2="1">
            <stop stopColor="var(--gold)" stopOpacity=".45" />
            <stop offset="1" stopColor="var(--gold)" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={`M0 84 L${points} L300 84Z`} fill="url(#netArea)" />
        <polyline
          points={points}
          stroke="var(--gold)"
          strokeWidth="3"
          strokeLinejoin="round"
          fill="none"
          vectorEffect="non-scaling-stroke"
        />
      </svg>
    </figure>
  );
}

export default function Account() {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [user, setUser] = useState<string | null>();
  useEffect(() => {
    if (!supabase) return;
    const { data } = supabase.auth.onAuthStateChange((_, session) => {
      if (!session) setProfile(null);
      setUser(session?.user.id ?? null);
    });
    return () => data.subscription.unsubscribe();
  }, []);
  return (
    <main className="desk ledger ledgerSecondary">
      <Nav accountProfile={profile} />
      <div className={user ? "wrap accounts member" : "wrap accounts"}>
        {!user && <Log />}
        <div id="login" className="club">
          {!supabase ? (
            <section className="panel guestLogin">
              <h2>Playing offline</h2>
              <p>Log results on this device. Sign-in and linked games require a Supabase connection.</p>
              <Link href="/practice">Practice hands →</Link>
            </section>
          ) : user === undefined ? (
            <p>Checking sign-in…</p>
          ) : user ? (
            <Dashboard key={user} onProfile={setProfile} />
          ) : (
            <Login />
          )}
        </div>
        {user && (
          <details className="deviceLog">
            <summary>Results on this device</summary>
            <Log />
          </details>
        )}
      </div>
    </main>
  );
}

function Login() {
  const [message, setMessage] = useState("");
  const [offline, setOffline] = useState(false);
  const [google, setGoogle] = useState(false);
  const [opening, setOpening] = useState(false);
  async function openGoogle() {
    setOpening(true);
    setMessage("");
    try {
      const { error } = await supabase!.auth.signInWithOAuth({
        provider: "google",
        options: { redirectTo: location.origin + "/account" + location.search },
      });
      if (error) throw error;
    } catch {
      setOpening(false);
      setMessage("Google sign-in couldn’t open. Try again or use email.");
    }
  }
  async function check() {
    try {
      const response = await fetch(process.env.NEXT_PUBLIC_SUPABASE_URL + "/auth/v1/settings", {
        headers: { apikey: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY! },
        signal: AbortSignal.timeout(6000),
      });
      setOffline(!response.ok);
      if (response.ok) setGoogle((await response.json()).external?.google === true);
    } catch {
      setOffline(true);
    }
  }
  useEffect(() => {
    void check();
    const params = new URLSearchParams(location.hash.slice(1));
    if (params.has("error") || new URLSearchParams(location.search).has("error")) {
      setMessage(
        params.get("error_code") === "otp_expired"
          ? "This email link expired or was already used. Request a fresh link."
          : "Sign-in didn’t finish. Please try again.",
      );
    }
    const reset = () => setOpening(false);
    window.addEventListener("pageshow", reset);
    return () => window.removeEventListener("pageshow", reset);
  }, []);
  if (offline)
    return (
      <section className="panel">
        <h2>Sign-in unavailable</h2>
        <p role="alert">
          Pokerbook can’t reach the account service. Shared tables and friends are unavailable. You can
          still log results here.
        </p>
        <button
          className="action"
          onClick={() => {
            setOffline(false);
            void check();
          }}
        >
          Retry connection
        </button>
      </section>
    );
  return (
    <section className="panel guestLogin">
      <small>Player account</small>
      <h2>Sign in</h2>
      <p>Sign in to join clubs and track your games. Local entries stay on this browser.</p>
      {google && (
        <div className="googleLogin">
          <button type="button" disabled={opening} onClick={openGoogle}>
            {opening ? "Opening Google…" : "Continue with Google"}
          </button>
          <span>or use email</span>
        </div>
      )}
      <form
        onSubmit={async (e) => {
          e.preventDefault();
          setMessage("Sending…");
          const email = String(new FormData(e.currentTarget).get("email"));
          const { error } = await supabase!.auth.signInWithOtp({
            email,
            options: { emailRedirectTo: location.origin + location.pathname + location.search },
          });
          setMessage(
            error
              ? error.status === 429
                ? "Email limit reached. Please try again in an hour."
                : "Couldn’t send a link. Check your email address and try again later."
              : "Check your inbox for a sign-in link.",
          );
        }}
      >
        <input
          required
          type="email"
          name="email"
          placeholder="Email address"
          aria-label="Email address"
        />
        <button className="action" disabled={message === "Sending…"}>
          Email me a link
        </button>
      </form>
      <p role="status">{message}</p>
    </section>
  );
}

function Dashboard({ onProfile }: { onProfile: (profile: Profile | null) => void }) {
  const db = supabase!;
  const [handle, setHandle] = useState<string | null>();
  const [editing, setEditing] = useState(false);
  const [person, setPerson] = useState<Profile>();
  const [friends, setFriends] = useState<Profile[]>([]);
  const [filter, setFilter] = useState<string | null>(null);
  const [games, setGames] = useState<Game[]>([]);
  const [requests, setRequests] = useState<RequestRow[]>([]);
  const [board, setBoard] = useState<Rank[]>([]);
  const [playing, setPlaying] = useState<Game[]>([]);
  const [message, setMessage] = useState("");

  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const [tab, setTab] = useState("History");
  const [loadError, setLoadError] = useState(false);

  useEffect(() => {
    let active = true;
    const signal = AbortSignal.timeout(15000);
    setLoadError(false);
    async function load() {
      const profile = await db
        .from("pb_profiles")
        .select("handle,display_name,avatar")
        .abortSignal(signal)
        .maybeSingle();
      if (!active) return;
      if (profile.error) throw profile.error;
      setPerson(profile.data ?? undefined);
      onProfile(profile.data);
      setHandle(profile.data?.handle ?? null);
      if (!profile.data) return;
      if (new URLSearchParams(location.search).get("next") === "invite") {
        const token = sessionStorage.getItem("pokerbook.invite");
        location.replace(token ? "/invite#" + encodeURIComponent(token) : "/invite");
        return;
      }
      if (new URLSearchParams(location.search).get("next") === "clubs") {
        location.replace("/clubs");
        return;
      }
      const table = new URLSearchParams(location.search).get("join");
      if (table && /^[a-f0-9-]{36}$/i.test(table)) {
        location.replace("/session/" + table);
        return;
      }
      const [history, links, ranks, cards] = await Promise.all([
        allGames(db, signal),
        db.from("pb_requests").select("sender,recipient").abortSignal(signal),
        db.rpc("pb_board").abortSignal(signal),
        db.rpc("pb_profile_cards").abortSignal(signal),
      ]);
      if (!active) return;
      if (links.error || ranks.error || cards.error) throw new Error("Account read failed");
      const linked = history.filter((g) => g.sessions && g.players);
      setPlaying(linked.filter((g) => g.sessions.status === "active"));
      setGames(
        linked
          .filter((g) => g.sessions.status === "ended" && g.players.final_chips !== null)
          .sort(
            (a, b) =>
              (Date.parse(b.sessions.ended_at ?? "") || 0) -
              (Date.parse(a.sessions.ended_at ?? "") || 0),
          ),
      );
      setRequests(links.data);
      setBoard(ranks.data);
      setFriends(cards.data ?? []);
    }
    void load().catch(() => {
      if (active) setLoadError(true);
    });
    return () => {
      active = false;
    };
  }, [db, revision, onProfile]);

  useEffect(() => {
    const update = () => {
      if (!document.hidden) refresh((n) => n + 1);
    };
    window.addEventListener("focus", update);
    const timer = playing.length ? setInterval(update, 15000) : undefined;
    return () => {
      window.removeEventListener("focus", update);
      clearInterval(timer);
    };
  }, [playing.length]);

  async function save(query: {
    abortSignal(signal: AbortSignal): PromiseLike<{ error: { code: string } | null }>;
  }) {
    if (busy) return;
    setBusy(true);
    setMessage("Saving…");
    try {
      const { error } = await query.abortSignal(AbortSignal.timeout(15000));
      if (error) {
        if (error.code === "23505" && !handle) {
          // A previous request may already have created this user's profile.
          refresh((n) => n + 1);
        }
        setMessage(
          error.code === "23505"
            ? "Already saved or handle taken."
            : error.code === "23503"
              ? "Check that handle or game."
              : "Couldn’t confirm the save. Refresh before retrying.",
        );
        return;
      }

      setMessage(handle ? "Changes saved." : "Profile created.");
      refresh((n) => n + 1);
    } catch {
      setMessage("Couldn’t confirm the save. Refresh before retrying.");
    } finally {
      setBusy(false);
    }
  }
  function invite(recipient: string) {
    if (recipient === handle) {
      setMessage("Enter a friend’s handle.");
      return;
    }
    void save(db.from("pb_requests").insert({ sender: handle, recipient }));
  }
  const stats = playerStats(games);
  const { results, wins } = stats;
  const selected = filter && stats.months.has(filter) ? filter : null;
  const visibleGames = selected ? games.filter((g) => monthOf(g.sessions.ended_at) === selected) : games;
  const findProfile = (h: string) => (h === handle ? person : friends.find((f) => f.handle === h));
  const contacts = Array.from(
    new Set(requests.map((r) => (r.sender === handle ? r.recipient : r.sender))),
  );
  return (
    <section className="panel">
      <div className="memberTop">
        {handle ? <Identity handle={handle} profile={person} /> : <strong>Player account</strong>}
        <div className="profileActions">
          {person && !editing && (
            <button
              className="action"
              onClick={() => {
                setEditing(true);
                setMessage("");
              }}
            >
              Edit profile
            </button>
          )}
          <button
            className="action grow-0"
            onClick={async () => {
              const { error } = await db.auth.signOut({ scope: "local" });
              if (error) setMessage(error.message);
            }}
          >
            Sign out
          </button>
        </div>
      </div>
      {editing && person && (
        <ProfileEditor
          profile={person}
          onClose={() => setEditing(false)}
          onSaved={(profile) => {
            setPerson(profile);
            onProfile(profile);
            setEditing(false);
            setMessage("Profile saved.");
            refresh((n) => n + 1);
          }}
        />
      )}
      {message && <p role="status">{message}</p>}
      {loadError && (
        <div role="alert">
          Couldn’t refresh your account.{" "}
          <button className="action" onClick={() => refresh((n) => n + 1)}>
            Retry
          </button>
        </div>
      )}
      {handle === undefined && !loadError && <p>Loading your profile…</p>}
      <fieldset disabled={busy} className="min-w-0">
        {handle === null && (
          <>
            <h2>Choose your handle</h2>
            <p>
              Friends can find you by this permanent handle. Use 3–20 lowercase letters, digits or
              underscores.
            </p>
          </>
        )}
        {handle && (
          <>
            <div className="accountTabs">
              {["History", "Friends", "Leaderboard"].map((label) => (
                <button
                  type="button"
                  key={label}
                  aria-pressed={tab === label}
                  onClick={() => {
                    setTab(label);
                    setMessage("");
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
            {tab === "History" && (
              <>
                {games.length ? (
                  <>
                    <header className="pageBand performance">
                      <div>
                        <small>Lifetime net</small>
                        <h1 style={{ color: stats.net < 0 ? "var(--neg)" : "var(--gold)" }}>
                          {formatPnL(stats.net)}
                        </h1>
                        <p>
                          {plural(games.length, "game")} · {plural(wins, "win")}
                          {` · ${Math.round((100 * wins) / games.length)}% win rate`}
                        </p>
                      </div>
                      {games.length > 1 && <Trend results={results} />}
                    </header>
                    <Performance stats={stats} selected={selected} onSelect={setFilter} />
                  </>
                ) : (
                  <section className="firstGame">
                    <div>
                      <h1>
                        {playing.length ? "Your first game is underway" : "Your first game starts here"}
                      </h1>
                      <p>Finish a linked game to see your net, win rate and returns.</p>
                    </div>
                    <Link
                      className="goldAction"
                      href={playing.length ? "/session/" + playing[0].session_id : "/"}
                    >
                      {playing.length ? "Resume session" : "Start or join a game"} →
                    </Link>
                  </section>
                )}
                {playing.length > 0 && (
                  <>
                    <h2>In progress</h2>
                    {playing.map((g) => (
                      <div className="entry savedGame" key={g.session_id}>
                        <Link href={`/session/${g.session_id}`}>
                          {g.sessions.name || "Home game"} →
                          <small>{g.players.name} · Tracking automatically</small>
                        </Link>
                      </div>
                    ))}
                  </>
                )}
                {games.length > 0 && <h2>Game history</h2>}
                {selected && (
                  <button className="filterChip" onClick={() => setFilter(null)}>
                    Clear {selected} filter ×
                  </button>
                )}
                {visibleGames.map(({ session_id, sessions: s, players: p }) => (
                  <div className="entry savedGame" key={session_id}>
                    <Link href={`/session/${session_id}/summary`}>
                      {s.name || "Home game"}
                      <small>
                        {p.name} ·{" "}
                        {s.ended_at &&
                          new Date(s.ended_at).toLocaleDateString("en-IN", {
                            timeZone: "Asia/Kolkata",
                            day: "numeric",
                            month: "short",
                            year: "numeric",
                          })}{" "}
                        · In {formatCurrency(p.total_buy_ins * s.buy_in_amount)}
                      </small>
                    </Link>
                    <strong>
                      {formatPnL((p.final_chips ?? 0) - p.total_buy_ins * s.buy_in_amount)}
                    </strong>
                    <button
                      onClick={() => {
                        if (
                          confirm(
                            "Remove this result from your history? The shared table will stay available.",
                          )
                        )
                          void save(db.from("pb_games").delete().eq("session_id", session_id));
                      }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
              </>
            )}
            {tab === "Leaderboard" && (
              <>
                <h2>Friends leaderboard</h2>
                <p>
                  Mutual friends see your name, photo, wins and games. Each positive result counts as a
                  win.
                </p>
                {board.map((r, i) => (
                  <div className="entry" key={r.handle}>
                    <span className="identity">
                      <b>{i + 1}</b>
                      <Identity handle={r.handle} profile={findProfile(r.handle)} />
                    </span>
                    <strong>
                      {plural(r.wins, "win")} · {plural(r.games, "game")}
                    </strong>
                  </div>
                ))}
              </>
            )}
            {tab === "Friends" && (
              <>
                <h2>Friends</h2>
                <p>
                  Enter a friend’s handle to invite them. Accept to share your name, photo and win
                  totals.
                </p>
              </>
            )}
          </>
        )}
        {(handle === null || (handle && tab === "Friends")) && (
          <form
            key={handle ?? "create"}
            onSubmit={(e) => {
              e.preventDefault();
              const name = String(new FormData(e.currentTarget).get("handle"));
              if (handle) invite(name);
              else void save(db.from("pb_profiles").insert({ handle: name }));
            }}
          >
            <input
              required
              name="handle"
              aria-label="Handle"
              placeholder={handle ? "Friend’s handle" : "Your handle"}
              pattern="[a-z0-9_]{3,20}"
              autoCapitalize="none"
            />
            <button className="action">{handle ? "Send request" : "Create profile"}</button>
          </form>
        )}
        {tab === "Friends" && !contacts.length && <p>No friends or pending requests yet.</p>}
        {tab === "Friends" &&
          contacts.map((name) => {
            const sent = requests.some((r) => r.recipient === name);
            const received = requests.some((r) => r.sender === name);
            return (
              <div className="entry" key={name}>
                <Identity handle={name} profile={findProfile(name)} />
                {!sent && <button onClick={() => invite(name)}>Accept</button>}
                <button
                  onClick={() =>
                    void save(
                      db.from("pb_requests").delete().or(`sender.eq.${name},recipient.eq.${name}`),
                    )
                  }
                >
                  {sent ? (received ? "Unfriend" : "Cancel request") : "Decline"}
                </button>
              </div>
            );
          })}
      </fieldset>
    </section>
  );
}
