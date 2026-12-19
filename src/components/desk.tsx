"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { formatPnL, formatCurrency, plural } from "@/lib/format";
import { supabase } from "@/lib/supabase";

import { PlayerAvatar } from "./ui/avatar";
import type { Profile } from "@/app/account/profile-editor";

type NavProps = {
  accountProfile?: Profile | null;
  onProfile?: (profile: Profile | null) => void;
};

export function Nav({ accountProfile, onProfile }: NavProps) {
  const path = usePathname();
  const [user, setUser] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<Profile | null>(null);
  const signed = !!user;
  const profile = signed ? (accountProfile === undefined ? loaded : accountProfile) : null;
  useEffect(() => {
    const listener = supabase?.auth.onAuthStateChange((_, session) => setUser(session?.user.id ?? null));
    return () => listener?.data.subscription.unsubscribe();
  }, []);
  useEffect(() => {
    // My Games already loads the profile for its editor.
    if (accountProfile !== undefined) return;
    if (!user || !supabase) {
      setLoaded(null);
      onProfile?.(null);
      return;
    }
    const controller = new AbortController();
    void supabase
      .from("pb_profiles")
      .select("handle,display_name,avatar")
      .abortSignal(controller.signal)
      .maybeSingle()
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        setLoaded(data);
        onProfile?.(data);
      });
    return () => controller.abort();
  }, [user, accountProfile, onProfile]);
  return (
    <nav className="loungeNav" aria-label="Main">
      <Link className="wordmark" href="/" aria-label="Pokerbook">
        <svg
          viewBox="0 0 34 30"
          width="31"
          height="28"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.45"
          strokeLinejoin="round"
        >
          <path d="M3 7H1v18q9-2 16 3 7-5 16-3V7h-2M15 6Q11 3 5 3v18q7 0 12 4 5-4 12-4V3q-6 0-10 3" />
          <path
            fill="currentColor"
            stroke="none"
            d="M17 7C14 11 10 13 10 16c0 4 5 4 6 2l-1 4h4l-1-4c2 2 6 2 6-2 0-3-4-5-7-9Z"
          />
        </svg>
        <span>
          Poker<b>book</b>
        </span>
      </Link>
      <div className="destinations">
        {[
          ["/", "Game Room"],
          ["/account", "My Games"],
          ["/clubs", "Clubs"],
          ["/practice", "Practice"],
        ].map(([url, label]) => (
          <Link
            key={url}
            href={url}
            aria-current={
              path === url || (url === "/" && (path === "/new" || path.startsWith("/session/")))
                ? "page"
                : undefined
            }
          >
            {label}
          </Link>
        ))}
      </div>
      <Link href="/account#login" className="userPill" aria-label={signed ? "Account" : "Sign in"}>
        {profile ? (
          <PlayerAvatar name={profile.display_name || profile.handle} photo={profile.avatar} />
        ) : (
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.7"
            aria-hidden="true"
          >
            <circle cx="12" cy="8" r="4" />
            <path d="M4 21v-2c0-7 16-7 16 0v2" />
          </svg>
        )}
        <span>{profile ? "@" + profile.handle : signed ? "Account" : "Sign in"}</span>
      </Link>
      <Link className="goldAction" href="/new">
        <span aria-hidden="true">＋</span> New Session
      </Link>
    </nav>
  );
}

export type Result = { id: string; name: string; date: string; paid: number; out: number };
const key = "pokerbook.results.v1";
function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
export function Log({
  compact = false,
  onResults,
}: {
  compact?: boolean;
  onResults?: (rows: Result[]) => void;
}) {
  const [rows, setRows] = useState<Result[]>([]);
  const [open, setOpen] = useState(false);
  const [blocked, setBlocked] = useState(false);
  useEffect(() => {
    function read() {
      try {
        setRows(JSON.parse(localStorage.getItem(key) ?? "[]"));
      } catch {
        setBlocked(true);
      }
    }
    read();
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, []);
  useEffect(() => {
    onResults?.(rows);
  }, [rows, onResults]);
  function save(next: Result[]) {
    try {
      localStorage.setItem(key, JSON.stringify(next));
      setRows(next);
      setOpen(false);
    } catch {
      setBlocked(true);
    }
  }
  return (
    <section className="log">
      <div className="logHead">
        <h2>{compact ? "Recent results" : "My games"}</h2>
        <button className="outlineBtn" onClick={() => setOpen(!open)}>
          {open ? "Cancel" : "+ Log result"}
        </button>
      </div>
      <p>Local records are visible to anyone using this browser.</p>
      {blocked && <p role="alert">Storage unavailable. Your changes couldn’t be saved.</p>}
      {open && (
        <form
          className="record"
          onSubmit={(e) => {
            e.preventDefault();
            const data = new FormData(e.currentTarget);
            save(
              [
                {
                  id: crypto.randomUUID(),
                  name: String(data.get("name")).trim() || "Home game",
                  date: String(data.get("date")),
                  paid: Number(data.get("paid")),
                  out: Number(data.get("out")),
                },
                ...rows,
              ].sort((a, b) => b.date.localeCompare(a.date)),
            );
          }}
        >
          <label>
            Game
            <input name="name" placeholder="Friday night" maxLength={60} />
          </label>
          <label>
            Date
            <input type="date" required name="date" defaultValue={today()} max={today()} />
          </label>
          <label>
            Total buy-in (₹)
            <input required name="paid" type="number" min="1" max="999999999" />
          </label>
          <label>
            Cash-out (₹)
            <input required name="out" type="number" min="0" max="999999999" />
          </label>
          <button className="solid">Save result</button>
        </form>
      )}
      {rows.length > 0 ? (
        <div className="book">
          <div className="totals">
            <span>{plural(rows.length, "game")}</span>
            <span>{plural(rows.filter((r) => r.out > r.paid).length, "win")}</span>
            <strong>Net {formatPnL(rows.reduce((n, r) => n + r.out - r.paid, 0))}</strong>
          </div>
          {rows.slice(0, compact ? 3 : undefined).map((r) => (
            <div className="line" key={r.id}>
              <div>
                {r.name}
                <small>
                  {r.date} · In {formatCurrency(r.paid)} · Out {formatCurrency(r.out)}
                </small>
              </div>
              <strong style={{ color: r.out < r.paid ? "var(--neg)" : "var(--pos)" }}>
                {formatPnL(r.out - r.paid)}
              </strong>
              {!compact && (
                <button
                  onClick={() => {
                    if (confirm("Remove this local result?")) save(rows.filter((x) => x.id !== r.id));
                  }}
                >
                  Remove
                </button>
              )}
            </div>
          ))}
          {compact && <Link href="/account">View all games →</Link>}
        </div>
      ) : (
        !open && (
          <div className="emptyBook">
            <span aria-hidden="true">♧</span>
            <div>
              <strong>No games logged yet</strong>
              <small>Add a buy-in and cash-out to track your wins and losses.</small>
            </div>
          </div>
        )
      )}
    </section>
  );
}
