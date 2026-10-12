\# Pokerbook — Project Context for AI Coding Agents



Read this file before making any changes to the codebase.



\## Stack

Next.js + TypeScript + Tailwind + Supabase + Vercel + Framer Motion



\## Project status

A full UI/UX redesign was completed in May 2026. All five pages are 

redesigned and approved. Do NOT redesign or restructure anything 

unless explicitly asked. You are working on top of a finished design.



\## Design system

\- Theme: "Felt Night" — dark mode only, NOT a toggle

\- Background: deep forest green / near-black with green undertone

\- Text: warm cream/off-white on dark surfaces. NEVER use cream as a 

&#x20; surface fill in dark mode — this is the most common mistake.

\- Accent: coral/salmon (#E8896A or similar) for headings, labels, 

&#x20; negative P\&L, COOKED pill

\- Semantic green: for positive P\&L, BIG WIN pill, success states

\- Typography: editorial serif italic for page heroes and player names, 

&#x20; clean sans-serif for body, small uppercase tracked for labels

\- Design tokens live in src/app/globals.css — use them, don't 

&#x20; hardcode colors



\## Shared components (src/components/ui/)

\- app-header.tsx — top bar with POKERBOOK wordmark + right action

\- eyebrow.tsx — small uppercase coral section labels

\- suit-row.tsx — decorative suit icons (NOT for player names)



\## Page-by-page notes



\### Home (src/app/page.tsx)

Hero: "settle the night, not the math." Coral italic + cream serif.

Dark felt background. Suit icons used as decorative ornament only.



\### /new (src/app/new/)

"new session." title: "new" in cream serif, "session." in coral 

italic. Dark form inputs. No suit icons next to player names.



\### Active session (src/app/session/\[id]/)

Session name in large cream serif italic. Dark stat cards + dark 

player cards with chip dot animations. Ghost +1 BUY-IN buttons. 

Atomic increment RPC for buy-in updates — do NOT replace with 

non-atomic updates.



\### /end (src/app/session/\[id]/end/ or similar)

Title: "final" (cream serif) + "count." (coral italic) on two lines.

Player cards: dark surface, BUY-INS uses a three-box control 

(\[-]\[number]\[+] — all three are bordered cells side by side). 

FINAL CHIPS input to the right.

+/- buttons are PIN-gated (host only), atomic via 

adjust\_player\_buy\_in RPC, minimum buy-in count is 1.

Sticky bottom bar handles delta detection and SAVE action. 

visualViewport detection hides bar when keyboard opens — do NOT 

break this.



\### /summary (src/app/session/\[id]/summary/ or similar)

Title: "from chaos," (coral italic) + "to clarity." (cream serif).

Status pills: BIG WIN ▲ (top winner), COOKED ▼ (bottom loser), 

EVEN (₹0). All others get no pill.

P\&L colors: green if positive, coral if negative, muted if zero.

Left accent bar on player rows: green/coral/neutral matching P\&L.

Desktop layout: two-column — THE STANDING (left \~65%) + SETTLE UP 

(right \~35%). Mobile: stacked vertically.



\## Database / Backend

\- Supabase with RLS enabled

\- Key RPCs: increment\_player\_buy\_in (atomic +1), 

&#x20; adjust\_player\_buy\_in (atomic +/- with PIN auth and minimum-1 floor)

\- Migration files in supabase/migrations/

\- After adding any new RPC: user must manually run the migration in 

&#x20; Supabase SQL Editor — agent should NOT run migrations automatically



\## Working patterns

\- Manual git commits — agent should NOT auto-commit or auto-push

\- No TypeScript strict mode issues — keep types clean

\- Test mobile at \~380px viewport width

\- Use env(safe-area-inset-bottom) for any bottom-fixed elements on 

&#x20; mobile (iOS Safari safe area)

\- When fixing mobile layout issues, do NOT change desktop layout

\- If a fix requires restructuring components or large changes, 

&#x20; explain why before proceeding



\## What NOT to do

\- Do NOT redesign or restructure approved pages

\- Do NOT use cream as a surface fill in dark mode

\- Do NOT add suit icons next to player names

\- Do NOT make non-atomic Supabase updates where atomic RPCs exist

\- Do NOT auto-commit or auto-push

\- Do NOT change design tokens in globals.css unless explicitly asked

\- Do NOT touch the visualViewport detection logic in the sticky bar




\## Reliability layer (added Oct 2026, see BUILD\_NOTES.md)

\- Data + live sync: src/hooks/use-live-session.ts (realtime = refetch

&#x20; signal; broadcast pings; focus/poll fallback). Do NOT subscribe to the

&#x20; sessions table (rows contain host\_pin).

\- Edit access: src/hooks/use-host-access.ts verifies the stored PIN via

&#x20; verify\_session\_pin before showing host controls.

\- Pure logic with unit tests lives in src/lib (settlements, final-count,

&#x20; finalise, player-names, share, freshness). Run `npm run check`.

\- Mocked browser checks: `npm run e2e:build && npm run test:e2e`

&#x20; (never hits the real Supabase project; run `npm run build` after).

\- Shared UI: Dialog, PinDialog, StatCard, PageMessage, CopyFallback in

&#x20; src/components/ui. Reuse them instead of re-styling inline.

\- supabase/pending/ holds prepared, NOT applied SQL.

\- Final counts save ONLY via finalize\_session\_with\_pin (one transaction).
Do NOT reintroduce a per-player update\_player\_with\_pin fallback: it
rewrites total\_buy\_ins and can erase a buy-in added on another device.
The pending finalize migration must be live before this client deploys.

\- Final-chip inputs keep raw text; src/lib/final-count.ts classifyChipInput
flags invalid values. Never strip characters to "fix" a number.

\## Access-control correction (12 Oct 2026, NOT applied to the hosted DB)

\- Hosted metadata (supplied by the owner) shows anon can read
sessions.host_pin and write sessions/players directly: a confirmed
configuration blocker, not a reproduced exploit. Fix is prepared in
supabase/pending/ and is NOT applied. Read supabase/pending/README.md first.

\- New client rules: create a session ONLY via the create_session_with_players
RPC (src/lib/create-session.ts). Never insert/update/delete sessions or players
directly, never select host\_pin or `*` from sessions, and list columns
explicitly. The e2e mock refuses all of that on purpose.

\- Release order: preflight (inventory\_checks.sql) -> finalise -> harden RPCs
-> create RPC -> deploy this client -> cutover (restrict\_table\_access).
Until the cutover is applied the exposure remains. Rollback is fix-forward: do
not re-grant anonymous writes or PIN reads to revive an older client.

\- The PIN RPCs are SECURITY DEFINER with search\_path ''. When adding or
changing one: qualify every name, REVOKE from PUBLIC, GRANT EXECUTE to
anon/authenticated only, check the session/player exist, and return no PIN.

\- `npm run test:db` checks the SQL on local PGlite with synthetic data over a
RECONSTRUCTED schema (tests/db/base-schema.sql). It proves nothing about the
hosted project, Realtime or real concurrency.

\- Public reads stay public by design. A 4-digit PIN is not strong auth and is
not throttled. Legacy update\_player\_with\_pin still exists and can overwrite a
newer buy-in from an old tab. The baseline (be90916) never called
finalize\_session\_with\_pin; only the uncommitted atomic-first client does.
