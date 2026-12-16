# Hosted rollout record

On 16 December 2026 the owner approved the four game migrations and the account migration. Applied files are in ../migrations with their hosted timestamps. All 57 game checks passed. The optional Realtime publication remains pending. The original preflight findings and procedure below are historical. Do not replay the rollout.

On 16 December 2026 the owner approved private clubs after local tests. Migration 20261216173223_private_clubs.sql was applied and all 97 hosted catalog checks passed. Club table reads require accepted membership. Ordinary table links remain shareable. Avoid replaying earlier access policies over the club policies.

The approved club invite migration 20261216181707_club_invite_links.sql passed all 102 hosted checks. Only owners can issue or revoke links. Anyone signed in with a profile can redeem a shared link within seven days. Removing a member also revokes the shared link.

## Why this exists

On 12 Oct 2026 the owner supplied metadata query results from the hosted project. They are catalog results, not a reproduced exploit and not evidence that anyone misused anything:

- `public.sessions` and `public.players` have RLS enabled but not forced. Each has one PERMISSIVE policy, command ALL, for PUBLIC, `USING (true) WITH CHECK (true)`.
- `anon` and `authenticated` hold table-level SELECT, INSERT, UPDATE and DELETE on both tables, and SELECT on `sessions.host_pin`.
- All eight deployed PIN RPCs are `SECURITY INVOKER` and executable by `anon`. `finalize_session_with_pin` is not installed.
- The duplicate-name inventory returned zero groups. No session or PIN value was inspected.

**This is a confirmed configuration blocker.** The grants and policy impose no host boundary on direct table access, and they allow reading the stored PIN. Anyone holding the public anon key can, through the REST API, read any session's host PIN and edit or delete any row without a PIN. We have not independently reproduced that on the hosted project and we don't claim anyone has done it. The RPC PIN checks protect only callers who use the RPCs.

Until the **cutover** file (step 6 below) is applied, that exposure remains. The additive files make the RPCs ready; they do not make anything secure.

## The files

| File | Kind | Purpose |
| --- | --- | --- |
| `inventory_checks.sql` | read-only | Preflight metadata queries (tables, constraints, triggers, grants incl. column/PUBLIC/inherited, owners, function settings, views, publications, three aggregate counts). **Run first.** |
| `20261216125403_finalize_session_with_pin.sql` | additive | Atomic final save + end. Revised to `SECURITY DEFINER`, fixed `search_path`, explicit `EXECUTE` grants. |
| `20261216125420_harden_host_rpcs.sql` | additive | Private helpers (EXECUTE revoked from PUBLIC **and** anon/authenticated); re-creates the eight deployed RPCs as `SECURITY DEFINER` with existence checks and input validation; same signatures, defaults and return types. |
| `20261216125430_create_session_with_players.sql` | additive | One transaction creates a session and its starting roster. Requires the previous file. |
| `verify_after_apply.sql` | read-only | One row per check, `ok` true/false. Table-access rows are expected to fail until the cutover. After it, every row must be true, including owner checks for all ten RPCs and the view/function checks below. |
| `20261216125518_restrict_table_access.sql` | **cutover** | Refuses (before changing anything) on unsafe owners, API-reachable views or unreviewed callable functions; then replaces the open policies with read-only ones, resets the private helpers' EXECUTE, removes every table/column privilege from PUBLIC/anon/authenticated, grants back explicit safe SELECT columns, re-runs its checks and aborts on any unsafe finding. See "What the cutover guards do". |
| `20261011000001_realtime_players_publication.sql` | optional | Adds `players` (never `sessions`) to the Realtime publication. Not proven with column-level grants; see below. |

## Release plan (staged)

Dependencies run one way: **RPCs first, client second, restrictions last.** Nothing here has been done.

### 1. Preflight (read-only)

Run `inventory_checks.sql` and keep the output. Confirm, before anything else:

- **Owners.** Tables, all ten RPCs and both private helpers are owned by **one** role (normally `postgres`) that owns both tables and has RLS not forced. The cutover refuses any other owner, including a `BYPASSRLS` one.
- **Short-code uniqueness.** A unique index on `sessions.short_code` exists (migration `20260520000000`). Creation relies on its `23505`.
- **No other policies.** Only the one permissive ALL/true policy per table. The cutover aborts if it finds anything else.
- **Name collisions.** No existing `private` schema or `create_session_with_players` / `normalize_name` / `assert_host` functions. A `private` schema must not be listed in the API's exposed schemas (dashboard → API settings).
- **No other read paths.** No view or publication exposes `sessions`/`host_pin`. The cutover now **refuses** while a view or materialized view over either table is reachable by `anon`/`authenticated` (see below), but query 12 is how you find and review them first.
- **Inherited access.** `anon`/`authenticated` hold no role memberships that carry table access.
- **Function bodies.** The hosted `definition_md5` values match what the repo would expect, or differences are understood before they are overwritten.
- **Legacy sessions.** The `sessions_without_pin` count shows how many PIN-less legacy sessions stay editable by anyone with the link. That is intentional and unchanged.

Record the table and column grant output (queries 6–7): it is the only pre-cutover record of the current state.

### 2–4. Additive SQL, in this order

Each file is one transaction and uses `CREATE OR REPLACE`; none drops anything.

1. `20261216125403_finalize_session_with_pin.sql`
2. `20261216125420_harden_host_rpcs.sql`
3. `20261216125430_create_session_with_players.sql`

After each, run `verify_after_apply.sql`. Expect the function rows to turn true and the `TABLE ACCESS:` rows to stay **false**. That is correct: it shows the exposure still exists. If PostgREST doesn't see a new function (`PGRST202`), run `notify pgrst, 'reload schema';`.

State after this step: the currently deployed client keeps working (see compatibility), **and anon can still read `host_pin` and write both tables directly.**

Optional hosted smoke tests belong to the owner, with a throwaway synthetic session only, and need explicit authorisation. This work did not call any hosted RPC.

### 5. Deploy the compatible client — only when authorised

This build creates sessions through `create_session_with_players` and finalises only through `finalize_session_with_pin`. Deploy it only after steps 2–4, never before: with an RPC missing it refuses safely ("Couldn't create the session" / "can't save final counts safely"), but hosts can't start or end a game. It works both before and after the cutover, so it can be live (and checked) first.

Distinguish three things: *installing the database function*, *deploying the client that uses it*, and *old tabs already open in someone's browser*. Installing SQL changes nothing for a client that doesn't call it.

### 6. Cutover — controlled window, only when authorised

Apply `20261216125518_restrict_table_access.sql`, ideally while no game is being set up. Its guards abort the whole transaction (nothing is changed) on any of the findings listed under "What the cutover guards do". Then run `verify_after_apply.sql`: **every row must be true.** A refusal is a decision for the owner: review the object it names, change it yourself if appropriate, and re-run. The script never drops or alters views and never revokes anything on unreviewed views or functions.

After the cutover:

- Direct INSERT/UPDATE/DELETE/TRUNCATE by `anon`/`authenticated` fail with `42501`. All changes go through the RPCs.
- `host_pin` is unreadable by any spelling, including `select=*`, which fails with permission denied. Clients must list columns, as this app does everywhere.
- **Reads remain public by design.** Anyone with the anon key can list every session (name, buy-in, short code, status) and every player (name, buy-ins, final chips). The UI fetching one id is not access control. Sessions are not private after this change; they are just no longer writable or PIN-readable by direct access. Making them private would mean replacing table reads with ID/short-code RPCs. That is out of scope.
- **Old tabs.** Any tab still running the previous build that tries to create a session fails with "Couldn't create the session" until it is reloaded onto this build. Old tabs mid-game keep working: their reads use explicit safe columns and their buy-in, add, delete and PIN calls go through the RPCs. This is partial, not seamless, compatibility.
- **Treat existing PINs as exposed.** Until this step `host_pin` was readable by anon. Live sessions' PINs should be considered known to anyone who looked. There is no change-PIN function, and this work didn't add one. Ended sessions are low risk; a live game with real stakes is the case to think about.

### 7. Optional: Realtime for `players`

`20261011000001_realtime_players_publication.sql` adds only `players`. Realtime `postgres_changes` runs as the subscribing role and this repo cannot show whether it delivers with column-level SELECT grants. The app doesn't depend on it (broadcast pings, focus and poll refresh). Never add `sessions`: Realtime sends row data, and those rows contain `host_pin`.

## What the cutover guards do (and don't)

All of this happens in the one cutover transaction. Each check runs **before** any change; the same checks run again on the final state, and any failure rolls everything back (policies, grants and ACLs stay as they were, no partial restriction). `verify_after_apply.sql` reports the same conditions read-only.

| Guard | Refuses when |
| --- | --- |
| Required RPCs (one list of **ten**) | any is missing, not `SECURITY DEFINER` with a fixed `search_path`, not executable by **both** `anon` and `authenticated`, or executable by PUBLIC |
| Owners | `sessions` and `players` have different owners, or an API role owns them, or FORCE RLS is on, or **any** of the ten RPCs or either private helper (`private.normalize_name`, `private.assert_host`) has a different owner. The owner must also still hold SELECT/INSERT/UPDATE on `sessions`, SELECT/INSERT/UPDATE/DELETE on `players`, USAGE on schemas `public` and `private`, and EXECUTE on the helpers. The same check runs again after the revokes. `BYPASSRLS` or a table grant on a different owner is **not** accepted. |
| Views | a view or materialized view that depends on either table (directly or nested through other views) is reachable by `anon` or `authenticated`: SELECT/INSERT/UPDATE/REFERENCES on the view or any column of it, DELETE/TRUNCATE/TRIGGER, from its own grant, a column grant, PUBLIC or inherited membership. An ordinary view runs with **its owner's** rights, so revoking the base tables does not close it, and an auto-updatable view can be written through. Conservative: a view with `security_invoker` is refused too. The script never drops, alters or revokes on a view: the owner reviews it and removes the access (or the view), then re-runs. |
| Callable functions | any other function in `public` (extension members excepted), or any function in `private` other than the two helpers, is executable by `anon` or `authenticated`. Nothing is revoked on them. |
| Private helpers | not a refusal: their EXECUTE is reset explicitly for PUBLIC, `anon` and `authenticated` (global or inherited default privileges can leave direct grants that a PUBLIC-only revoke misses). The additive hardening file does the same, and the cutover re-checks. Only these two helpers are touched. |

### Bounds of these checks

They are **catalog checks on one database at one moment.** They do not prove:

- that a function body is safe: a function (or a view that calls one) which reads `sessions` through dynamic SQL, or a SQL-language function not tracked by dependencies, is invisible to them;
- anything about **which schemas the API exposes** (check "private" is not exposed, and review every exposed schema), foreign tables, publications or other schemas' grants;
- that extension functions in `public` are harmless (they are not reviewed);
- that nothing changes after the commit: a grant or view added later is only caught by re-running `verify_after_apply.sql`.

They do not replace `inventory_checks.sql` on the hosted project, which remains required before any SQL is applied.

## Rollback / fix-forward

**Prefer fix-forward. Never restore anonymous writes or PIN reads to bring an older client back.**

- **Before the cutover:** redeploy the previous client build; it works. The three additive files can stay (`CREATE OR REPLACE` means no gap). To undo a hardened function, re-create it from `supabase/migrations/` (the deployed `SECURITY INVOKER` bodies), but do this only if a hardened body is actually wrong.
- **After the cutover**, if something breaks:
  - *Client bug:* redeploy the last good build **of this client**. The pre-v3 client cannot create sessions after cutover, so it is not a rollback target.
  - *RPC bug:* ship a corrected `CREATE OR REPLACE FUNCTION` with `SECURITY DEFINER`, `SET search_path = ''`, qualified names and an explicit `REVOKE … FROM PUBLIC; GRANT EXECUTE … TO anon, authenticated`. Re-run `verify_after_apply.sql`.
  - *Creation or finalise unavailable:* hosts see a plain refusal and their counts stay on screen. There is deliberately no direct-insert or per-player fallback.
  - *Undoing the cutover itself* would reopen PIN reads and anonymous writes. That needs an explicit, time-boxed owner decision, and the pre-cutover grants from the step 1 output as the record. No script for it is provided on purpose.
- **Function removal is not a rollback.** `drop function` on `create_session_with_players` or `finalize_session_with_pin` stops hosts from creating or ending games.

## Compatibility decisions to review

The hardened bodies differ from the deployed ones in these ways, stated rather than hidden. Signatures, argument names, defaults and return types are unchanged.

| Function | Change | Why | Risk to an old client |
| --- | --- | --- | --- |
| all PIN RPCs | `SECURITY DEFINER`, `search_path = ''`, qualified names; EXECUTE for anon/authenticated only | Needed once callers lose table privileges | none visible |
| all PIN RPCs | missing session raises `session not found` (was: treated like a PIN-less session) | A missing object must not authorise or silently no-op | shows a generic error instead of silently doing nothing |
| `adjust_/increment_player_buy_in` | missing player raises `player not found` (was: empty result); `p_delta` must be within ±100 | validation | old client only sends ±1 |
| `verify_session_pin` | **false** for a nonexistent session (was true) | an absent session can't be a valid host | none: the client asks `session_has_pin` first and only verifies existing sessions |
| `add_player_with_pin` | name trimmed/collapsed, 1–40 chars, case-insensitive duplicates refused (`duplicate name`); locks the session row | same rule as the form, enforced at the server; no unique constraint is added | an old tab adding a duplicate sees a generic error |
| `delete_player_with_pin` | unchanged result, still scoped to the supplied session; removing an absent player is a no-op | idempotent delete; never touches another session | none |
| `update_player_with_pin` (legacy) | buy-ins ≥ 1; chips whole, 0–999,999,999, non-null; player must be in the session | previously stored whatever it was given | an old client sending a decimal or empty count now gets an error instead of a rounded value |
| `end_session_with_pin` (legacy) | unchanged, including rewriting `ended_at` | | none |
| `finalize_session_with_pin` | definer + `session not found` + `invalid counts` for a non-array | | none; it did not exist before |
| `create_session_with_players` | new | replaces direct inserts | needed only by the new client |

**Decision for the owner (not made here):** the legacy `update_player_with_pin` and `end_session_with_pin` stay callable. `update_player_with_pin` still writes `total_buy_ins`, so an *old tab* that saves per-player can overwrite a newer buy-in with a stale one — exactly the stale-overwrite the atomic path avoids. This correction does **not** remove that risk and shouldn't be described as doing so. Once every old tab is gone, `REVOKE EXECUTE … FROM anon, authenticated` on those two would close it. That would break old clients, so it is a separate, explicit decision.

## Remaining limits (documented, not fixed)

- **PIN strength.** A four-digit PIN has 10,000 values and nothing throttles guesses: `verify_session_pin` and every PIN-checked RPC can be tried at network speed. After the cutover this is the remaining weakness. A four-digit PIN is not strong identity authentication and is not claimed to be.
- **Creation response loss.** If the response to `create_session_with_players` is lost after commit, a retry creates a second session and the host never saw the first PIN. No idempotency key. Creation is open and unthrottled by design.
- **PIN-less legacy sessions** remain editable by anyone with the link, intentionally. They are not locked out and no account requirement was invented.
- **Concurrency after finalisation.** `add_player_with_pin` (session lock) and the buy-in RPCs (player-row lock) queue behind a running finalise, so a change either lands before it (and the stale counts are refused) or after the session ends (and is stored, not erased). Nothing here claims protection against every concurrent edit after a session is ended. This is reasoned from Postgres semantics and checked on one local connection; it is **unverified on the hosted database**.
- **Name uniqueness** is enforced in the RPCs under a session lock, not by a database constraint, and the zero-duplicate inventory does not prove one exists. `lower()` in Postgres and `toLowerCase()` in the browser can differ for unusual characters.
- **Future tables.** Supabase's default privileges grant new tables to anon/authenticated; the cutover does not change them.

## What has and hasn't been checked

| Check | Kind | Result |
| --- | --- | --- |
| `npm run test:db`: the SQL above on PGlite (PostgreSQL 18) over a **reconstructed** base schema, as the real `anon` / `authenticated` roles, synthetic data | Local, one connection | See `BUILD_NOTES.md` for the exact counts. Two files: `acceptance.test.mjs` and `cutover-guards.test.mjs` (a fresh database per injected condition: views of every kind, unchecked and BYPASSRLS owners, unreviewed callable functions, helper ACL reset, rollback of the whole cutover, and verification that cannot be all-green). Covers: no `host_pin` read by any spelling; explicit safe reads and both link styles; direct writes denied with rows unchanged; creation atomic with rollback on mid-roster failure; wrong/missing PIN, missing session/player, wrong-session player, bad input change nothing; add/delete, rapid buy-ins, the floor, PIN-less behaviour; finalise incl. stale buy-in and missing function; definer owner / search_path / EXECUTE grants; search-path redirection (with a vulnerable-function negative control). |
| Browser flows (creation, finalise, edit) | **Mocked** (in-memory Supabase that mirrors the hardened RPCs and refuses direct writes / `host_pin` reads) | Passing; this shows the client never uses direct table access. It does not prove the database is secured. |
| Hosted installation, grants, owners, API schema cache | — | **Unverified.** The reconstructed schema is not authoritative for deployment. |
| Realtime delivery, column grants with Realtime | — | **Unverified** |
| Real multi-connection concurrency | — | **Unverified** |

## Corrections to earlier notes

- An earlier version of this file said the previously deployed client "already tries `finalize_session_with_pin` first, and uses it automatically once it exists." **That was wrong.** The GitHub baseline `be90916` saves final counts only through the old per-player `update_player_with_pin` then `end_session_with_pin`. The atomic-first behaviour existed only in the uncommitted v1 client. Installing the function does nothing for the baseline client; it takes effect only when a client that calls it (this build) is deployed.
- Earlier notes called the PIN-bypass risk unverified. As of the 12 Oct 2026 metadata it is a confirmed configuration blocker (still not an independently reproduced hosted exploit).


## Automatic player tracking

The account and seat migrations were applied on 16 December 2026. Their hosted versions are 20261216125537 and 20261216170642. Do not replay them. Keep the email callback for /account?join=<session UUID> on the Supabase redirect allow list.

Use @handle on the roster to reserve a seat. A signed-in player who opens the active table links automatically. An ordinary display name requires a seat request and host approval while the game is active. Guests can still watch. Requests expire when the game ends. Removing a player deletes the seat association. An account can have one seat per game and each seat can have one account. Results are computed from the current final counts on ended games. The browser-only log is separate.

Run node --test tests/db/accounts.test.mjs for local policy and linking checks. The hosted verification script checks account RPC privileges when the corresponding schema is present.
