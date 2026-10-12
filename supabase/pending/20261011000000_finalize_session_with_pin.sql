-- PENDING — not applied. Review, then run manually in the Supabase SQL editor
-- (and move this file into supabase/migrations/ once applied).
--
-- Additive. See supabase/pending/README.md for the release order.
--
-- finalize_session_with_pin: saves every player's final chips and ends the
-- session in ONE transaction, so a dropped connection can never leave some
-- counts saved and the table half-closed. REQUIRED before deploying a client
-- that finalises through it (the atomic-only client has no other save path).
--
-- Revised 12 Oct 2026: now SECURITY DEFINER with a fixed search_path, so it
-- keeps working after the restrictive table-access phase
-- (20261012000002_restrict_table_access.sql) removes anon's direct table
-- privileges. The exact-roster / buy-in / bank checks, the single
-- transaction, retry behaviour and the return shape are unchanged.
--
-- Refuses (raises) when:
--   * the session does not exist             -> 'session not found'
--   * the PIN is wrong (PIN-protected only)  -> 'invalid pin'
--   * p_counts is not a JSON array           -> 'invalid counts'
--   * players were added/removed elsewhere   -> 'players changed'
--   * a buy-in count changed elsewhere       -> 'buy-ins changed'
--   * a count is missing or negative         -> 'invalid chips'
--   * chips don't add up to the table bank   -> 'counts do not match bank'
-- An already-ended session keeps its original ended_at, so correcting counts
-- on an ended session and retrying an identical save are both allowed.
--
-- Sessions that have no host_pin (created before PINs existed) are still
-- finalisable without one. That is the intentional legacy path, not a missing
-- check. A missing session is never treated as PIN-less.
--
-- p_counts: [{"id": "<player uuid>", "total_buy_ins": 2, "final_chips": 1200}, ...]
--
-- Returns only {status, ended_at}. Never any PIN.
--
-- Concurrency: the session row and this session's player rows are locked
-- FOR UPDATE for the transaction. Buy-in changes (adjust_player_buy_in etc.)
-- and add_player_with_pin (which locks the session row, see
-- 20261012000000_harden_host_rpcs.sql) queue behind it. This is Postgres
-- READ COMMITTED behaviour reasoned from the code and checked on one local
-- connection only; it is not verified on the hosted database.

BEGIN;

CREATE OR REPLACE FUNCTION public.finalize_session_with_pin(
  p_session_id uuid,
  p_pin text,
  p_counts jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_session public.sessions%ROWTYPE;
  v_player_count integer;
  v_supplied_count integer;
  v_distinct_supplied integer;
  v_unknown integer;
  v_buyin_mismatch integer;
  v_bad_chips integer;
  v_total_chips bigint;
  v_total_buy_ins bigint;
BEGIN
  SELECT * INTO v_session FROM public.sessions s WHERE s.id = p_session_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'session not found';
  END IF;

  IF v_session.host_pin IS NOT NULL AND (p_pin IS NULL OR v_session.host_pin <> p_pin) THEN
    RAISE EXCEPTION 'invalid pin';
  END IF;

  IF p_counts IS NULL OR jsonb_typeof(p_counts) <> 'array' THEN
    RAISE EXCEPTION 'invalid counts';
  END IF;

  -- Lock this session's players so buy-ins can't change mid-check.
  PERFORM 1 FROM public.players p WHERE p.session_id = p_session_id FOR UPDATE;

  SELECT count(*) INTO v_player_count FROM public.players p WHERE p.session_id = p_session_id;

  SELECT count(*), count(DISTINCT c.id)
  INTO v_supplied_count, v_distinct_supplied
  FROM jsonb_to_recordset(p_counts) AS c(id uuid, total_buy_ins integer, final_chips integer);

  SELECT count(*) INTO v_unknown
  FROM public.players p
  WHERE p.session_id = p_session_id
    AND NOT EXISTS (
      SELECT 1 FROM jsonb_to_recordset(p_counts) AS c(id uuid, total_buy_ins integer, final_chips integer)
      WHERE c.id = p.id
    );

  IF v_supplied_count <> v_player_count OR v_distinct_supplied <> v_player_count OR v_unknown > 0 THEN
    RAISE EXCEPTION 'players changed';
  END IF;

  SELECT count(*) INTO v_buyin_mismatch
  FROM public.players p
  JOIN jsonb_to_recordset(p_counts) AS c(id uuid, total_buy_ins integer, final_chips integer) ON c.id = p.id
  WHERE p.session_id = p_session_id AND c.total_buy_ins IS DISTINCT FROM p.total_buy_ins;

  IF v_buyin_mismatch > 0 THEN
    RAISE EXCEPTION 'buy-ins changed';
  END IF;

  SELECT count(*) INTO v_bad_chips
  FROM jsonb_to_recordset(p_counts) AS c(id uuid, total_buy_ins integer, final_chips integer)
  WHERE c.final_chips IS NULL OR c.final_chips < 0;

  IF v_bad_chips > 0 THEN
    RAISE EXCEPTION 'invalid chips';
  END IF;

  SELECT COALESCE(sum(c.final_chips), 0), COALESCE(sum(p.total_buy_ins), 0)
  INTO v_total_chips, v_total_buy_ins
  FROM public.players p
  JOIN jsonb_to_recordset(p_counts) AS c(id uuid, total_buy_ins integer, final_chips integer) ON c.id = p.id
  WHERE p.session_id = p_session_id;

  IF v_total_chips <> v_total_buy_ins * v_session.buy_in_amount THEN
    RAISE EXCEPTION 'counts do not match bank';
  END IF;

  UPDATE public.players p
  SET final_chips = c.final_chips
  FROM jsonb_to_recordset(p_counts) AS c(id uuid, total_buy_ins integer, final_chips integer)
  WHERE c.id = p.id AND p.session_id = p_session_id;

  IF v_session.status IS DISTINCT FROM 'ended' THEN
    UPDATE public.sessions s SET status = 'ended', ended_at = now() WHERE s.id = p_session_id;
  END IF;

  RETURN (
    SELECT jsonb_build_object('status', s.status, 'ended_at', s.ended_at)
    FROM public.sessions s WHERE s.id = p_session_id
  );
END;
$$;

-- CREATE OR REPLACE keeps an existing function's ACL and the default grants
-- include PUBLIC, so set EXECUTE explicitly: the app's callers only.
REVOKE ALL ON FUNCTION public.finalize_session_with_pin(uuid, text, jsonb) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.finalize_session_with_pin(uuid, text, jsonb) FROM anon, authenticated;
GRANT EXECUTE ON FUNCTION public.finalize_session_with_pin(uuid, text, jsonb) TO anon, authenticated;

COMMIT;
