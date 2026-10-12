-- PENDING — not applied. Review, then run manually in the Supabase SQL editor
-- (and move this file into supabase/migrations/ once applied).
--
-- Additive. Requires 20261012000000_harden_host_rpcs.sql (uses private.normalize_name).
-- See supabase/pending/README.md for the release order.
--
-- create_session_with_players: creates a session and its starting roster in ONE
-- transaction. It replaces the client's three separate calls (insert session,
-- insert players, compensating delete) so a failed or interrupted create can't
-- leave an orphan session or a partial roster, and so the restrictive phase can
-- remove anon's INSERT/DELETE on both tables.
--
-- Validation (server-side; the form validates the same rules for its inline
-- messages, but this is the authority):
--   p_name          optional; trimmed; empty -> NULL; at most 80 characters
--   p_buy_in_amount whole number 1..1,000,000
--   p_host_pin      exactly four digits (new sessions always get a PIN)
--   p_short_code    NULL or exactly 8 letters/digits (the existing format)
--   p_players       JSON array of 2..10 strings; each trimmed and
--                   whitespace-collapsed, 1..40 characters, case-insensitive
--                   unique within the roster
-- Any failure raises and rolls back everything. A short_code collision raises
-- SQLSTATE 23505 (unique_violation) from the INSERT, which the client uses to
-- retry with a fresh code, exactly as before. It relies on the unique index
-- sessions_short_code_unique_idx from 20260520000000.
--
-- Returns (id, short_code) only. It never returns host_pin.
--
-- Not guaranteed: if the response is lost after the transaction commits, the
-- client can't know the session exists and a retry creates a second session
-- (and the host never saw the first PIN). There's no idempotency key. At
-- worst that leaves an unused extra session; it is documented, not solved.
-- Anyone with the anon key can also create sessions at will; creation is open
-- by design and unthrottled.
--
-- Players are inserted one at a time with created_at = now() + n ms so the
-- roster has a deterministic order (a single multi-row insert would give every
-- row the same created_at when the column default is now()).

BEGIN;

DO $guard$
BEGIN
  IF to_regprocedure('private.normalize_name(text)') IS NULL THEN
    RAISE EXCEPTION 'apply 20261012000000_harden_host_rpcs.sql first (private.normalize_name is missing)';
  END IF;
END $guard$;

CREATE OR REPLACE FUNCTION public.create_session_with_players(
  p_name text,
  p_buy_in_amount integer,
  p_host_pin text,
  p_short_code text,
  p_players jsonb
)
RETURNS TABLE (id uuid, short_code text)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_name text;
  v_session_id uuid;
  v_player record;
  v_seen text[] := ARRAY[]::text[];
  v_key text;
  v_count integer;
BEGIN
  v_name := NULLIF(pg_catalog.regexp_replace(p_name, '^\s+|\s+$', '', 'g'), '');
  IF v_name IS NOT NULL AND pg_catalog.char_length(v_name) > 80 THEN
    RAISE EXCEPTION 'invalid session name';
  END IF;

  IF p_buy_in_amount IS NULL OR p_buy_in_amount < 1 OR p_buy_in_amount > 1000000 THEN
    RAISE EXCEPTION 'invalid buy-in amount';
  END IF;

  IF p_host_pin IS NULL OR p_host_pin !~ '^[0-9]{4}$' THEN
    RAISE EXCEPTION 'invalid host pin format';
  END IF;

  IF p_short_code IS NOT NULL AND p_short_code !~ '^[A-Za-z0-9]{8}$' THEN
    RAISE EXCEPTION 'invalid short code';
  END IF;

  IF p_players IS NULL OR pg_catalog.jsonb_typeof(p_players) <> 'array' THEN
    RAISE EXCEPTION 'invalid roster';
  END IF;
  v_count := pg_catalog.jsonb_array_length(p_players);
  IF v_count < 2 OR v_count > 10 THEN
    RAISE EXCEPTION 'invalid roster';
  END IF;

  -- Validate the whole roster before writing anything.
  FOR v_player IN
    SELECT e.value AS val, e.ord FROM pg_catalog.jsonb_array_elements(p_players) WITH ORDINALITY AS e(value, ord)
  LOOP
    IF pg_catalog.jsonb_typeof(v_player.val) <> 'string' THEN
      RAISE EXCEPTION 'invalid player name';
    END IF;
    v_key := private.normalize_name(v_player.val #>> '{}');
    IF v_key IS NULL OR pg_catalog.char_length(v_key) > 40 THEN
      RAISE EXCEPTION 'invalid player name';
    END IF;
    v_key := pg_catalog.lower(v_key);
    IF v_key = ANY (v_seen) THEN
      RAISE EXCEPTION 'duplicate player name';
    END IF;
    v_seen := v_seen || v_key;
  END LOOP;

  INSERT INTO public.sessions AS s (name, buy_in_amount, host_pin, short_code)
  VALUES (v_name, p_buy_in_amount, p_host_pin, p_short_code)
  RETURNING s.id INTO v_session_id;

  FOR v_player IN
    SELECT e.value AS val, e.ord FROM pg_catalog.jsonb_array_elements(p_players) WITH ORDINALITY AS e(value, ord)
    ORDER BY e.ord
  LOOP
    INSERT INTO public.players (session_id, name, total_buy_ins, created_at)
    VALUES (
      v_session_id,
      private.normalize_name(v_player.val #>> '{}'),
      1,
      pg_catalog.now() + (v_player.ord * interval '1 millisecond')
    );
  END LOOP;

  RETURN QUERY SELECT v_session_id, p_short_code;
END;
$$;

REVOKE ALL ON FUNCTION public.create_session_with_players(text, integer, text, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_session_with_players(text, integer, text, text, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.create_session_with_players(text, integer, text, text, jsonb) TO anon, authenticated;

COMMIT;
