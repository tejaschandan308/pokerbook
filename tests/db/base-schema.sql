-- RECONSTRUCTED base schema for the LOCAL acceptance checks only.
-- It is NOT the hosted schema and must never be used to decide hosted behaviour.
--
-- What it is built from:
--   * columns, types and the integer final_chips: supabase/migrations/ and the
--     supplied function return types (id uuid, name text, total_buy_ins integer,
--     final_chips integer, created_at timestamptz);
--   * the hosted exposure the user reported on 12 Oct 2026: RLS enabled and not
--     forced; one PERMISSIVE policy FOR ALL TO public USING (true) WITH CHECK
--     (true) on each table; anon and authenticated holding table-level SELECT,
--     INSERT, UPDATE, DELETE.
-- What is ASSUMED (not evidenced), chosen to make the checks stricter:
--   * anon/authenticated also hold TRUNCATE, REFERENCES and TRIGGER (Supabase's
--     usual default grants), and a stray SELECT is granted to PUBLIC on players,
--     so the cutover has to remove inherited access too;
--   * primary keys, defaults (gen_random_uuid(), now(), 'active'), NOT NULLs
--     and the players -> sessions foreign key with ON DELETE CASCADE;
--   * the table owner (pb_owner) is a non-superuser without BYPASSRLS, so the
--     definer functions are only exempt from RLS because they own the tables
--     (hosted: the postgres role). pb_owner stands in for postgres.
-- host_pin and short_code are NOT created here: the repo's migrations add them.

CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN BYPASSRLS;
CREATE ROLE pb_owner NOLOGIN;

DO $$
BEGIN
  EXECUTE format('GRANT CREATE ON DATABASE %I TO pb_owner', current_database());
END $$;

GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role, pb_owner;
GRANT CREATE ON SCHEMA public TO pb_owner;

-- Supabase grants EXECUTE on new public functions to these roles by default.
ALTER DEFAULT PRIVILEGES FOR ROLE pb_owner IN SCHEMA public
  GRANT EXECUTE ON FUNCTIONS TO anon, authenticated, service_role;

SET ROLE pb_owner;

CREATE TABLE public.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text,
  buy_in_amount integer NOT NULL,
  status text NOT NULL DEFAULT 'active',
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz
);

CREATE TABLE public.players (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES public.sessions (id) ON DELETE CASCADE,
  name text NOT NULL,
  total_buy_ins integer NOT NULL DEFAULT 1,
  final_chips integer,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.players ENABLE ROW LEVEL SECURITY;

CREATE POLICY "Allow all" ON public.sessions FOR ALL TO public USING (true) WITH CHECK (true);
CREATE POLICY "Allow all" ON public.players FOR ALL TO public USING (true) WITH CHECK (true);

GRANT SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER
  ON public.sessions, public.players TO anon, authenticated;
GRANT ALL ON public.sessions, public.players TO service_role;
GRANT SELECT ON public.players TO PUBLIC;

RESET ROLE;
