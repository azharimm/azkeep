-- AzKeep Phase 3 — deletion ledger identity tombstone for purged accounts.
-- A keyed hash (issuer + subject) keeps blocking re-login after the users row is purged
-- without retaining the account email, name, avatar, or full OIDC identifiers.

ALTER TABLE deletion_ledger ADD COLUMN identity_hash TEXT;

CREATE INDEX idx_deletion_ledger_identity_hash ON deletion_ledger(identity_hash);
CREATE INDEX idx_deletion_ledger_purge_after ON deletion_ledger(purge_after);
