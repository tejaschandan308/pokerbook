"use client";
import { useState, useEffect, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { Nav } from "@/components/desk";
import { supabase } from "@/lib/supabase";
import { createSession } from "@/lib/create-session";
import { generateSessionCode } from "@/lib/session-links";
import { storePin } from "@/lib/pin-auth";
import { formatCurrency } from "@/lib/format";
import { ShareLink } from "./share-link";
import "./clubs.css";

type Club = { id: string; name: string; owner: string | null; accepted: boolean };
type Home = { handle: string; clubs: Club[]; friends: string[] };
type EventInfo = { id: string; name: string; buyin: number; cadence: 0 | 7 | 14; due: string };
type Details = {
  members: { handle: string; games: number; wins: number }[];
  pending: string[];
  series: EventInfo[];
  games: { id: string; name: string; buyin: number; date: string; status: string }[];
};
const repeats = { 0: "Once", 7: "Weekly", 14: "Every two weeks" };
const date = (iso: string) =>
  new Date(iso).toLocaleString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  }) + " IST";
const url = (id: string) => "/clubs?club=" + encodeURIComponent(id);

export default function Clubs() {
  const router = useRouter();
  const [home, setHome] = useState<Home | null>();
  const [current, setCurrent] = useState<{ club: Club; info: Details }>();
  const [panel, setPanel] = useState<"schedule" | "start" | "create" | EventInfo>();
  const [tab, setTab] = useState("Games");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [signed, setSigned] = useState(false);
  const club = current?.club,
    info = current?.info;
  const owner = !!club && club.owner === home?.handle;
  const event = typeof panel === "object" ? panel : undefined;

  async function load() {
    if (!supabase) throw Error("Clubs need a database connection.");
    const {
      data: { session },
    } = await supabase.auth.getSession();
    setSigned(!!session);
    if (!session) {
      setHome(null);
      setCurrent(undefined);
      return;
    }
    const { data, error } = await supabase.rpc("pb_clubs_home");
    if (error) throw Error("Couldn’t load your clubs. Please try again.");
    const found = (data as Home | null)?.clubs.find(
      (c) => c.accepted && c.id === new URLSearchParams(location.search).get("club"),
    );
    if (found) {
      const result = await supabase.rpc("pb_club_details", { p_club: found.id });
      if (result.error) throw Error("This club is unavailable. Check your membership.");
      setCurrent({ club: found, info: result.data });
    } else setCurrent(undefined);
    setHome(data);
  }
  useEffect(() => {
    load().catch((e) => setError(e.message));
    const sub = supabase?.auth.onAuthStateChange((type) => {
      if (type === "SIGNED_OUT") {
        setHome(null);
        setCurrent(undefined);
        setSigned(false);
        setPanel(undefined);
      }
    });
    return () => sub?.data.subscription.unsubscribe();
  }, []);

  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await fn();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Please try again.");
    } finally {
      setBusy(false);
    }
  }
  function action(name: string, data: Record<string, unknown> = {}, id = club?.id) {
    return run(async () => {
      const result = await supabase!.rpc("pb_club_action", {
        p_action: name,
        p_club: id ?? null,
        p_data: data,
      });
      if (result.error)
        throw Error(
          result.error.message === "Choose a future time"
            ? result.error.message
            : "Couldn’t update the club. Refresh to check the latest details.",
        );
      if (name === "create" || name === "accept") {
        location.assign(url(result.data));
        return;
      }
      if (name === "leave") {
        location.assign("/clubs");
        return;
      }
      setPanel(undefined);
      await load();
    });
  }
  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const name = event?.name ?? String(form.get("name")).trim();
    if (!name) {
      setError("Enter a name.");
      return;
    }
    if (panel === "create") return action("create", { name });
    const buyin = event?.buyin ?? Number(form.get("buyin"));
    if (panel === "schedule")
      return action("schedule", {
        name,
        buyin,
        starts: form.get("starts") + "+05:30",
        cadence: Number(form.get("cadence")),
      });
    const players = form.getAll("seat").map(String);
    const pin = String(form.get("pin"));
    return run(async () => {
      if (players.length < 2 || players.length > 10) throw Error("Select 2 to 10 members to play.");
      const result = await createSession(
        { name, buyInAmount: buyin, pin, players },
        (args) =>
          supabase!
            .rpc("pb_start_club_game", {
              ...args,
              p_club: club!.id,
              p_series: event?.id ?? null,
              p_due: event?.due ?? null,
            })
            .single(),
        generateSessionCode,
      );
      if (!result.ok) throw Error("Couldn’t open this table. Refresh to check the schedule and roster.");
      storePin(result.id, pin);
      router.push("/session/" + result.id);
    });
  }
  const invites = home?.clubs.filter((c) => !c.accepted) ?? [];
  const joined = home?.clubs.filter((c) => c.accepted) ?? [];
  const friends =
    home?.friends.filter(
      (h) => !info?.pending.includes(h) && !info?.members.some((m) => m.handle === h),
    ) ?? [];
  const live = info?.games.filter((g) => g.status !== "ended") ?? [];
  const history = info?.games.filter((g) => g.status === "ended") ?? [];
  const games = (rows: Details["games"]) =>
    rows.map((g) => (
      <a
        key={g.id}
        className="clubRow"
        href={"/session/" + g.id + (g.status === "ended" ? "/summary" : "")}
      >
        <div>
          <strong>{g.name}</strong>
          <p>
            {date(g.date)} · {formatCurrency(g.buyin)}
          </p>
        </div>
        <b>{g.status === "ended" ? "Results" : "Join table"} →</b>
      </a>
    ));
  return (
    <main className="desk ledger ledgerSecondary">
      <Nav />
      <div className="wrap clubPage">
        {club && <a href="/clubs">← All clubs</a>}
        <section className="pageBand">
          <div>
            <small>{club ? "Private club" : "Pokerbook  /  Members"}</small>
            <h1>{club?.name ?? "Poker clubs"}</h1>
            <p>
              {club
                ? info!.members.length +
                  " member" +
                  (info!.members.length === 1 ? "" : "s") +
                  " · " +
                  (club.owner ? "Hosted by @" + club.owner : "Host unavailable")
                : home
                  ? "Your private tables, schedules and standings."
                  : "Sign in to create a club or accept an invitation."}
            </p>
          </div>
          {home ? (
            (!club || owner) && (
              <button
                className="solid"
                onClick={() => {
                  setTab("Games");
                  setError("");
                  setPanel(club ? "start" : "create");
                }}
              >
                {club ? "Start game" : "Create club"} →
              </button>
            )
          ) : home === null ? (
            <a className="solid" href="/account?next=clubs#login">
              {signed ? "Set up profile" : "Sign in"} →
            </a>
          ) : null}
        </section>
        {home === null && (
          <section className="clubGuide">
            <div className="clubDeck" aria-hidden="true" />
            <div>
              <h2>Play with your regulars</h2>
              <dl>
                <dt>Private invites</dt>
                <dd>Share a seven-day link on WhatsApp or invite friends by handle.</dd>
                <dt>Recurring games</dt>
                <dd>Schedule a table weekly or every other week.</dd>
                <dt>Club standings</dt>
                <dd>Follow wins and games played across finished tables.</dd>
              </dl>
            </div>
          </section>
        )}
        {home === undefined && !error && <p>Loading clubs…</p>}
        {info && (
          <div className="clubTabs">
            {["Games", "Members", "Leaderboard"].map((t) => (
              <button
                key={t}
                aria-pressed={tab === t}
                onClick={() => {
                  setTab(t);
                  setPanel(undefined);
                  setError("");
                }}
              >
                {t}
              </button>
            ))}
          </div>
        )}
        {error && (
          <div role="alert">
            {error} <a href={club ? url(club.id) : "/clubs"}>Refresh</a>
          </div>
        )}
        <fieldset disabled={busy}>
          {panel && (
            <form className="clubBox" onSubmit={submit} key={event?.id ?? String(panel)}>
              <h2>
                {panel === "create"
                  ? "Create a private club"
                  : panel === "schedule"
                    ? "Schedule a game"
                    : event
                      ? "Start " + event.name
                      : "Start a game"}
              </h2>
              {event ? (
                <p>
                  {date(event.due)} · {formatCurrency(event.buyin)} buy-in
                </p>
              ) : (
                <label>
                  {panel === "create" ? "Club" : "Game"} name
                  <input required name="name" maxLength={60} placeholder="Friday Night Poker" />
                </label>
              )}
              {panel !== "create" && (
                <>
                  {!event && (
                    <label>
                      Buy-in (₹)
                      <input
                        type="number"
                        name="buyin"
                        required
                        min="1"
                        max="1000000"
                        defaultValue="500"
                      />
                    </label>
                  )}
                  {panel === "schedule" ? (
                    <>
                      <label>
                        First game (IST)
                        <input name="starts" required type="datetime-local" />
                      </label>
                      <label>
                        Repeat
                        <select name="cadence" defaultValue="7">
                          {Object.entries(repeats).map(([k, v]) => (
                            <option value={k} key={k}>
                              {v}
                            </option>
                          ))}
                        </select>
                      </label>
                    </>
                  ) : (
                    <>
                      <label>
                        4-digit host PIN
                        <input
                          name="pin"
                          type="password"
                          autoComplete="new-password"
                          inputMode="numeric"
                          required
                          pattern="[0-9]{4}"
                          maxLength={4}
                        />
                      </label>
                      <p>
                        Choose 2–10 players. Each player links their seat by opening the table while
                        signed in.
                      </p>
                      <div className="seats">
                        {info?.members.map((m) => (
                          <label key={m.handle}>
                            <input
                              name="seat"
                              type="checkbox"
                              defaultChecked={m.handle === home?.handle}
                              value={"@" + m.handle}
                            />{" "}
                            @{m.handle}
                          </label>
                        ))}
                      </div>
                    </>
                  )}
                </>
              )}
              <div className="clubActions">
                <button
                  className="solid"
                  disabled={panel !== "create" && panel !== "schedule" && info!.members.length < 2}
                >
                  {panel === "create"
                    ? "Create club"
                    : panel === "schedule"
                      ? "Save schedule"
                      : "Open table"}
                </button>
                <button
                  type="button"
                  className="outlineBtn"
                  onClick={() => {
                    setPanel(undefined);
                    setError("");
                  }}
                >
                  Cancel
                </button>
              </div>
            </form>
          )}
          {home && !club && (
            <div className="clubGrid">
              <section className="clubBox">
                <h2>My clubs</h2>
                {joined.map((c) => (
                  <a className="clubRow" href={url(c.id)} key={c.id}>
                    <span className="clubStamp" aria-hidden="true">
                      {c.name.slice(0, 1).toUpperCase()}
                    </span>
                    <div>
                      <strong>{c.name}</strong>
                      <p>{home.handle === c.owner ? "Owner" : "Member"}</p>
                    </div>
                    <b>Open →</b>
                  </a>
                ))}
                {!joined.length && <p>Create a club, then invite friends from the Members tab.</p>}
              </section>
              <section className="clubBox">
                <h2>Invitations</h2>
                {!invites.length && <p>Invites from your friends will appear here.</p>}
                {invites.map((c) => (
                  <div className="clubRow" key={c.id}>
                    <div>
                      <strong>{c.name}</strong>
                      <p>From @{c.owner}</p>
                    </div>
                    <button className="solid" onClick={() => action("accept", {}, c.id)}>
                      Accept
                    </button>
                    <button onClick={() => action("decline", {}, c.id)}>Decline</button>
                  </div>
                ))}
              </section>
            </div>
          )}
          {info && tab === "Games" && (
            <>
              {owner && info.members.length < 2 && (
                <button
                  className="outlineBtn"
                  onClick={() => {
                    setPanel(undefined);
                    setTab("Members");
                  }}
                >
                  Invite friends to play →
                </button>
              )}
              {live.length > 0 && (
                <section className="clubBox">
                  <h2>Live tables</h2>
                  {games(live)}
                </section>
              )}
              <div className="clubGrid">
                <section className="clubBox">
                  <div className="clubRow">
                    <h2>Upcoming games</h2>
                    {owner && (
                      <button
                        className="outlineBtn"
                        onClick={() => {
                          setPanel("schedule");
                          setError("");
                          window.scrollTo(0, 0);
                        }}
                      >
                        + Schedule
                      </button>
                    )}
                  </div>
                  <p>
                    {!info.series.length ? "No games scheduled yet. " : ""}The host opens each table.
                    Missed repeats roll forward the next day.
                  </p>
                  {info.series.map((e) => (
                    <div key={e.id} className="clubRow">
                      <div>
                        <strong>{e.name}</strong>
                        <p>
                          {date(e.due)}
                          <br />
                          {repeats[e.cadence]} · {formatCurrency(e.buyin)}
                        </p>
                      </div>
                      {owner && (
                        <>
                          <button
                            className="solid"
                            onClick={() => {
                              setPanel(e);
                              window.scrollTo(0, 0);
                            }}
                          >
                            Start
                          </button>
                          <button
                            onClick={() =>
                              confirm("Cancel this schedule and all future repeats?") &&
                              action("cancel", { series: e.id })
                            }
                          >
                            Cancel
                          </button>
                        </>
                      )}
                    </div>
                  ))}
                </section>
                <section className="clubBox">
                  <h2>Past games</h2>
                  {history.length ? games(history) : <p>Finished tables and results will appear here.</p>}
                </section>
              </div>
            </>
          )}
          {info && tab === "Members" && (
            <div className="clubGrid">
              <section className="clubBox">
                <h2>Club members</h2>
                {info.members.map(({ handle }) => (
                  <div className="clubRow" key={handle}>
                    <strong>@{handle}</strong>
                    {handle === club?.owner ? (
                      "Owner"
                    ) : owner ? (
                      <button
                        onClick={() =>
                          confirm(
                            "Remove @" +
                              handle +
                              " from this club? This will also revoke the shared invite link.",
                          ) && action("remove", { handle })
                        }
                      >
                        Remove
                      </button>
                    ) : null}
                  </div>
                ))}
                {!owner && (
                  <button
                    className="outlineBtn"
                    onClick={() =>
                      confirm("Leave this club and lose access to its tables?") && action("leave")
                    }
                  >
                    Leave club
                  </button>
                )}
              </section>
              {owner && (
                <section className="clubBox">
                  <h2>Invite friends</h2>
                  <ShareLink
                    key={info.members.map((m) => m.handle).join(",")}
                    club={club!.id}
                    name={club!.name}
                  />
                  <strong>Invite by handle</strong>
                  <p>
                    Mutual friends receive an invitation in Clubs. <a href="/account">Manage friends →</a>
                  </p>
                  {friends.map((handle) => (
                    <div className="clubRow" key={handle}>
                      <strong>@{handle}</strong>
                      <button className="outlineBtn" onClick={() => action("invite", { handle })}>
                        Invite
                      </button>
                    </div>
                  ))}
                  {info.pending.map((handle) => (
                    <div className="clubRow" key={handle}>
                      <strong>@{handle} · Pending</strong>
                      <button onClick={() => action("remove", { handle })}>Revoke</button>
                    </div>
                  ))}
                </section>
              )}
            </div>
          )}
          {info && tab === "Leaderboard" && (
            <section className="clubBox">
              <h2>Club leaderboard</h2>
              <p>One win for each profitable finish in a linked club game. Ties favour fewer games.</p>
              <table>
                <thead>
                  <tr>
                    <th>Player</th>
                    <th>Games</th>
                    <th>Wins</th>
                  </tr>
                </thead>
                <tbody>
                  {info.members.map((m, i) => (
                    <tr key={m.handle}>
                      <td>
                        {i + 1}. @{m.handle}
                      </td>
                      <td>{m.games}</td>
                      <td>{m.wins}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}
        </fieldset>
      </div>
    </main>
  );
}
