"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { formatPnL, formatCurrency, plural } from "@/lib/format";
import { supabase } from "@/lib/supabase";

export function Nav() {
  const path = usePathname();
  const [signed, setSigned] = useState(false);
  useEffect(() => {
    const listener = supabase?.auth.onAuthStateChange((_, session) => setSigned(!!session));
    return () => listener?.data.subscription.unsubscribe();
  }, []);
  return (
    <nav className="deskNav">
      <Link className="brand" href="/">
        <svg
          viewBox="0 0 40 44"
          width="38"
          height="44"
          aria-hidden="true"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
        >
          <path d="M20 2C14 11 2 16 2 25A10 10 0 0 0 18 33Q18 38 13 41H27Q22 38 22 33A10 10 0 0 0 38 25C38 16 26 11 20 2Z" />
          <path
            fill="currentColor"
            stroke="none"
            d="M20 10C16 16 8 20 8 25A6 6 0 0 0 20 25A6 6 0 0 0 32 25C32 20 24 16 20 10Z"
          />
        </svg>
        Pokerbook
      </Link>
      {path !== "/" && path !== "/new" && !path.startsWith("/session/") && (
        <Link className="navHost solid" href="/new">
          ＋ New session
        </Link>
      )}
      <div>
        {[
          ["/", "Game room"],
          ["/account", "My games"],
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
            <svg
              aria-hidden="true"
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinejoin="round"
            >
              <path
                d={
                  url === "/"
                    ? "M3 10L12 3 21 10V21H14V14H10V21H3Z"
                    : url === "/account"
                      ? "M3 3V21H22M8 17V11M13 17V5M18 17V8"
                      : url === "/clubs"
                        ? "M15 8A4 4 0 1 1 7 8 4 4 0 1 1 15 8M3 21V19Q3 15 11 15T19 19V21M18 4Q24 8 18 12M19 15Q23 16 23 21"
                        : "M12 2L21 12 12 22 3 12ZM12 8L15 12 12 16 9 12Z"
                }
              />
            </svg>
            {label}
          </Link>
        ))}
      </div>
      <Link href="/account#login" className="sign" aria-label={signed ? "Account" : "Sign in"}>
        <svg
          width="19"
          height="19"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          aria-hidden="true"
        >
          <circle cx="12" cy="8" r="4" />
          <path d="M4 21v-2c0-7 16-7 16 0v2" />
        </svg>
        {signed ? "Account" : "Sign in"}
      </Link>
    </nav>
  );
}

type Result = { id: string; name: string; date: string; paid: number; out: number };
const key = "pokerbook.results.v1";
function today() {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
}
export function Log({ compact = false }: { compact?: boolean }) {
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
