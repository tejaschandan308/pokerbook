# Pokerbook

buy-ins, cash-outs, and clean settlements for home poker nights.

A host starts a session with a 4-digit PIN, taps buy-ins during the night, enters final chip counts, and everyone gets a "who pays whom" summary. Anyone with the link can follow along read-only. Editing needs the host PIN.

## Stack

Next.js 15 (App Router) · React 19 · TypeScript · Tailwind 4 · Framer Motion · Supabase (Postgres, RPCs, Realtime) · Vercel.

## Architecture

```
src/app/
  page.tsx                      Home
  new/                          Create session (buy-in, PIN, roster)
  s/[code]/page.tsx             Short invite link → redirects to the session
  session/[id]/session-view.tsx Active session (buy-ins, add/remove players)
  session/[id]/end/             Final count (chip entry, save & end)
  session/[id]/summary/         P&L standing + settle-up
src/hooks/
  use-live-session.ts           Loads a session and keeps it current across tabs/devices
  use-host-access.ts            Verifies a stored host PIN with the server before showing edit controls
src/lib/                        Pure, unit-tested logic (no React)
  settlements.ts                Greedy settle-up by player ID + conservation checker
  final-count.ts                Chip parsing, totals/mismatch, even-split correction plan
  finalise.ts                   Save-counts-then-end orchestration with revalidation and retry
  host-access.ts                PIN verification decision logic
  create-session.ts             One-call session creation with short-code retry
  player-names.ts               Trimmed, case-insensitive duplicate checks
  share.ts                      Share / copy with honest outcomes
  freshness.ts                  Stops stale responses overwriting newer data
src/components/ui/              Shared UI (header, dialog, PIN dialog, stat card, …)
supabase/migrations/            Applied SQL (run manually in the Supabase SQL editor)
supabase/pending/               Prepared but NOT applied SQL. See its README.
tests/unit/                     node:test unit tests (run as TypeScript by Node 24)
tests/e2e/                      Mocked browser checks + screenshot capture
tests/db/                       Local PostgreSQL (PGlite) acceptance checks for the pending SQL
```

**Access model.** The host PIN is checked server-side inside `SECURITY DEFINER` RPCs (`adjust_player_buy_in`, `add_player_with_pin`, `finalize_session_with_pin`, …). Session creation is one RPC (`create_session_with_players`). The browser stores the PIN only for convenience and re-verifies it via `verify_session_pin` before showing edit controls. UI state is never authorisation.

> **Security status: do not treat the hosted database as protected yet.** Metadata the owner supplied on 12 Oct 2026 shows `anon` can read `sessions.host_pin` and write both tables directly (RLS is an open `USING (true)` policy). The hardening SQL in `supabase/pending/` is **not applied**; until the cutover file is, the exposure remains. Even after it, session and player reads stay public by design and a four-digit PIN is not strong authentication. See `supabase/pending/README.md`.

**Live updates.** Realtime events are only "refresh now" signals; the app always refetches authoritative rows. Signals come from Postgres changes on `players` (only if that table is in the Realtime publication), broadcast pings that Pokerbook sends after each edit, and refreshes on focus, reconnect and a timer.

**Design.** "Felt Night", dark only. Tokens live in `src/app/globals.css`. See `CONTEXT.md` before changing any UI.

## Setup

Requires Node 24+ (tests use Node's built-in TypeScript support).

```bash
npm install
cp .env.example .env.local   # then fill in the two values below
npm run dev                  # http://localhost:3000
```

`.env.local`:

```
NEXT_PUBLIC_SUPABASE_URL=https://<project>.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=<anon public key>
```

If these are missing, the app shows a generic "can't reach the table" message, and in development a console warning points here.

Database changes are applied by hand: run files from `supabase/migrations/` in order in the Supabase SQL editor.

**Release gates:** this client creates sessions only through `create_session_with_players` and saves final counts only through `finalize_session_with_pin`, both in `supabase/pending/`. If either is missing the app refuses safely and keeps the host's input, but hosts can't start or end a game. Install and verify the database side *before* deploying this client, and apply the restrictive cutover only after. Installing SQL and deploying the client are separate steps. See `supabase/pending/README.md` for the order, checks, compatibility and rollback.

## Checks

| Command | What it runs |
| --- | --- |
| `npm run lint` | ESLint |
| `npm run typecheck` | `tsc --noEmit` |
| `npm test` | Unit tests (settlements, names, final count, finalisation, creation, PIN access, share, freshness) |
| `npm run test:db` | Applies `supabase/migrations/` and `supabase/pending/` to a local in-process PostgreSQL (PGlite) over a **reconstructed** schema and tests them as the real `anon` / `authenticated` roles with synthetic data. Proves the proposed configuration locally only. Not the hosted database. |
| `npm run build` | Production build |
| `npm run check` | All of the above |
| `npm run e2e:build` then `npm run test:e2e` | Browser checks in installed Chrome/Edge against an **in-memory Supabase mock** (`tests/e2e/mock-supabase.mjs`) that refuses direct table writes and `host_pin` reads. Never touches a real project. |
| `npm run screenshots` | Captures key screens at 320/390/768/1440px into `docs/qa/screenshots/after` |

`e2e:build` builds `.next` against the mock. Run `npm run build` afterwards before deploying or using `npm start` locally. Set `POKERBOOK_CHROME` if Chrome/Edge isn't in a standard location.
