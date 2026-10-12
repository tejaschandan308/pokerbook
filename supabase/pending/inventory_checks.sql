-- READ-ONLY PREFLIGHT. Safe to run in the Supabase SQL editor: every statement
-- is a SELECT against system catalogs, plus three aggregate counts. Nothing is
-- changed and no row data, names or PIN values are returned.
--
-- Run this BEFORE any other pending SQL and keep the output with the release
-- notes. It fills in what the repo cannot show, because the repo lacks the
-- complete base schema and tests/db/base-schema.sql is only a reconstruction.
--
-- Already known from the 12 Oct 2026 inventory (do not re-derive, but confirm
-- nothing has changed since): RLS on, not forced; one PERMISSIVE ALL USING
-- (true) policy per table; anon+authenticated hold table-level SELECT/INSERT/
-- UPDATE/DELETE and SELECT on sessions.host_pin; all eight deployed RPCs are
-- SECURITY INVOKER and executable by anon; finalize_session_with_pin absent.
--
-- Not answerable from SQL: which schemas the API exposes. Check in the Supabase
-- dashboard (API settings -> Exposed schemas) that "private" is NOT listed.

-- 0. Server version and whether the names this plan will create already exist.
SELECT version() AS server_version;
SELECT 'schema private exists' AS finding, n.nspname, pg_get_userbyid(n.nspowner) AS owner
FROM pg_namespace n WHERE n.nspname = 'private';
SELECT 'function already present' AS finding, p.oid::regprocedure::text AS function, pg_get_userbyid(p.proowner) AS owner
FROM pg_proc p
WHERE p.proname IN ('create_session_with_players', 'finalize_session_with_pin', 'normalize_name', 'assert_host')
  AND p.pronamespace IN (SELECT oid FROM pg_namespace WHERE nspname IN ('public', 'private'))
ORDER BY 2;

-- 1. Tables: type, owner, RLS, replica identity.
SELECT c.relname AS table_name,
       CASE c.relkind WHEN 'r' THEN 'table' WHEN 'p' THEN 'partitioned' WHEN 'v' THEN 'view' ELSE c.relkind::text END AS kind,
       pg_get_userbyid(c.relowner) AS owner,
       c.relrowsecurity AS rls_enabled, c.relforcerowsecurity AS rls_forced,
       CASE c.relreplident WHEN 'f' THEN 'full' WHEN 'd' THEN 'default' WHEN 'n' THEN 'nothing' ELSE 'index' END AS replica_identity
FROM pg_class c
WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('sessions', 'players');

-- 2. Columns: exact types, nullability, defaults (gen_random_uuid()? now()? 'active'?).
SELECT table_name, ordinal_position, column_name, data_type, is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public' AND table_name IN ('sessions', 'players')
ORDER BY table_name, ordinal_position;

-- 3. Constraints and indexes (definitions only). Is there a unique short_code index?
--    Any unique constraint on player names? (The plan assumes there is NOT.)
SELECT conrelid::regclass::text AS table_name, conname, contype, pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE conrelid IN ('public.sessions'::regclass, 'public.players'::regclass)
ORDER BY 1, 3, 2;
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public' AND tablename IN ('sessions', 'players')
ORDER BY 1, 2;

-- 4. Triggers on the tables (anything that could fire on the new writes?).
SELECT tgrelid::regclass::text AS table_name, tgname, pg_get_triggerdef(oid) AS definition
FROM pg_trigger
WHERE tgrelid IN ('public.sessions'::regclass, 'public.players'::regclass) AND NOT tgisinternal
ORDER BY 1, 2;

-- 5. RLS policies.
SELECT tablename, policyname, permissive, cmd, roles, qual, with_check
FROM pg_policies
WHERE schemaname = 'public' AND tablename IN ('sessions', 'players')
ORDER BY tablename, policyname;

-- 6. Table-level grants for EVERY grantee, including PUBLIC (grantee 0) and any
--    role other than anon/authenticated.
SELECT c.relname AS table_name,
       CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS grantee,
       a.privilege_type, a.is_grantable
FROM pg_class c, aclexplode(c.relacl) a
WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('sessions', 'players')
ORDER BY 1, 2, 3;

-- 7. Column-level grants for every grantee (this is where a host_pin SELECT grant would show).
SELECT c.relname AS table_name, t.attname AS column_name,
       CASE a.grantee WHEN 0 THEN 'PUBLIC' ELSE a.grantee::regrole::text END AS grantee,
       a.privilege_type
FROM pg_attribute t JOIN pg_class c ON c.oid = t.attrelid, aclexplode(t.attacl) a
WHERE c.relnamespace = 'public'::regnamespace AND c.relname IN ('sessions', 'players')
ORDER BY 1, 2, 3, 4;

-- 8. Effective access for the API roles (table-level, any column, and host_pin).
SELECT r.rolname,
       has_table_privilege(r.rolname, 'public.sessions', 'SELECT')   AS sessions_select_table,
       has_table_privilege(r.rolname, 'public.sessions', 'INSERT')   AS sessions_insert,
       has_table_privilege(r.rolname, 'public.sessions', 'UPDATE')   AS sessions_update,
       has_table_privilege(r.rolname, 'public.sessions', 'DELETE')   AS sessions_delete,
       has_table_privilege(r.rolname, 'public.players',  'INSERT')   AS players_insert,
       has_table_privilege(r.rolname, 'public.players',  'UPDATE')   AS players_update,
       has_table_privilege(r.rolname, 'public.players',  'DELETE')   AS players_delete,
       has_column_privilege(r.rolname, 'public.sessions', 'host_pin', 'SELECT') AS host_pin_select,
       has_column_privilege(r.rolname, 'public.sessions', 'host_pin', 'UPDATE') AS host_pin_update
FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated');

-- 9. Role membership and attributes (inherited access cannot be revoked from the
--    table; it has to be fixed here). Also the roles that will own the definers.
SELECT m.roleid::regrole::text AS is_member_of, m.member::regrole::text AS role
FROM pg_auth_members m
WHERE m.member IN ('anon'::regrole, 'authenticated'::regrole)
   OR m.roleid IN ('anon'::regrole, 'authenticated'::regrole);
SELECT rolname, rolsuper, rolbypassrls, rolinherit, rolcanlogin
FROM pg_roles WHERE rolname IN ('postgres', 'anon', 'authenticated', 'service_role', 'authenticator', 'supabase_admin');

-- 10. Default privileges that will hand new tables/functions to API roles.
SELECT pg_get_userbyid(d.defaclrole) AS for_role, d.defaclnamespace::regnamespace::text AS in_schema,
       d.defaclobjtype AS object_type, d.defaclacl
FROM pg_default_acl d ORDER BY 1, 2, 3;

-- 11. Every function in public (and private): owner, security mode, search_path,
--     return type, who can execute (PUBLIC shown), and a hash of the definition so
--     the hosted body can be compared with the repo without printing it.
SELECT p.oid::regprocedure::text AS function,
       pg_get_userbyid(p.proowner) AS owner,
       p.prosecdef AS security_definer,
       p.proconfig AS settings,
       p.prorettype::regtype::text AS returns,
       has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can_execute,
       has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated_can_execute,
       EXISTS (SELECT 1 FROM aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS public_can_execute,
       md5(pg_get_functiondef(p.oid)) AS definition_md5
FROM pg_proc p
WHERE p.prokind = 'f'
  AND (p.pronamespace = 'public'::regnamespace OR p.pronamespace = (SELECT oid FROM pg_namespace WHERE nspname = 'private'))
ORDER BY 1;

-- 12. Views, materialised views and foreign tables that mention the tables or
--     host_pin (a view over sessions would be another read path). Names only.
SELECT schemaname AS schema_name, viewname AS name, 'view' AS kind FROM pg_views
WHERE schemaname NOT IN ('pg_catalog', 'information_schema') AND definition ~* '(sessions|players|host_pin)'
UNION ALL
SELECT schemaname, matviewname, 'materialized view' FROM pg_matviews
WHERE schemaname NOT IN ('pg_catalog', 'information_schema') AND definition ~* '(sessions|players|host_pin)'
ORDER BY 1, 2;

-- 13. Realtime publications: which tables (and which columns, PG15+) are published.
--     sessions must NOT be here: Realtime would broadcast rows containing host_pin.
SELECT pubname, puballtables, pubinsert, pubupdate, pubdelete FROM pg_publication ORDER BY 1;
SELECT p.pubname, pt.schemaname, pt.tablename, pt.attnames
FROM pg_publication p JOIN pg_publication_tables pt ON pt.pubname = p.pubname
ORDER BY 1, 2, 3;

-- 14. Aggregate counts only (no values): how many sessions exist, how many are
--     legacy PIN-less (they stay editable by anyone with the link, intentionally),
--     and whether any session already holds duplicate player names.
SELECT (SELECT count(*) FROM public.sessions) AS sessions,
       (SELECT count(*) FROM public.sessions WHERE host_pin IS NULL) AS sessions_without_pin,
       (SELECT count(*) FROM public.players) AS players;
SELECT count(*) AS sessions_with_duplicate_names FROM (
  SELECT session_id FROM public.players GROUP BY session_id, lower(btrim(name)) HAVING count(*) > 1
) d;
