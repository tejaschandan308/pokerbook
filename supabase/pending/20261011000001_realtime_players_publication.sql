-- PENDING — not applied. Optional. Run manually in the Supabase SQL editor.
--
-- Adds `players` to the supabase_realtime publication so INSERT/UPDATE/DELETE
-- on players are pushed to open tabs. Pokerbook already works without it
-- (its own broadcast pings + focus/poll refresh cover edits made in the app),
-- but this also covers edits made outside the app.
--
-- After 20261012000002_restrict_table_access.sql, anon holds column-level SELECT
-- on players. Whether Realtime delivers postgres_changes with column-level
-- grants is UNVERIFIED (not testable locally). The app does not depend on it.
--
-- Do NOT add `sessions`: its rows contain host_pin, and Realtime would send
-- full rows to subscribers.
--
-- Idempotent: does nothing if players is already published.

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'players'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.players;
  END IF;
END $$;
