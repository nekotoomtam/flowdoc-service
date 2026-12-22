-- Direct grants stay dormant in Tag mode. The trash trigger from 054
-- continues to remove them so rollback cannot restore a deleted grant.
-- Distinguish never-migrated keys and invalidate old iframe launches/sessions
-- even when a later rollback returns the key to its original mode.
ALTER TABLE workspace_api_keys ADD COLUMN wak_mode_epoch integer NOT NULL DEFAULT 0
  CHECK (wak_mode_epoch >= 0);
