-- Free beta: anonymous usage counts, and a daily limit per visitor.
--
-- Design notes
-- ------------
-- * No photo, name, email or IP address is stored in either table.
-- * upload_id is a random id the browser makes for each chosen photo. Together
--   with event_type it is unique, so a retry, a double click or "Download again"
--   can never be counted twice.
-- * 'team_emailed' is written by the server just before it emails the team. The
--   same uniqueness makes it an exactly-once claim: only the first insert wins.
-- * is_team marks uploads from browsers that opened the private team link, so
--   the counts can show outside visitors only.
-- * visitor_key is a one-way code made from the visitor's address and the date.
--   It changes every day and cannot be turned back into an address.
-- * RLS is on with no policies: only the service role can read or write.

CREATE TABLE IF NOT EXISTS beta_events (
  id            UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  upload_id     UUID NOT NULL,
  event_type    TEXT NOT NULL
                  CHECK (event_type IN ('uploaded', 'rejected', 'failed', 'downloaded', 'abandoned', 'team_emailed')),
  document_type TEXT NOT NULL,
  is_team       BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (upload_id, event_type)
);

ALTER TABLE beta_events ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_beta_events_created
  ON beta_events (created_at DESC);

CREATE TABLE IF NOT EXISTS beta_usage (
  id          UUID DEFAULT gen_random_uuid() PRIMARY KEY,
  visitor_key TEXT NOT NULL,
  kind        TEXT NOT NULL CHECK (kind IN ('photo', 'upload')),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE beta_usage ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS idx_beta_usage_visitor
  ON beta_usage (visitor_key, kind, created_at);

-- Supabase no longer opens new tables to its API by itself, not even for the
-- service role, so say it explicitly. Harmless where access is already open.
GRANT SELECT, INSERT, DELETE ON beta_events, beta_usage TO service_role;
