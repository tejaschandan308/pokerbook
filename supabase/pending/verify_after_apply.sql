-- READ-ONLY verification, safe to run any time in the Supabase SQL editor. It
-- selects catalog metadata only: no row data, no PIN values.
--
-- Returns one row per check with ok = true/false. Run it:
--   * after the additive SQL (steps 3-5 in README): the function checks should
--     pass; the "table access" checks are EXPECTED TO FAIL until cutover, which
--     is the point: it shows the exposure is still there;
--   * after the cutover: every row must be true.
-- A true row is a statement about the catalog on the database you ran it on.
-- It does not test the API schema cache, Realtime, or concurrency, does not read
-- function bodies (dynamic SQL that reads sessions is invisible to it), and does
-- not see which schemas the API exposes. It does not replace inventory_checks.sql
-- or review. The cutover runs the same conditions before it commits; a false row
-- after the cutover means something changed since, or the SQL was edited.
--
-- Views: an ordinary view runs with its OWNER's table rights, so any view or
-- materialized view over sessions/players that anon/authenticated can touch
-- (grant, column grant, PUBLIC, inherited) bypasses the table revokes. Each one
-- is its own false row, plus a summary row.

WITH RECURSIVE expected(sig) AS (
  VALUES
    ('public.session_has_pin(uuid)'),
    ('public.verify_session_pin(uuid, text)'),
    ('public.add_player_with_pin(uuid, text, text)'),
    ('public.adjust_player_buy_in(uuid, integer, text)'),
    ('public.increment_player_buy_in(uuid, text)'),
    ('public.delete_player_with_pin(uuid, uuid, text)'),
    ('public.update_player_with_pin(uuid, uuid, text, integer, numeric)'),
    ('public.end_session_with_pin(uuid, text)'),
    ('public.finalize_session_with_pin(uuid, text, jsonb)'),
    ('public.create_session_with_players(text, integer, text, text, jsonb)')
),
fn AS (
  SELECT e.sig, to_regprocedure(e.sig) AS oid FROM expected e
  UNION ALL
  -- The original game-only cutover runs before the optional account schema.
  -- Once present, check each account RPC's owner, search path and exact grants.
  SELECT a.sig, to_regprocedure(a.sig)
  FROM (VALUES
    ('public.pb_invite_link(text,uuid,uuid)', 'private.pb_invite_links'),
    ('public.pb_can_view(uuid)', 'private.pb_clubs'),
    ('public.pb_clubs_home()', 'private.pb_clubs'),
    ('public.pb_club_details(uuid)', 'private.pb_clubs'),
    ('public.pb_club_action(text,uuid,jsonb)', 'private.pb_clubs'),
    ('public.pb_start_club_game(uuid,uuid,timestamp with time zone,text,integer,text,text,jsonb)', 'private.pb_clubs'),
    ('public.pb_board()', 'public.pb_profiles'),
    ('public.pb_profile_cards()', 'public.pb_profiles'),
    ('public.pb_join_table(uuid,text,uuid)', 'private.pb_seat_requests'),
    ('public.pb_host_seats(uuid,text,text,uuid,boolean)', 'private.pb_seat_requests')
  ) a(sig, dependency)
  WHERE to_regclass(a.dependency) IS NOT NULL
    AND (a.sig <> 'public.pb_profile_cards()' OR EXISTS (SELECT FROM pg_attribute WHERE attrelid=to_regclass('public.pb_profiles') AND attname='avatar' AND NOT attisdropped))
),
hfn AS (
  SELECT h.sig, to_regprocedure(h.sig) AS oid
  FROM (VALUES ('private.normalize_name(text)'), ('private.assert_host(uuid, text, boolean)')) h(sig)
),
-- One role must own both tables (RLS not forced); the CTE is empty otherwise.
owner_ok AS (
  SELECT cs.relowner AS owner,
         has_table_privilege(cs.relowner, cs.oid, 'SELECT')
         AND has_table_privilege(cs.relowner, cs.oid, 'INSERT')
         AND has_table_privilege(cs.relowner, cs.oid, 'UPDATE')
         AND has_table_privilege(cs.relowner, cp.oid, 'SELECT')
         AND has_table_privilege(cs.relowner, cp.oid, 'INSERT')
         AND has_table_privilege(cs.relowner, cp.oid, 'UPDATE')
         AND has_table_privilege(cs.relowner, cp.oid, 'DELETE')
         AND has_schema_privilege(cs.relowner, 'public', 'USAGE')
         AND COALESCE(has_schema_privilege(cs.relowner, to_regnamespace('private'), 'USAGE'), false)
         AND (SELECT count(*) = 2 AND bool_and(COALESCE(hp.proowner = cs.relowner
                     AND has_function_privilege(cs.relowner, hp.oid, 'EXECUTE'), false))
              FROM hfn JOIN pg_proc hp ON hp.oid = hfn.oid) AS can_operate
  FROM pg_class cs, pg_class cp
  WHERE cs.oid = to_regclass('public.sessions') AND cp.oid = to_regclass('public.players')
    AND cs.relowner = cp.relowner AND NOT cs.relforcerowsecurity AND NOT cp.relforcerowsecurity
),
-- Views / matviews depending (nested too) on the protected tables that an API
-- role can touch by any route: own or column grant, PUBLIC, inheritance.
dep(relid) AS (
  SELECT 'public.sessions'::regclass::oid
  UNION SELECT 'public.players'::regclass::oid
  UNION
  SELECT r.ev_class
  FROM dep
  JOIN pg_depend d ON d.refclassid = 'pg_class'::regclass AND d.refobjid = dep.relid AND d.classid = 'pg_rewrite'::regclass
  JOIN pg_rewrite r ON r.oid = d.objid
  WHERE r.ev_class <> dep.relid
),
exposed AS (
  SELECT DISTINCT c.oid::regclass::text AS name, x.rolname
  FROM dep
  JOIN pg_class c ON c.oid = dep.relid AND c.relkind IN ('v', 'm')
  CROSS JOIN (VALUES ('anon'), ('authenticated')) x(rolname)
  WHERE has_any_column_privilege(x.rolname, c.oid, 'SELECT')
     OR has_any_column_privilege(x.rolname, c.oid, 'INSERT')
     OR has_any_column_privilege(x.rolname, c.oid, 'UPDATE')
     OR has_any_column_privilege(x.rolname, c.oid, 'REFERENCES')
     OR has_table_privilege(x.rolname, c.oid, 'DELETE')
     OR has_table_privilege(x.rolname, c.oid, 'TRUNCATE')
     OR has_table_privilege(x.rolname, c.oid, 'TRIGGER')
),
checks AS (
  SELECT 'function installed: ' || sig AS check_name, oid IS NOT NULL AS ok FROM fn
  UNION ALL
  SELECT 'SECURITY DEFINER + fixed search_path: ' || fn.sig,
         COALESCE((SELECT p.prosecdef AND EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c IN ('search_path=""', 'search_path='))
                   FROM pg_proc p WHERE p.oid = fn.oid), false)
  FROM fn
  UNION ALL
  SELECT 'EXECUTE: expected API roles only, PUBLIC no: ' || fn.sig,
         COALESCE((SELECT (has_function_privilege('anon', p.oid, 'EXECUTE')
                            = (fn.sig NOT IN ('public.pb_invite_link(text,uuid,uuid)', 'public.pb_clubs_home()', 'public.pb_club_details(uuid)', 'public.pb_club_action(text,uuid,jsonb)', 'public.pb_start_club_game(uuid,uuid,timestamp with time zone,text,integer,text,text,jsonb)', 'public.pb_board()', 'public.pb_profile_cards()', 'public.pb_join_table(uuid,text,uuid)')))
                      AND has_function_privilege('authenticated', p.oid, 'EXECUTE')
                      AND NOT EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0)
                   FROM pg_proc p WHERE p.oid = fn.oid), false)
  FROM fn
  UNION ALL
  SELECT 'no unreviewed public function callable by anon/authenticated: ' || p.oid::regprocedure::text, false
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND (has_function_privilege('anon', p.oid, 'EXECUTE') OR has_function_privilege('authenticated', p.oid, 'EXECUTE'))
    AND p.oid NOT IN (SELECT oid FROM fn WHERE oid IS NOT NULL)
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  UNION ALL
  SELECT 'private functions not executable by anon/authenticated: ' || p.oid::regprocedure::text,
         NOT has_function_privilege('anon', p.oid, 'EXECUTE') AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
  FROM pg_proc p
  WHERE p.pronamespace = to_regnamespace('private')
    AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.classid = 'pg_proc'::regclass AND d.objid = p.oid AND d.deptype = 'e')
  -- ── owners: the same conditions the cutover enforces, for ALL ten RPCs ──
  UNION ALL
  SELECT 'RPC owner is the table owner and can still operate (tables, schemas, helpers): ' || fn.sig,
         COALESCE((SELECT p.proowner = o.owner AND o.can_operate
                   FROM pg_proc p, owner_ok o WHERE p.oid = fn.oid), false)
  FROM fn
  UNION ALL
  SELECT 'private helper installed, owned by the table owner, closed to anon/authenticated: ' || h.sig,
         COALESCE((SELECT p.proowner = o.owner
                          AND NOT has_function_privilege('anon', p.oid, 'EXECUTE')
                          AND NOT has_function_privilege('authenticated', p.oid, 'EXECUTE')
                   FROM pg_proc p, owner_ok o WHERE p.oid = h.oid), false)
  FROM hfn h
  UNION ALL
  SELECT 'sessions and players have one owner, which is not an API role',
         EXISTS (SELECT 1 FROM owner_ok o WHERE pg_get_userbyid(o.owner) NOT IN ('anon', 'authenticated'))
  -- ── views: an ordinary view uses its OWNER's table rights ──
  UNION ALL
  SELECT 'TABLE ACCESS: no view or materialized view over sessions/players is accessible to anon/authenticated',
         NOT EXISTS (SELECT 1 FROM exposed)
  UNION ALL
  SELECT 'TABLE ACCESS: ' || e.rolname || ' can reach sessions/players data through view ' || e.name, false
  FROM exposed e
  -- ── table access (expected false until the cutover) ──
  UNION ALL
  SELECT 'TABLE ACCESS: ' || r.rolname || ' has no INSERT/UPDATE/DELETE/TRUNCATE on sessions or players',
         NOT (has_table_privilege(r.rolname, 'public.sessions', 'INSERT, UPDATE, DELETE, TRUNCATE')
              OR has_table_privilege(r.rolname, 'public.players', 'INSERT, UPDATE, DELETE, TRUNCATE')
              OR has_any_column_privilege(r.rolname, 'public.sessions', 'INSERT, UPDATE')
              OR has_any_column_privilege(r.rolname, 'public.players', 'INSERT, UPDATE'))
  FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')
  UNION ALL
  SELECT 'TABLE ACCESS: ' || r.rolname || ' cannot read sessions.host_pin (table- or column-level)',
         NOT has_column_privilege(r.rolname, 'public.sessions', 'host_pin', 'SELECT')
  FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')
  UNION ALL
  SELECT 'TABLE ACCESS: ' || r.rolname || ' can still read the safe session columns',
         has_column_privilege(r.rolname, 'public.sessions', 'id', 'SELECT')
         AND has_column_privilege(r.rolname, 'public.sessions', 'short_code', 'SELECT')
         AND has_column_privilege(r.rolname, 'public.sessions', 'status', 'SELECT')
  FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')
  UNION ALL
  SELECT 'TABLE ACCESS: ' || r.rolname || ' can still read the player columns',
         has_column_privilege(r.rolname, 'public.players', 'session_id', 'SELECT')
         AND has_column_privilege(r.rolname, 'public.players', 'total_buy_ins', 'SELECT')
  FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')
  UNION ALL
  SELECT 'TABLE ACCESS: no ACL entry for PUBLIC on sessions/players (table or column)',
         NOT EXISTS (
           SELECT 1 FROM pg_class c, aclexplode(c.relacl) a
           WHERE c.oid IN ('public.sessions'::regclass, 'public.players'::regclass) AND a.grantee = 0
         ) AND NOT EXISTS (
           SELECT 1 FROM pg_attribute t, aclexplode(t.attacl) a
           WHERE t.attrelid IN ('public.sessions'::regclass, 'public.players'::regclass) AND a.grantee = 0
         )
  UNION ALL
  SELECT 'TABLE ACCESS: only read-only SELECT policies on sessions/players, RLS on and not forced',
         (SELECT count(*) = 2 AND bool_and(cmd = 'SELECT' AND replace(qual,'public.','') = CASE
           WHEN to_regclass('private.pb_clubs') IS NULL THEN 'true'
           WHEN tablename='sessions' THEN 'pb_can_view(id)' ELSE 'pb_can_view(session_id)' END) FROM pg_policies
            WHERE schemaname = 'public' AND tablename IN ('sessions', 'players'))
         AND (SELECT bool_and(relrowsecurity AND NOT relforcerowsecurity) FROM pg_class
                WHERE oid IN ('public.sessions'::regclass, 'public.players'::regclass))
  UNION ALL
  SELECT 'sessions is not in any Realtime publication (it would broadcast host_pin)',
         NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE schemaname = 'public' AND tablename = 'sessions')
)
SELECT check_name, ok FROM checks ORDER BY ok, check_name;
