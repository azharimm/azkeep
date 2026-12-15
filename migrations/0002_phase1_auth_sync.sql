-- AzKeep Phase 1 — OIDC sessions, CSRF binding, sync tombstone retention, and auth rate limiting.

-- CSRF token bound to each session (double-submit plus session-bound header check).
ALTER TABLE sessions ADD COLUMN csrf_token TEXT NOT NULL DEFAULT '';

-- Clients whose cursor is below this floor have missed purged tombstones and must full-resync.
ALTER TABLE user_sync_counters ADD COLUMN min_retained_seq INTEGER NOT NULL DEFAULT 0
  CHECK (min_retained_seq >= 0);

-- Preserve only the note type in a tombstone (never note content) for delete-vs-edit recovery copies.
ALTER TABLE sync_tombstones ADD COLUMN note_type TEXT
  CHECK (note_type IS NULL OR note_type IN ('text', 'checklist'));

-- Fixed-window auth throttling keyed by an irreversible hash of IP + route.
CREATE TABLE auth_rate_limits (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL CHECK (count >= 0),
  reset_at TEXT NOT NULL
);

CREATE INDEX idx_auth_rate_limits_reset_at ON auth_rate_limits(reset_at);
