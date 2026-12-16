-- PENDING — not applied. Review, then run manually in the Supabase SQL editor
-- (and move this file into supabase/migrations/ once applied).
--
-- Additive. See supabase/pending/README.md for the release order.
--
-- Re-creates the eight deployed PIN RPCs as SECURITY DEFINER functions with a
-- fixed search_path, schema-qualified names and explicit existence checks, so
-- they keep working after 20261012000002_restrict_table_access.sql removes
-- anon's direct table privileges.
--
-- THIS FILE ALONE DOES NOT MAKE ANYTHING SECURE. Until the restrictive phase
-- is applied, anon still has direct table writes and can read sessions.host_pin
-- (confirmed from the hosted metadata inventory of 12 Oct 2026).
--
-- Contract preserved for every function: name, argument names, order and
-- defaults, and return type (the player table is exactly
-- (id uuid, name text, total_buy_ins integer, final_chips integer, created_at timestamptz)).
-- update_player_with_pin still takes numeric p_final_chips.
-- CREATE OR REPLACE is used throughout; no DROP, so no gap in availability.
--
-- Behaviour that is deliberately NOT the same as the deployed bodies
-- (see "Compatibility decisions" in supabase/pending/README.md):
--   1. A missing session or player now raises ('session not found' /
--      'player not found') instead of being treated like a PIN-less session
--      and silently doing nothing. Existing PIN-less sessions keep working.
--   2. verify_session_pin returns false for a session that does not exist
--      (it returned true). It still returns true for an existing PIN-less
--      session, which is what the client's host-access check relies on.
--   3. update_player_with_pin / adjust_player_buy_in / add_player_with_pin
--      validate their inputs and raise on bad ones ('invalid buy-ins',
--      'invalid chips', 'invalid delta', 'invalid name', 'duplicate name').
--      Previously out-of-range numbers were written as given.
--   4. add_player_with_pin locks the session row so two concurrent adds of the
--      same name cannot both pass the duplicate check, and so it queues behind
--      finalize_session_with_pin. There is still no database unique constraint
--      on player names.
--   5. delete_player_with_pin is idempotent: a player that is not in the given
--      session is a no-op (it never touches another session's players).
--
-- NOT changed, and still true after this file:
--   * update_player_with_pin writes p_total_buy_ins, so an OLD tab that
--     saves per-player can still overwrite a newer buy-in with a stale one.
--     This file does not remove that legacy risk. The atomic client does not
--     call it. Retiring it is a separate, explicit compatibility decision.
--   * end_session_with_pin still rewrites ended_at.
--   * A 4-digit PIN has 10,000 values and nothing here throttles guesses.
--     verify_session_pin and every PIN-checked RPC can be guessed at network
--     speed. After the restrictive phase this is the remaining weakness; it is
--     not strong authentication.

BEGIN;

-- ─── Private helpers (not exposed through the API) ─────────────────────────
-- A schema that is not in Supabase's "exposed schemas" and that anon cannot
-- use, so these cannot be called through /rest/v1/rpc.
CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;

-- Trimmed, whitespace-collapsed display name; NULL when nothing is left.
-- Mirrors normalizePlayerName() in src/lib/player-names.ts.
CREATE OR REPLACE FUNCTION private.normalize_name(p_name text)
RETURNS text
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT NULLIF(
    pg_catalog.regexp_replace(
      pg_catalog.regexp_replace(p_name, '^\s+|\s+$', '', 'g'),
      '\s+', ' ', 'g'
    ),
    ''
  )
$$;

-- Raises unless the session exists and the PIN is acceptable. Returns nothing
-- (never the PIN). A session with no host_pin accepts any/no PIN: the
-- intentional legacy path. A missing session never does.
-- p_lock = true also locks the session row for the transaction.
CREATE OR REPLACE FUNCTION private.assert_host(p_session_id uuid, p_pin text, p_lock boolean DEFAULT false)
RETURNS void
LANGUAGE plpgsql
SET search_path = ''
AS $$
DECLARE
  v_found boolean;
  v_pin text;
BEGIN
  IF p_lock THEN
    SELECT true, s.host_pin INTO v_found, v_pin
    FROM public.sessions s WHERE s.id = p_session_id FOR UPDATE;
  ELSE
    SELECT true, s.host_pin INTO v_found, v_pin
    FROM public.sessions s WHERE s.id = p_session_id;
  END IF;

  IF v_found IS NOT TRUE THEN
    RAISE EXCEPTION 'session not found';
  END IF;

  IF v_pin IS NOT NULL AND (p_pin IS NULL OR v_pin <> p_pin) THEN
    RAISE EXCEPTION 'invalid pin';
  END IF;
END;
$$;

-- Not only PUBLIC: global or inherited default privileges can hand new functions
-- straight to anon/authenticated, so those are revoked explicitly as well.
REVOKE ALL ON FUNCTION private.normalize_name(text) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION private.assert_host(uuid, text, boolean) FROM PUBLIC, anon, authenticated;

-- ─── Boolean helpers ───────────────────────────────────────────────────────

-- True when the session exists and has a host_pin. Never returns the PIN.
CREATE OR REPLACE FUNCTION public.session_has_pin(p_session_id uuid)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  result boolean;
BEGIN
  SELECT (s.host_pin IS NOT NULL) INTO result FROM public.sessions s WHERE s.id = p_session_id;
  RETURN COALESCE(result, false);
END;
$$;

-- True when the supplied PIN matches, or when the EXISTING session has no PIN.
-- False for a wrong PIN and for a session that does not exist.
CREATE OR REPLACE FUNCTION public.verify_session_pin(p_session_id uuid, p_pin text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_found boolean;
  v_pin text;
BEGIN
  SELECT true, s.host_pin INTO v_found, v_pin FROM public.sessions s WHERE s.id = p_session_id;
  IF v_found IS NOT TRUE THEN
    RETURN false;
  END IF;
  IF v_pin IS NULL THEN
    RETURN true;
  END IF;
  RETURN p_pin IS NOT NULL AND v_pin = p_pin;
END;
$$;

-- ─── Player mutations ──────────────────────────────────────────────────────

CREATE OR REPLACE FUNCTION public.add_player_with_pin(
  p_session_id uuid,
  p_pin text,
  p_name text
)
RETURNS TABLE (id uuid, name text, total_buy_ins integer, final_chips integer, created_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_name text;
BEGIN
  PERFORM private.assert_host(p_session_id, p_pin, true);

  v_name := private.normalize_name(p_name);
  IF v_name IS NULL OR pg_catalog.char_length(v_name) > 40 THEN
    RAISE EXCEPTION 'invalid name';
  END IF;

  -- Same rule as findNameProblem(): trimmed, collapsed, case-insensitive.
  IF EXISTS (
    SELECT 1 FROM public.players p
    WHERE p.session_id = p_session_id
      AND pg_catalog.lower(private.normalize_name(p.name)) = pg_catalog.lower(v_name)
  ) THEN
    RAISE EXCEPTION 'duplicate name';
  END IF;

  RETURN QUERY
  INSERT INTO public.players AS pl (session_id, name, total_buy_ins)
  VALUES (p_session_id, v_name, 1)
  RETURNING pl.id, pl.name, pl.total_buy_ins, pl.final_chips, pl.created_at;
END;
$$;

-- Atomic +/- on one player's buy-in count with a floor of 1.
CREATE OR REPLACE FUNCTION public.adjust_player_buy_in(
  player_id uuid,
  p_delta integer,
  p_pin text DEFAULT NULL
)
RETURNS TABLE (id uuid, name text, total_buy_ins integer, final_chips integer, created_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session_id uuid;
BEGIN
  SELECT p.session_id INTO v_session_id FROM public.players p WHERE p.id = player_id;
  IF v_session_id IS NULL THEN
    RAISE EXCEPTION 'player not found';
  END IF;

  PERFORM private.assert_host(v_session_id, p_pin);

  IF p_delta IS NULL OR p_delta < -100 OR p_delta > 100 THEN
    RAISE EXCEPTION 'invalid delta';
  END IF;

  RETURN QUERY
  UPDATE public.players AS pl
  SET total_buy_ins = GREATEST(1, pl.total_buy_ins + p_delta)
  WHERE pl.id = player_id
  RETURNING pl.id, pl.name, pl.total_buy_ins, pl.final_chips, pl.created_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.increment_player_buy_in(
  player_id uuid,
  p_pin text DEFAULT NULL
)
RETURNS TABLE (id uuid, name text, total_buy_ins integer, final_chips integer, created_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN QUERY
  SELECT a.id, a.name, a.total_buy_ins, a.final_chips, a.created_at
  FROM public.adjust_player_buy_in(player_id, 1, p_pin) AS a;
END;
$$;

CREATE OR REPLACE FUNCTION public.delete_player_with_pin(
  p_player_id uuid,
  p_session_id uuid,
  p_pin text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.assert_host(p_session_id, p_pin);

  -- Scoped to the supplied session: a player id from another session matches
  -- nothing, so it is a no-op rather than a cross-session delete.
  DELETE FROM public.players AS pl
  WHERE pl.id = p_player_id AND pl.session_id = p_session_id;
END;
$$;

-- LEGACY per-player save. Kept for old clients with its deployed signature.
-- It still writes total_buy_ins (see header): it can overwrite a newer
-- buy-in with a stale one. The atomic client never calls it.
CREATE OR REPLACE FUNCTION public.update_player_with_pin(
  p_player_id uuid,
  p_session_id uuid,
  p_pin text,
  p_total_buy_ins integer,
  p_final_chips numeric
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.assert_host(p_session_id, p_pin);

  IF p_total_buy_ins IS NULL OR p_total_buy_ins < 1 THEN
    RAISE EXCEPTION 'invalid buy-ins';
  END IF;
  IF p_final_chips IS NULL OR p_final_chips < 0 OR p_final_chips > 999999999
     OR p_final_chips <> pg_catalog.trunc(p_final_chips) THEN
    RAISE EXCEPTION 'invalid chips';
  END IF;

  PERFORM 1 FROM public.players p
  WHERE p.id = p_player_id AND p.session_id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'player not found';
  END IF;

  UPDATE public.players AS pl
  SET final_chips = p_final_chips, total_buy_ins = p_total_buy_ins
  WHERE pl.id = p_player_id AND pl.session_id = p_session_id;
END;
$$;

-- LEGACY end. Keeps its deployed behaviour, including rewriting ended_at.
CREATE OR REPLACE FUNCTION public.end_session_with_pin(
  p_session_id uuid,
  p_pin text
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  PERFORM private.assert_host(p_session_id, p_pin);

  UPDATE public.sessions AS s
  SET status = 'ended', ended_at = now()
  WHERE s.id = p_session_id;
END;
$$;

-- ─── EXECUTE grants ────────────────────────────────────────────────────────
-- New functions get EXECUTE for PUBLIC by default and CREATE OR REPLACE keeps
-- the old ACL, so reset each one. Callers: anon (the app's key) and
-- authenticated (same callers as before; the app has no sign-in today, so
-- this can be trimmed to anon only).
DO $$
DECLARE
  fn text;
BEGIN
  FOREACH fn IN ARRAY ARRAY[
    'public.session_has_pin(uuid)',
    'public.verify_session_pin(uuid, text)',
    'public.add_player_with_pin(uuid, text, text)',
    'public.adjust_player_buy_in(uuid, integer, text)',
    'public.increment_player_buy_in(uuid, text)',
    'public.delete_player_with_pin(uuid, uuid, text)',
    'public.update_player_with_pin(uuid, uuid, text, integer, numeric)',
    'public.end_session_with_pin(uuid, text)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', fn);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM anon, authenticated', fn);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO anon, authenticated', fn);
  END LOOP;
END $$;

COMMIT;
