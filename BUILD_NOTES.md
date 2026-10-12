# Build notes: reliability and polish pass (11 Oct 2026)

> A second pass on the same day fixed two data-safety issues found by an independent review. See **Follow-up: data-safety fixes** below. Statements in the first-pass sections that the follow-up changed are marked *(updated)*.

All changes are local and uncommitted. Nothing was deployed, no SQL was run against any Supabase project, no paid services were used, and no real sessions were read or changed. Framework versions are unchanged. The only new dependency is `playwright-core@1.63.0` (dev), which drives the installed Chrome for checks.

## What changed

### Reliability

1. **Copy and share never fail silently.** `src/lib/share.ts` returns `shared | copied | cancelled | failed`.
   - Copy falls back from the clipboard API to `execCommand`.
   - If both fail, a pre-selected read-only field shows the invite link (session page) or the settlement text (summary).
   - Dismissing the native share sheet is treated as a cancel, not an error.
2. **The active session stays current across tabs and devices.** `src/hooks/use-live-session.ts` treats every realtime event as a signal to refetch. It doesn't trust payloads.
   - Signals: `players` INSERT/UPDATE (filtered by session); `players` DELETE (unfiltered, since Supabase can't filter DELETE, then matched against ids on screen); broadcast "refresh" pings that Pokerbook sends after every edit (these need no database config).
   - Fallbacks: refresh on focus, visibility, `online` and re-subscribe; polling every 8s when realtime is down or 30s when it's up.
   - A freshness gate (`src/lib/freshness.ts`) drops responses that are older than data already shown. Channels and listeners are cleaned up on unmount.
   - The header says `live`, `auto-refreshing` or `offline · showing last update`. "Live" only means the channel joined.
   - `sessions` is deliberately not subscribed, because its rows contain `host_pin`. Session ending reaches other devices through the broadcast ping or the next refresh.
3. **Edit access is verified, not inferred.** `src/hooks/use-host-access.ts` and `src/lib/host-access.ts`:
   - A stored PIN goes through `verify_session_pin` before any edit control appears. Wrong or malformed values are cleared, and the page drops to view-only with "Your saved PIN no longer works" and an unlock button.
   - A network failure leaves you view-only with a retry, but keeps the PIN.
   - Previously, a failed `session_has_pin` call made everyone a host in the UI. Now it doesn't.
   - If any write returns `invalid pin`, the page drops to view-only.
   - Final count now shows an in-page "host PIN needed" screen with an unlock route instead of silently redirecting.
4. **Names are validated the same way everywhere.** `src/lib/player-names.ts` trims, collapses spaces and compares case-insensitively.
   - New session flags each duplicate or blank row inline (`aria-invalid` and `aria-describedby`, with focus moved to it).
   - Adding a player mid-game uses the same rule. Player IDs remain the settlement identity.
5. **Money and counts stay truthful.**
   - *(updated)* Final-chip inputs keep exactly what was typed. Anything that isn't a whole, non-negative rupee amount up to ₹99,99,99,999 is flagged on the field and blocks saving. The first pass stripped non-digits instead, which turned `-500` into `500`.
   - Saving stays blocked until every count is entered and totals match the bank, and the status line names who's missing.
   - The old "divide equally" (which clamped to 0 and could leave a mismatch) is now **"review even split…"**. It opens a dialog previewing each player's from → to change. It only applies on confirm, and it refuses with "would put X below ₹0" instead of clamping. The delta is recomputed from the applied values.
   - `computeSettlements`: the comment no longer claims a global minimum. It throws on unbalanced or non-integer input, breaks ties by ID, and sits beside a `checkSettlements` conservation checker.
6. **Finalisation handles failure.** `src/lib/finalise.ts` runs these steps in order:
   1. Revalidate the server state.
   2. Refuse if players or buy-ins changed elsewhere, refreshing the screen to show what changed.
   3. *(updated)* Save through the atomic `finalize_session_with_pin` RPC only. The per-player fallback was removed.
   4. Re-read and confirm every saved count.
   5. End the session, then confirm it ended.
   - Each failure stage gets its own message. Entered counts are kept, the button becomes "try again.", and the page never navigates to the summary on failure.
   - Retrying is idempotent: every write sets absolute values.
   - Editing an already-ended session no longer calls `end_session_with_pin`. Before, that reset `ended_at` on every edit.
   - `adjust_player_buy_in` stays the only buy-in write path. Buy-ins on the final-count screen are now live server values, not a stale local copy.
   - *(updated)* **Without the pending migration, final counts can't be saved at all.** See the follow-up.

### Polish (same compositions, tokens and components)

- **Active session:**
  - Player cards are about 40px shorter. Dots now share the controls row, and the empty "BUY-INS" row is gone for viewers.
  - Names wrap instead of truncating.
  - Buy-in controls are 44px, and the remove button has a 44px hit area.
  - Pending taps pulse; failed taps show an error on that card.
  - Viewers get a "view only" panel with "unlock to edit."; the header reads `editing` or `view only`.
  - Copy invite link is available to viewers too.
- **Final count:**
  - The bordered `[-] [count] [+]` stepper is kept and grown to 44px.
  - The sticky bar now also carries "save & end session." when counts match. It's still hidden while the keyboard is open; the visualViewport effect is copied verbatim.
  - Safe-area padding is kept.
- **Summary:**
  - "Settle up" comes first in the DOM and on phones. Desktop keeps the two columns, standing left (~62%) and settle-up right (verified by test).
  - Unbalanced or incomplete tables show "settle-up is on hold" with the exact reason (who's missing, or "short by ₹X") plus "fix the counts." for the host, or "ask the host" with an unlock link for viewers.
  - All-even says "No payments needed."
  - Toggles are 44px with `aria-pressed`, and React keys are now player IDs (they were names).
- **Shared:**
  - `StatCard` (same serif value everywhere, labels wrap rather than clip, value scales on phones), `Dialog`, `PinDialog`, `PageMessage` and `CopyFallback`.
  - The header wordmark links home.
  - Raw implementation messages like "supabase keys are missing." are gone; setup hints go to the dev console and the README.
- **Accessibility:**
  - Dialogs use `role="dialog"`, `aria-modal`, labelled titles, a focus trap, Escape to close and focus restore.
  - Visible `:focus-visible` outline, icon buttons are labelled, errors are associated with fields, and there's a polite live region for buy-in, add and remove announcements.
  - The add-player tile is now a real `<button>`.
  - Framer Motion follows the OS reduced-motion setting (`MotionConfig reducedMotion="user"`), with a CSS fallback for transitions.

## Verification

First pass, as reported at the time. Current results are under the follow-up.

| Check | Result |
| --- | --- |
| Baseline before changes | lint ✅ · `tsc --noEmit` ✅ · `next build` ✅ |
| `npm run lint` | ✅ 0 problems |
| `npm run typecheck` | ✅ |
| `npm test` (unit, real code) | ✅ 50/50 |
| `npm run build` (real env) | ✅ |
| `npm run test:e2e` (**mocked backend**, real Chrome, production build) | ✅ 33/33, passed on two consecutive full runs |
| Pending SQL in PGlite (real Postgres engine, reconstructed base schema) | ✅ 11/11 scenarios |

**Unit tests** cover:
- Settlement conservation on 500 random synthetic tables (2–10 players, including repeated names with distinct IDs), all-even, refusing unbalanced input, determinism.
- Duplicate and blank names.
- Missing counts, mismatch, the negative-split refusal, exact remainder distribution, zero delta after apply.
- Finalisation: midway failure then retry, end failure then retry, conflicts, offline, invalid PIN, the ended-session edit path, atomic path and fallback.
- PIN access: correct, wrong, malformed, missing, network failure, legacy no-PIN session.
- Share/copy outcomes including cancel. The freshness gate.

**E2E tests** (`tests/e2e/behaviours.test.mjs`) are **mocked**: an in-memory PostgREST, RPC and Realtime emulator mirrors the SQL in `supabase/migrations`. To be conservative, the emulator drops filtered DELETE events and sends only the primary key on DELETE, like hosted Supabase with RLS. They cover:
- Duplicate names in both flows.
- Correct, wrong, non-PIN and server-revoked PINs; view-only on every screen.
- Five rapid taps → exactly one RPC and pending state; minus disabled at 1, plus the server floor.
- A slow stale refresh can't roll back a buy-in.
- **Two browser contexts** see an add, buy-in change, removal and session end. Broadcast-only sync works with no publication. With realtime down, focus and poll refresh still work. A failed refresh shows offline.
- Missing counts; negative and decimal input; mismatch → preview → apply; negative split refused.
- *(updated)* Save failure → counts kept, no navigation, session still active → retry → summary. Buy-ins changed at save time → refused, no writes. Editing an ended session keeps `ended_at`.
- Summary order on phone and desktop; all-even; on hold (mismatch and missing).
- Copy-link failure fallback; cancelled share is silent; share and clipboard failure shows the text; copy success.
- Dialog focus trap, Escape and focus return; 44px targets at 320px.
- No sideways scroll and no console errors on all five pages at 320px with reduced motion.

**Screenshots:**
- `docs/qa/screenshots/before/` holds the original code: active (host and viewer), final count with a mismatch, and summary at 320/390/768/1440.
- `docs/qa/screenshots/after/` holds the same screens plus Home, New session, the split-preview dialog, a save failure, and the summary on hold for a viewer.
- The capture script reported no horizontal overflow and no console errors on any screen. The one exception is the save-failure capture, which logs the deliberately injected 500 and the expected 404 probe for the not-yet-installed RPC.

## Remaining limits and what's unverified

- **Live database not exercised.** The hosted project wasn't used for QA. Real Realtime delivery, the publication config and RLS behaviour are unverified. The broadcast ping path needs Realtime enabled for the project and public channels allowed (the default). If it isn't available, the app falls back to focus and 8s polling.
- *(updated)* **Finalisation** requires `supabase/pending/20261011000000_finalize_session_with_pin.sql`. See the follow-up.
- *(superseded 12 Oct 2026)* **Security and RLS inventory.** This bullet said the PIN-bypass risk was unverified. The owner's hosted metadata has since confirmed it as a configuration blocker; see the third-pass section below and `supabase/pending/README.md`.
- Duplicate-name checks are client-side. Two hosts adding the same name at the same instant could both succeed. No DB constraint was added, because existing sessions may already contain duplicates (the inventory query counts them).
- The settlement algorithm is greedy: at most N−1 payments, not guaranteed minimal.
- Not tested on physical iOS or Android devices. The keyboard and safe-area behaviour of the sticky bar was preserved, not re-verified on hardware.

## Pending SQL (not applied)

See `supabase/pending/README.md`.

- `inventory_checks.sql`: read-only inventory, recommended first. *(rewritten 12 Oct; see third pass)*
- `20261011000000_finalize_session_with_pin.sql`: atomic finalisation RPC. *(updated)* **Required before deploying this client.** *(12 Oct: now SECURITY DEFINER; see third pass.)*
- `20261011000001_realtime_players_publication.sql`: optional. Publishes `players` only, never `sessions`.

## Running things

```bash
npm run check                          # lint + typecheck + unit + build
npm run e2e:build && npm run test:e2e  # mocked browser checks
npm run screenshots                    # after-shots (the follow-up used: node tests/e2e/screenshots.mjs after-v2)
npm run build                          # restore a real-env .next after e2e:build
```

## Follow-up: data-safety fixes (11 Oct 2026, second pass)

These changes are local, unstaged and uncommitted. No SQL was run against any database, including PGlite. Nothing was deployed, no paid services were used, and no real sessions or PINs were read.

### 1. Final-chip text is never rewritten into another number

**Problem:** the first pass stripped non-digits and cut input to nine digits. Through the browser, `-500` saved as 500, `12.50` as 1250, `1e3` as 13 and `1000000000` as 100000000.

**Fix:** `src/lib/final-count.ts` adds `classifyChipInput`, which returns `blank`, `valid` or `invalid` (`format` / `too-large`).
- Only plain ASCII digits, optionally surrounded by spaces, are valid, up to `MAX_CHIP_VALUE` = 999,999,999 (the old nine-digit limit; the column is a 32-bit integer).
- Signs, decimal points, exponents, grouping commas, `₹`, full-width digits and extra digits are all invalid. No grouping convention is parsed, so nothing is ambiguous.

**On the final-count screen:**
- The field keeps the raw text.
- An invalid value gets an inline error tied to the field through `aria-invalid` and `aria-describedby`: "whole rupees only — digits, no signs or decimals." or "too large — max ₹99,99,99,999.".
- The status line names who to fix.
- Blank stays "missing" (flagged after a save attempt), and `0` is valid.
- Because the summary is computed from the raw text, an earlier valid number can't stay eligible behind newer invalid text.
- Save, Enter, programmatic submit and the even-split dialog are all blocked.
- `finaliseCounts` also refuses non-integer, negative or out-of-range values before any request.

### 2. Atomic finalisation is a release gate

**Problem:** with the RPC missing, the client fell back to `update_player_with_pin` per player, which also writes `total_buy_ins`. A buy-in added on another device after revalidation was overwritten, and the save then reported success. The independent review reproduced this with the real SQL in PGlite and in the browser mock.

**Fix (client):** the fallback is gone.
- `src/lib/finalise.ts` revalidates, then calls `finalize_session_with_pin` only, then verifies.
- If the RPC is missing (`PGRST202` / `42883`), nothing else is sent. The host sees "Pokerbook can't save final counts safely right now, so nothing was saved and the table is still open. Your counts are still here — try again later.", the session stays open and the page doesn't navigate.
- A development-only console warning points to `supabase/pending/README.md`. Product copy has no database or deploy instructions.
- The "missing" result is no longer cached per page, so a retry after the migration works without a reload.
- The production bundle no longer contains `update_player_with_pin`; `end_session_with_pin` isn't called either, because the RPC ends the session.

**SQL and contracts:** no deployed RPC signature changed. `finalize_session_with_pin` stays in `supabase/pending/`. Only its header comment was edited; the function body is unchanged.

**Release order, checks, compatibility and rollback:** see `supabase/pending/README.md`. In short:
1. Run the read-only inventory.
2. Pre-check the schema and permissions.
3. Apply the finalise function.
4. Verify its signature and anon EXECUTE, and check an API call with a non-existent session id returns `session not found`.
5. Deploy the client.

*(Correction, 12 Oct: the third pass replaces this order. Also, an earlier line in `supabase/pending/README.md` said the previously deployed client "already tries `finalize_session_with_pin` first". That was wrong. See the third pass.)*

To roll back, redeploy the old client first, then drop the function if needed.

### Verification (run in this session)

| Check | Kind | Result |
| --- | --- | --- |
| Baseline before this pass: lint · typecheck · unit | real | ✅ · ✅ · 50/50 |
| `npm run lint` | real | ✅ 0 problems |
| `npm run typecheck` | real | ✅ |
| `npm test` | real code, in-memory fakes | ✅ 56/56 |
| `npm run build` | real env file | ✅ |
| `npm run e2e:build && npm run test:e2e` | **mocked backend**, real Chrome, production build | ✅ 37/37, two consecutive full runs |
| `node tests/e2e/screenshots.mjs after-v2` | mocked | 19 screenshots, no horizontal overflow. Two console entries, both expected: the injected 500 on the save-failed shot and the simulated missing-RPC 404. |
| SQL in PGlite or hosted | — | **Not run in this pass** |
| Hosted schema, grants, RLS, multi-connection concurrency | — | **Unverified** |

**New or replaced regression tests:**

Unit, `final-count.test.ts`:
- The four review examples are invalid and are never rewritten. `+500`, `1,000`, `₹500`, full-width digits and similar are invalid too.
- Valid integers, leading zeros, `0`, the maximum, and blank vs missing.
- Each example blocks the total and the even split.
- Invalid text replaces a previously valid value, and correcting it restores the total.

Unit, `finalise.test.ts`:
- The fake server mirrors the SQL checks and has a hook that lands a buy-in *after* revalidation and *before* the save.
- With the RPC present, the late buy-in stays stored, the stale counts are refused as a conflict, nothing is written, the session stays open, and a recount then saves.
- With the RPC missing, the result is `unavailable`, with no writes and the buy-in kept. The atomic attempt is the only request.
- Also covered: failed save then retry, a lost response after commit (retry keeps the first `ended_at`), unconfirmed result then retry, conflicts, unbalanced, invalid values, offline, invalid PIN, and editing an ended session.

Browser, mocked (`behaviours.test.mjs`):
- Each review example is typed over a previously valid value. The test checks the raw text is kept, the field error and `aria-invalid` appear, save is disabled and there's no even split. Enter and `requestSubmit()` send **no RPC**, write nothing and don't navigate. Correcting to `500` then saves.
- Blank vs explicit `0`.
- A failed atomic save then retry.
- **Race with the RPC present:** the mock's `beforeNextRpc` hook adds Aman's buy-in right before `finalize_session_with_pin` runs. The test checks the conflict message, buy-in still 2, session active, no final chips, no `update_player_with_pin` or `end_session_with_pin` calls, then a recount and save.
- **Race with the RPC missing:** "can't save safely", buy-in still 2, counts kept, no fallback writes.
- Every save refused while the RPC is missing.

The mock now has the RPC by default, matching the release requirement. Tests opt out to simulate a database without it.

**What these checks don't prove:** they are mocked or single-process. They show the client never takes the unsafe path and handles both RPC states, but they don't prove hosted concurrency behaviour. The new regressions were also not run against the pre-fix code as a negative control. The unsafe path no longer exists in the client, so the browser race can't be replayed against it.

**Screenshots:** `docs/qa/screenshots/after-v2/` holds the current code, including the new `final-count-invalid-390.png` and `final-count-rpc-missing-390.png`. The first-pass `before/` and `after/` sets are untouched, so `after/final-count-save-failed-390.png` shows the old "Saved 2 of 6" wording.

### Known follow-ups (not done in this pass)

- **Cross-reload recovery:** unsaved final counts live only in page state, so reloading the final-count screen loses them. No recovery system was built.
- **Smaller UI issues from the review:** contrast and the buy-in stepper's −/+ targets, which are 40px wide, under the 44px goal. Not changed.
- **Legacy `update_player_with_pin`** still writes `total_buy_ins` for any old tab that calls it. Changing it would alter a deployed RPC.
- **Hosted concurrency (expected, unverified):** a buy-in, or a player added, that commits just after finalisation lands in the ended session. It is visible as "settle-up on hold", not erased.
- *(superseded)* **Inventory first.** The 12 Oct metadata answered this; see the third pass.

## Third pass: access-control correction (12 Oct 2026)

Everything here is local, unstaged and uncommitted. Nothing was staged, committed, pushed or deployed. No SQL was run against any hosted database, no hosted RPC was called, and no paid API was used. Every database check ran on synthetic data in a throwaway in-process PostgreSQL.

### Evidence that triggered it

On 12 Oct 2026 the owner supplied hosted **metadata** query results (not a reproduced exploit, and no PIN or session was inspected):

- `sessions` and `players`: RLS enabled, not forced. Each has one PERMISSIVE policy, ALL, for PUBLIC, `USING (true) WITH CHECK (true)`.
- `anon` and `authenticated` have schema USAGE and table-level SELECT/INSERT/UPDATE/DELETE on both tables, and SELECT on `sessions.host_pin`.
- All eight deployed RPCs are `SECURITY INVOKER`, executable by `anon`. `finalize_session_with_pin` is not installed. Zero duplicate-name groups.

That is a **confirmed configuration blocker**: the PIN RPCs guard only callers who use them. It is not described as an independently reproduced hosted exploit, and no misuse is claimed.

### What changed

| Area | Change |
| --- | --- |
| `supabase/pending/20261012000000_harden_host_rpcs.sql` (new) | Re-creates the eight deployed RPCs as `SECURITY DEFINER`, `search_path = ''`, qualified names, explicit `EXECUTE` (anon/authenticated, not PUBLIC). Same signatures, defaults, return types. Existence checks (a missing session or player is never PIN-less), input validation, session lock on add. Private helper schema not exposed to the API. |
| `20261011000000_finalize_session_with_pin.sql` (revised) | Same checks, retry and return shape; now definer with fixed `search_path`, `session not found`, `invalid counts`. Returns only `{status, ended_at}`. |
| `20261012000001_create_session_with_players.sql` (new) | One transaction: validate inputs and roster server-side, insert session and players, return `(id, short_code)` only. |
| `20261012000002_restrict_table_access.sql` (new, **cutover**) | Guards, then read-only SELECT policies, removes all table/column privileges from PUBLIC/anon/authenticated, grants back explicit safe columns (`sessions`: id, name, buy_in_amount, short_code, status, ended_at; `players`: id, session_id, name, total_buy_ins, final_chips, created_at). Aborts if a writer or `host_pin` route remains. |
| `inventory_checks.sql`, `verify_after_apply.sql` | Read-only preflight and post-apply checks. |
| `src/lib/create-session.ts` (new), `new-session-form.tsx` | The form makes one `create_session_with_players` call; short-code collision retry (`23505`) is kept. The direct session insert, player insert and compensating delete are gone. PIN generation, storage and reveal, and the validation messages are unchanged. `maxLength` (80 / 40) was added to match the server. |
| `session-view.tsx` | A server `duplicate name` error shows the same "already at the table." message; add-player input `maxLength` 40. |
| `tests/e2e/mock-supabase.mjs` | Mirrors the hardened RPCs and the new create RPC, and now **refuses** direct table writes and `host_pin`/`*` reads, so any regression to direct access fails the browser tests. |
| `tests/db/` (new), `package.json` | `npm run test:db`. New dev dependency `@electric-sql/pglite` (PostgreSQL 18 compiled to WebAssembly). |

Unchanged: Felt Night styling and layout, settlement logic, the v2 raw-text chip input protections, the atomic buy-in RPC and its minimum of 1.

### Local database acceptance checks

`npm run test:db` loads `tests/db/base-schema.sql`, applies `supabase/migrations/` in order, then the pending files in release order, switching to the real `anon`/`authenticated` roles with `SET ROLE`. Three stages:

1. **Reconstructed deployed state.** Reproduces the reported exposure as a negative control (anon reads `host_pin`, writes and deletes directly).
2. **Additive SQL only.** The exposure is *unchanged* (asserted), `verify_after_apply.sql` reports the table-access rows failing, and the cutover refuses to run while a required function is missing.
3. **Cutover applied.** The same RPC behaviour suite runs before and after the cutover.

Checks, mapped to the brief:

1. Both roles cannot read `host_pin` by any of 13 spellings (explicit, `*`, alias `.*`, filter/order/group by it, `to_jsonb(row)`, whole-row, CTE). Explicit safe reads, `id` and short-code lookups, and the players query (filter `session_id`, order `created_at`) work for both roles.
2. Direct INSERT/UPDATE/DELETE/TRUNCATE are denied (SQLSTATE 42501) with the data snapshot unchanged; has-privilege checks over every column for INSERT/UPDATE/REFERENCES and table-level TRIGGER/TRUNCATE; no PUBLIC ACL entries; only SELECT remains, on exactly the safe columns. Policies are read-only, and a temporary re-grant of write privileges is still blocked by RLS.
3. Creation succeeds for both roles with no PIN in the return; 20 invalid-input cases write nothing; a trigger that fails the second player insert rolls back the session and the first player; a short-code collision raises `23505` and leaves nothing behind.
4. Wrong, missing, malformed and cross-session PINs, a missing session or player, a wrong-session player and bad numeric/name/count input change nothing, across all seven mutating RPCs.
5. Correct-PIN add and delete; 25 concurrent buy-in taps on one connection all land and return increasing counts; the floor of 1 holds; PIN-less legacy sessions still verify and edit without a PIN, while a missing session with a null PIN is refused.
6. Finalise saves and ends; a retry is idempotent; a correction on an ended session keeps `ended_at`; a stale buy-in is retained and the stale counts are refused (`buy-ins changed`); roster, bank and chip errors write nothing; with the function dropped the call fails with `42883` and every count is retained.
7. All ten RPCs are definer, owned by the table owner, `search_path=""`, executable by anon+authenticated and not PUBLIC; no unrelated function is exposed; private helpers are not callable. With a hostile `search_path` and look-alike tables, a definer function *without* a fixed path **is** hijacked (control), and the real functions are not.

Mutation checks: removing `SET search_path` from one function, adding `host_pin` to the column grant, and removing the PIN check from `delete_player_with_pin` each made the suite fail (and the cutover's own post-check aborted on the `host_pin` mutation). The restored SQL passes. Running the preflight SQL under the harness found one real bug (`'private'::regnamespace` errors when that schema doesn't exist yet), now fixed.

### Verification (exact)

| Check | Kind | Result |
| --- | --- | --- |
| `npm run lint` | real | ✅ 0 problems |
| `npm run typecheck` | real | ✅ |
| `npm test` | real code, in-memory fakes | ✅ 65/65 (56 before, 9 new in `create-session.test.ts`) |
| `npm run test:db` | **local PostgreSQL (PGlite 0.5.9, PG 18.6), reconstructed schema, synthetic data, real role switching, one connection** | ✅ 143/143 after the fourth pass (100 acceptance + 43 in `cutover-guards.test.mjs`); 100/100 at the third pass |
| `npm run e2e:build && npm run test:e2e` | **mocked backend**, real Chrome, production build | ✅ 42/42 (37 before, 5 new creation tests) |
| `npm run build` | real env file, run after the e2e build | ✅ |
| Hosted schema, grants, owners, API schema cache, Realtime, multi-connection concurrency | — | **Unverified; not exercised** |

All of the above ran on 12 Oct 2026 on Windows, Node 24.15.0. Screenshots were not regenerated: no styling changed. The 11 SQL/client scenarios and 3 probes from the v2 review were not re-run as such; `test:db` replaces the SQL scenarios and covers more.

### What these checks do and don't prove

- **Reconstructed schema.** `tests/db/base-schema.sql` is rebuilt from the repo's migrations plus the user's metadata. Primary keys, defaults, NOT NULLs, the foreign key, the extra `TRUNCATE/REFERENCES/TRIGGER` grants and a stray PUBLIC SELECT are **assumptions**, chosen to be strict. The table owner is a non-superuser stand-in for `postgres`. It is not the hosted schema and is not authoritative for deployment; the preflight exists for that.
- **Proven locally:** the proposed grants, policies and functions, under real role switching, on one connection.
- **Not proven:** that the SQL is installed on the hosted project, PostgREST schema-cache or role-mapping behaviour, Realtime delivery (including with column-level grants), or true multi-connection concurrency. The "25 concurrent taps" run is serialised on one connection.
- **Mocked browser tests** show the client never uses direct table access. They do not show access is secured.

### Compatibility decisions (flagged, not silent)

Full table in `supabase/pending/README.md`. In short: a missing session/player now raises; `verify_session_pin` is false for a nonexistent session; added input validation (including the legacy update refusing decimal, empty or negative counts); `add_player_with_pin` refuses duplicate names and locks the session row; `delete_player_with_pin` is an idempotent no-op for a player not in that session. Legacy `update_player_with_pin` and `end_session_with_pin` are **kept callable**, so the stale buy-in overwrite from an *old tab* is **not** removed by this correction. Retiring them is the owner's decision.

### Limits stated plainly

- A four-digit PIN has 10,000 values and nothing throttles guesses. Not strong authentication.
- Existing PINs were readable until the cutover and should be treated as exposed. There is no change-PIN function.
- Session and player reads stay public by design: anyone with the anon key can list them. Not private.
- Creation response loss can produce a second session on retry; there is no idempotency key.
- PIN-less legacy sessions stay editable by anyone with the link.
- No hosted verification of any kind.

### Correction to earlier claims

The earlier pending README said the previously deployed client "already tries `finalize_session_with_pin` first, and uses it automatically once it exists." That was wrong. The GitHub baseline `be90916` saves only through `update_player_with_pin` then `end_session_with_pin`. The atomic-first behaviour was the *uncommitted* v1 client. Installing the function changes nothing for the baseline client; it matters only once this build is deployed. Database installation and client deployment are separate steps.

### Release order (nothing applied)

Preflight → finalise → harden RPCs → create RPC (verify after each) → deploy this client when authorised → cutover when authorised → optional Realtime. Rollback is fix-forward and never re-grants anonymous writes or PIN reads. Details and the compatibility consequences for open tabs are in `supabase/pending/README.md`.

## Fourth pass: cutover guards and verification (12 Oct 2026)

A pending-SQL safety patch only. No app code, design, creation/finalisation logic or dependencies changed. Nothing was staged, committed, pushed or deployed; no SQL was run anywhere except the throwaway in-process PostgreSQL used by the tests; no hosted RPC was called; no paid API was used. SQL stays pending and **this is not an instruction to apply it.** The staged order is unchanged: additive RPCs, compatible client, restrictions, verification.

### Three conditional local reproductions

Reported by an independent review of the third pass. They are reproductions on a reconstructed schema with synthetic data, not evidence that the conditions exist in the hosted project.

1. **A view left PIN access open with every check green.** A view `select id, host_pin from sessions` granted to `anon` runs with its owner's rights, so the base-table revoke did not close it; the cutover committed and all verification rows were true.
2. **Case A: unchecked function owner.** The owner of `verify_session_pin` was changed to a role with SELECT on `sessions`. Only four of ten RPC owners were checked. After commit the correct PIN returned false.
3. **Case B: BYPASSRLS is not privilege.** The owner of `create_session_with_players` was changed to a BYPASSRLS role without table or private-helper access. Cutover committed, every row was true, creation failed with 42501.

### What changed

| File | Change |
| --- | --- |
| `supabase/pending/20261012000002_restrict_table_access.sql` | One list of ten RPCs for security, EXECUTE (anon **and** authenticated, not PUBLIC) and owner checks. One routine runs **before** any change and again on the final state. Owners: one role must own both tables, all ten RPCs and both helpers and still hold the table, schema and helper privileges the bodies need; other owners are refused, BYPASSRLS is not accepted. Views and materialized views over either table (nested too) reachable by anon/authenticated by any route are refused; nothing is dropped, altered or revoked. Any other callable function in `public` (extension members excepted) or `private` is refused, not revoked. The two private helpers get an explicit EXECUTE reset for PUBLIC, anon and authenticated. |
| `supabase/pending/20261012000000_harden_host_rpcs.sql` | Helper EXECUTE revoked from anon/authenticated as well as PUBLIC (a global default privilege can grant them directly). |
| `supabase/pending/verify_after_apply.sql` | Owner rows now cover all ten RPCs and both helpers with the cutover's conditions (accurate labels, no single-table shortcut); view rows (one per reachable view, plus a summary) and both-role, all-kind callable-function rows. Documents its bounds. |
| `tests/db/cutover-guards.test.mjs` (new), `package.json` | `test:db` runs both files. 43 tests, each on a fresh database cloned from a cached baseline, as real `anon`/`authenticated`/owner roles. |
| `supabase/pending/README.md`, this file | Guard guarantees and limits; the staged order is unchanged. |

### Tests added (43)

- Views, 9 variants × 3 (27): ordinary view of `host_pin` to anon (the reproduction), to authenticated, via PUBLIC, column-level grant, inherited membership, nested view, materialized view, a write-only grant through a view over `players`, view-based insert/delete. For each: the cutover is refused before commit, the rollback leaves policies, table/column/function ACLs and RLS flags exactly as they were and the original exposure intact, and the view still exists untouched; after a clean cutover, injecting the same view makes verification fail with a row naming it (and the leak is shown to be real); once the owner removes the access the cutover succeeds. Plus a view with no API access or over an unrelated table does not block.
- Owners (7): Case A and Case B (refused before commit; after a clean cutover the same injection breaks the RPC as reported and verification is not green); each of the ten RPCs reassigned in turn is refused; a helper with another owner; the owner losing a table, schema or helper privilege; FORCE RLS and split table owners; missing authenticated EXECUTE or a PUBLIC grant.
- Callable functions (4): unexpected public function (anon-only and authenticated-only), an unrelated function in `private`, an extension's functions (not refused, not revoked). Refusals leave the function callable.
- Helper ACL (3): a negative control that a global default privilege does reach new private functions; the additive file closes helpers under it; a stray direct grant plus schema USAGE on the helpers is reset by the cutover and verification is green.
- Safe schema (1): cutover twice, all rows true, reads, PIN checks, creation and finalisation work; the 100 existing tests pass unchanged.

Mutation checks: disabling the view privilege test failed 7 of the view tests; disabling the owner comparison failed 4 of the owner tests. Both mutations were reverted.

### Verification (exact)

| Check | Result |
| --- | --- |
| `npm run test:db` | ✅ 143/143 (local PGlite 0.5.9 / PG 18, reconstructed schema, synthetic data, real role switching) |
| `npx eslint tests/db`, `npm run typecheck` | ✅ clean |
| App checks (`npm test`, e2e, build) | not re-run: no app code changed, and they already passed in the reviewer's run |

### Limits, stated plainly

- Catalog checks on one database at one moment. They do not read function bodies (dynamic SQL reading `sessions` is invisible), do not see which schemas the API exposes, and do not cover foreign tables, publications, extension functions or grants made after the commit. They do not replace the hosted preflight (`inventory_checks.sql`), which stays required, or review of the exposed schemas.
- The owner rule is conservative: one role must own both tables, all ten RPCs and both helpers. A hosted layout that differs is refused for review, not guessed at.
- A view with `security_invoker` is also refused (harmless in practice, but this patch prefers refusal pending review).
- Nothing is proven about the hosted project.
