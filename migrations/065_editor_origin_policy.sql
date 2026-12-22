-- NULL inherits the integration's original list. An explicit empty list blocks all sites.
-- This epoch is independent of the direct/Tag mode and its rollback history.
ALTER TABLE workspace_api_keys
  ADD COLUMN wak_embed_mode text NOT NULL DEFAULT 'closed' CHECK (wak_embed_mode IN ('closed','open')),
  ADD COLUMN wak_embed_origins text[],
  ADD COLUMN wak_embed_revision integer NOT NULL DEFAULT 0 CHECK (wak_embed_revision >= 0);
