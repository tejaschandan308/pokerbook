-- PENDING — not applied. DO NOT RUN until the release plan in
-- supabase/pending/README.md says so. This is the CUTOVER phase.
--
-- What it does (one transaction; any failed guard rolls everything back):
--   1. Refuses to run, before anything is changed, unless:
--      * all ten RPCs the client needs are installed as SECURITY DEFINER with a
--        fixed search_path, executable by anon AND authenticated, not by PUBLIC;
--      * every one of them, and both private helpers, is owned by the single
--        role that owns BOTH tables, and that role still holds the table,
--        schema and helper privileges the bodies need after the revokes below.
--        BYPASSRLS is not a substitute: it skips row policies but grants no
--        table privilege and no access to the private helpers;
--      * no view or materialized view depending on sessions/players (directly or
--        nested) is readable or writable by anon/authenticated by any route
--        (own grant, column grant, PUBLIC, inherited membership). Such a view
--        runs with its OWNER's table rights, so revoking the base tables does
--        not close it. This script never drops or alters views or revokes
--        anything on them: review the view named in the error, remove its
--        API-role access (or the view) yourself, then re-run;
--      * no other function in public (extension members excepted) or private is
--        callable by anon/authenticated. Nothing is revoked on those either.
--   2. Replaces the permissive "ALL / USING (true)" policies on public.sessions
--      and public.players with read-only SELECT policies. It aborts rather
--      than guess if it finds any other kind of policy.
--   3. Resets EXECUTE on the two private helpers for PUBLIC, anon and
--      authenticated (inherited or global default privileges can leave direct
--      grants), then removes every table-level and column-level privilege from
--      PUBLIC, anon and authenticated and grants back SELECT on explicit safe
--      columns only. sessions.host_pin is not among them.
--   4. Re-runs the same catalog checks on the final state and verifies the
--      table/column result, aborting if anon/authenticated could still write or
--      read host_pin by any route (including inherited role membership).
--
-- BOUNDS. These are catalog checks. They do not read function bodies, so a
-- function (or a view calling one) that reads sessions dynamically is not
-- detected. They do not see which schemas the API exposes, foreign tables,
-- publications, or grants made after the commit. They do not replace the hosted
-- preflight (inventory_checks.sql) or a human review of the exposed schemas.
--
-- After this runs:
--   * anon/authenticated cannot INSERT, UPDATE, DELETE or TRUNCATE either
--     table, and cannot read host_pin. All changes go through the RPCs.
--   * `select=*` on sessions fails with "permission denied" (it names host_pin).
--     Clients must list columns, as this app does everywhere.
--   * Reading sessions and players stays PUBLIC BY DESIGN: anyone holding the
--     public anon key can list every session's name, buy-in, short code and
--     status, and every player's name and counts, not only ones they have a
--     link for. The UI looking up one id is not access control. Sessions are
--     not private after this change, they are only no longer writable or
--     PIN-readable by direct access.
--   * service_role and the table owner (postgres) are untouched.
--   * Old open tabs that still create sessions by direct INSERT will fail
--     ("Couldn't create the session") until reloaded onto the new client.
--
-- Realtime: postgres_changes on players needs SELECT as the subscribing role.
-- With column-level grants, whether Realtime delivers is UNVERIFIED here. The
-- app does not depend on it (broadcast pings + focus/poll refresh), and the
-- optional players publication file must not be treated as proven.
--
-- Future tables: Supabase's default privileges grant new tables to anon and
-- authenticated. This file does not change default privileges; review any new
-- table explicitly.
--
-- There is no automatic undo. Roll forward (fix the RPC), do not re-grant. See
-- "Rollback / fix-forward" in the README.

BEGIN;

-- ─── 1. Guards: refuse to cut over onto missing or unsafe objects ──────────
-- One checking routine, run BEFORE any change (phase 'pre': "blocked") and
-- again on the final state (phase 'post': "failed"). It lives in pg_temp, so it
-- disappears with the transaction, and is dropped explicitly before COMMIT.
CREATE FUNCTION pg_temp.pb_cutover_checks(p_phase text) RETURNS void
LANGUAGE plpgsql AS $chk$
DECLARE
  prefix constant text := CASE WHEN p_phase = 'pre' THEN 'cutover blocked: ' ELSE 'cutover failed: ' END;
  -- THE list of required RPCs: used for the security, EXECUTE and owner checks.
  sigs constant text[] := ARRAY[
    'public.session_has_pin(uuid)',
    'public.verify_session_pin(uuid, text)',
    'public.add_player_with_pin(uuid, text, text)',
    'public.adjust_player_buy_in(uuid, integer, text)',
    'public.increment_player_buy_in(uuid, text)',
    'public.delete_player_with_pin(uuid, uuid, text)',
    'public.update_player_with_pin(uuid, uuid, text, integer, numeric)',
    'public.end_session_with_pin(uuid, text)',
    'public.finalize_session_with_pin(uuid, text, jsonb)',
    'public.create_session_with_players(text, integer, text, text, jsonb)'
  ];
  helpers constant text[] := ARRAY[
    'private.normalize_name(text)',
    'private.assert_host(uuid, text, boolean)'
  ];
  sig text;
  item text;
  fn oid;
  role_name text;
  tbl_owner oid;
  players_owner oid;
  fn_oids oid[];
  helper_oids oid[];
  problems text;
BEGIN
  -- 1a. Every required RPC: installed, definer, fixed search_path, EXECUTE for
  --     BOTH API roles and not for PUBLIC.
  FOREACH sig IN ARRAY sigs LOOP
    fn := to_regprocedure(sig);
    IF fn IS NULL THEN
      RAISE EXCEPTION '%', prefix || sig || ' is not installed';
    END IF;
    IF NOT EXISTS (
      SELECT 1 FROM pg_proc p
      WHERE p.oid = fn
        AND p.prosecdef
        AND EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c IN ('search_path=""', 'search_path='))
    ) THEN
      RAISE EXCEPTION '%', prefix || sig || ' is not SECURITY DEFINER with a fixed search_path';
    END IF;
    FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
      IF NOT has_function_privilege(role_name, fn, 'EXECUTE') THEN
        RAISE EXCEPTION '%', prefix || role_name || ' cannot execute ' || sig;
      END IF;
    END LOOP;
    IF EXISTS (
      SELECT 1 FROM pg_proc p, aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a
      WHERE p.oid = fn AND a.grantee = 0
    ) THEN
      RAISE EXCEPTION '%', prefix || sig || ' is executable by PUBLIC';
    END IF;
  END LOOP;

  -- 1b. Owners. A definer RPC runs as its owner. Row policies only stop an
  --     owner that does not own the table, and BYPASSRLS fixes that but grants
  --     nothing else (table privileges, private-schema access). Conservative
  --     rule: one role owns both tables, all ten RPCs and both helpers, and
  --     still holds what the bodies need. Any other owner is refused, not
  --     guessed at.
  SELECT c.relowner INTO tbl_owner FROM pg_class c WHERE c.oid = to_regclass('public.sessions');
  SELECT c.relowner INTO players_owner FROM pg_class c WHERE c.oid = to_regclass('public.players');
  IF tbl_owner IS NULL OR players_owner IS NULL THEN
    RAISE EXCEPTION '%', prefix || 'public.sessions or public.players is missing';
  END IF;
  IF tbl_owner <> players_owner THEN
    RAISE EXCEPTION '%', prefix || 'sessions is owned by ' || pg_get_userbyid(tbl_owner)
      || ' but players by ' || pg_get_userbyid(players_owner);
  END IF;
  IF pg_get_userbyid(tbl_owner) IN ('anon', 'authenticated') THEN
    RAISE EXCEPTION '%', prefix || 'the table owner is an API role';
  END IF;
  FOREACH item IN ARRAY ARRAY['public.sessions', 'public.players'] LOOP
    IF EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = item::regclass AND c.relforcerowsecurity) THEN
      RAISE EXCEPTION '%', prefix || item || ' has FORCE ROW LEVEL SECURITY, which would also bind the function owner';
    END IF;
  END LOOP;

  FOREACH sig IN ARRAY sigs || helpers LOOP
    fn := to_regprocedure(sig);
    IF fn IS NULL THEN
      RAISE EXCEPTION '%', prefix || sig || ' is not installed (apply 20261012000000_harden_host_rpcs.sql)';
    END IF;
    IF (SELECT p.proowner FROM pg_proc p WHERE p.oid = fn) <> tbl_owner THEN
      RAISE EXCEPTION '%', prefix || sig || ' is owned by '
        || (SELECT pg_get_userbyid(p.proowner) FROM pg_proc p WHERE p.oid = fn)
        || ', not by the table owner ' || pg_get_userbyid(tbl_owner)
        || '. BYPASSRLS or a table grant does not make another owner safe.';
    END IF;
    IF NOT has_function_privilege(tbl_owner, fn, 'EXECUTE') THEN
      RAISE EXCEPTION '%', prefix || 'owner ' || pg_get_userbyid(tbl_owner) || ' cannot execute ' || sig;
    END IF;
  END LOOP;
  -- has_*_privilege with a list is "any of"; test one privilege at a time.
  FOREACH item IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE'] LOOP
    IF NOT has_table_privilege(tbl_owner, 'public.sessions', item) THEN
      RAISE EXCEPTION '%', prefix || 'owner ' || pg_get_userbyid(tbl_owner) || ' lacks ' || item || ' on public.sessions';
    END IF;
  END LOOP;
  FOREACH item IN ARRAY ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE'] LOOP
    IF NOT has_table_privilege(tbl_owner, 'public.players', item) THEN
      RAISE EXCEPTION '%', prefix || 'owner ' || pg_get_userbyid(tbl_owner) || ' lacks ' || item || ' on public.players';
    END IF;
  END LOOP;
  FOREACH item IN ARRAY ARRAY['public', 'private'] LOOP
    IF NOT has_schema_privilege(tbl_owner, item, 'USAGE') THEN
      RAISE EXCEPTION '%', prefix || 'owner ' || pg_get_userbyid(tbl_owner) || ' lacks USAGE on schema ' || item;
    END IF;
  END LOOP;

  -- 1c. Views / materialized views depending (nested too) on the protected
  --     tables. They run with the VIEW OWNER's rights, so base-table revokes do
  --     not close them. Any API-role privilege on one, from any source, is
  --     refused (this includes mutation through auto-updatable views).
  WITH RECURSIVE dep(relid) AS (
    SELECT 'public.sessions'::regclass::oid
    UNION SELECT 'public.players'::regclass::oid
    UNION
    SELECT r.ev_class
    FROM dep
    JOIN pg_depend d ON d.refclassid = 'pg_class'::regclass AND d.refobjid = dep.relid
                    AND d.classid = 'pg_rewrite'::regclass
    JOIN pg_rewrite r ON r.oid = d.objid
    WHERE r.ev_class <> dep.relid
  )
  SELECT string_agg(DISTINCT c.oid::regclass::text || ' (' || x.rolname || ')', ', ')
  INTO problems
  FROM dep
  JOIN pg_class c ON c.oid = dep.relid AND c.relkind IN ('v', 'm')
  CROSS JOIN (VALUES ('anon'), ('authenticated')) x(rolname)
  WHERE has_any_column_privilege(x.rolname, c.oid, 'SELECT')
     OR has_any_column_privilege(x.rolname, c.oid, 'INSERT')
     OR has_any_column_privilege(x.rolname, c.oid, 'UPDATE')
     OR has_any_column_privilege(x.rolname, c.oid, 'REFERENCES')
     OR has_table_privilege(x.rolname, c.oid, 'DELETE')
     OR has_table_privilege(x.rolname, c.oid, 'TRUNCATE')
     OR has_table_privilege(x.rolname, c.oid, 'TRIGGER');
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION '%', prefix || 'view/materialized view over sessions/players is accessible to an API role: '
      || problems || '. It uses its owner''s table rights, so revoking the base tables would not close it. '
      || 'Review it and remove that access (or the view) yourself; this script will not.';
  END IF;

  -- 1d. No other callable function. Extension members are not reviewed here.
  fn_oids := ARRAY(SELECT to_regprocedure(s)::oid FROM unnest(sigs) s);
  helper_oids := ARRAY(SELECT to_regprocedure(s)::oid FROM unnest(helpers) s);
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO problems
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND NOT (p.oid = ANY (fn_oids))
    AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e');
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION '%', prefix || 'unreviewed public function(s) callable by anon/authenticated: ' || problems
      || '. Review them and revoke EXECUTE yourself if unwanted; this script will not.';
  END IF;
  -- The two helpers are reset explicitly further down, so in phase 'pre' a stray
  -- direct grant on them is fixed, not refused. Anything else in private is not ours.
  SELECT string_agg(p.oid::regprocedure::text, ', ') INTO problems
  FROM pg_proc p
  WHERE p.pronamespace = 'private'::regnamespace
    AND (p_phase <> 'pre' OR NOT (p.oid = ANY (helper_oids)))
    AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e');
  IF problems IS NOT NULL THEN
    RAISE EXCEPTION '%', prefix || 'function(s) in schema private callable by anon/authenticated: ' || problems
      || '. Review them and revoke EXECUTE yourself if unwanted; this script will not touch unrelated functions.';
  END IF;
END
$chk$;

DO $guard$ BEGIN PERFORM pg_temp.pb_cutover_checks('pre'); END $guard$;

-- ─── 2. Policies: drop the open ALL policies, add read-only ones ───────────
DO $policies$
DECLARE
  pol record;
BEGIN
  FOR pol IN
    SELECT schemaname, tablename, policyname, cmd, permissive, qual, with_check
    FROM pg_policies
    WHERE schemaname = 'public' AND tablename IN ('sessions', 'players')
  LOOP
    IF pol.policyname IN ('sessions_public_read', 'players_public_read') THEN
      CONTINUE; -- ours from a previous run; recreated below
    END IF;
    IF pol.permissive = 'PERMISSIVE' AND pol.cmd = 'ALL' AND pol.qual = 'true' AND pol.with_check = 'true' THEN
      EXECUTE format('DROP POLICY %I ON %I.%I', pol.policyname, pol.schemaname, pol.tablename);
    ELSE
      RAISE EXCEPTION 'cutover blocked: unexpected policy % on % (cmd %, %). Review by hand.',
        pol.policyname, pol.tablename, pol.cmd, pol.permissive;
    END IF;
  END LOOP;
END $policies$;

ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;
-- Deliberately NOT FORCE: the table owner (and so the definer RPCs) must keep working.

DROP POLICY IF EXISTS sessions_public_read ON public.sessions;
DROP POLICY IF EXISTS players_public_read ON public.players;
CREATE POLICY sessions_public_read ON public.sessions FOR SELECT TO anon, authenticated USING (true);
CREATE POLICY players_public_read ON public.players FOR SELECT TO anon, authenticated USING (true);

-- ─── 3. Private helpers + table privileges ─────────────────────────────────
-- Helpers: reset EXECUTE for PUBLIC *and* the API roles. Inherited or global
-- default privileges can leave direct grants that a PUBLIC-only revoke misses.
-- Only these two helpers are touched.
REVOKE ALL ON FUNCTION private.normalize_name(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.assert_host(uuid, text, boolean) FROM PUBLIC, anon, authenticated;

-- Table-level REVOKE also removes column-level grants on that table for the
-- named roles. PUBLIC is revoked too in case a grant was made to it.
REVOKE ALL ON TABLE public.sessions FROM PUBLIC, anon, authenticated;
REVOKE ALL ON TABLE public.players FROM PUBLIC, anon, authenticated;
-- Belt and braces: explicit column-level revoke on the sensitive column.
REVOKE ALL (host_pin) ON TABLE public.sessions FROM PUBLIC, anon, authenticated;

-- Safe, explicit read columns. Everything the client reads, nothing else.
-- sessions: id,name,buy_in_amount,short_code,status,ended_at (the short-code
-- redirect reads id,status filtered on short_code).
GRANT SELECT (id, name, buy_in_amount, short_code, status, ended_at)
  ON TABLE public.sessions TO anon, authenticated;
-- players: id,name,total_buy_ins,final_chips,created_at, filtered on session_id.
GRANT SELECT (id, session_id, name, total_buy_ins, final_chips, created_at)
  ON TABLE public.players TO anon, authenticated;

-- ─── 4. Post-conditions: abort if any write or host_pin route remains ──────
DO $verify$
DECLARE
  role_name text;
  tbl text;
  col record;
  priv text;
BEGIN
  FOREACH role_name IN ARRAY ARRAY['anon', 'authenticated'] LOOP
    FOREACH tbl IN ARRAY ARRAY['public.sessions', 'public.players'] LOOP
      FOREACH priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'] LOOP
        IF has_table_privilege(role_name, tbl, priv) THEN
          RAISE EXCEPTION 'cutover failed: % still has table % on % (inherited or via PUBLIC?)', role_name, priv, tbl;
        END IF;
      END LOOP;
      -- SELECT at table level would expose every column, including host_pin.
      IF has_table_privilege(role_name, tbl, 'SELECT') THEN
        RAISE EXCEPTION 'cutover failed: % still has table-level SELECT on %', role_name, tbl;
      END IF;
      FOR col IN
        SELECT a.attname FROM pg_attribute a
        WHERE a.attrelid = tbl::regclass AND a.attnum > 0 AND NOT a.attisdropped
      LOOP
        FOREACH priv IN ARRAY ARRAY['INSERT', 'UPDATE', 'REFERENCES'] LOOP
          IF has_column_privilege(role_name, tbl, col.attname, priv) THEN
            RAISE EXCEPTION 'cutover failed: % can % column %.%', role_name, priv, tbl, col.attname;
          END IF;
        END LOOP;
      END LOOP;
    END LOOP;
    IF has_column_privilege(role_name, 'public.sessions', 'host_pin', 'SELECT') THEN
      RAISE EXCEPTION 'cutover failed: % can still SELECT sessions.host_pin', role_name;
    END IF;
  END LOOP;
END $verify$;

-- The same catalog checks on the final state: owners can still operate after
-- the revokes, helpers are closed, no view or unreviewed function route.
DO $final$ BEGIN PERFORM pg_temp.pb_cutover_checks('post'); END $final$;
DROP FUNCTION pg_temp.pb_cutover_checks(text);

COMMIT;
