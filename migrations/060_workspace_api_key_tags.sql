-- Direct grants remain authoritative for existing keys, including an empty key
-- after a document is trashed. Membership never changes the permission mode.
ALTER TABLE workspace_api_keys
  ADD COLUMN wak_mode text NOT NULL DEFAULT 'direct' CHECK (wak_mode IN ('direct','tag')),
  ADD CONSTRAINT workspace_api_keys_workspace_key UNIQUE (wak_workspace_id, wak_id);
ALTER TABLE perm_tags
  ADD CONSTRAINT perm_tags_workspace_tag UNIQUE (pt_workspace_id, pt_public_id);

CREATE TABLE workspace_api_key_tags (
  wakt_workspace_id uuid NOT NULL,
  wakt_key_id uuid NOT NULL,
  wakt_tag_id uuid NOT NULL,
  wakt_assigned_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (wakt_key_id, wakt_tag_id),
  FOREIGN KEY (wakt_workspace_id, wakt_key_id)
    REFERENCES workspace_api_keys(wak_workspace_id, wak_id) ON DELETE CASCADE,
  FOREIGN KEY (wakt_workspace_id, wakt_tag_id)
    REFERENCES perm_tags(pt_workspace_id, pt_public_id) ON DELETE CASCADE
);
CREATE INDEX workspace_api_key_tags_tag_idx ON workspace_api_key_tags(wakt_tag_id);

-- Keep document/action pairs together. Only locally issued tags can be
-- assigned here. A delegated team cannot grant keys access to its customer.
CREATE VIEW workspace_api_effective_grants AS
SELECT k.wak_workspace_id AS workspace_id, k.wak_id AS key_id,
       g.wakg_template_id AS template_id, g.wakg_action AS action
FROM workspace_api_keys k
JOIN workspace_api_key_grants g ON g.wakg_key_id=k.wak_id
WHERE k.wak_mode='direct' AND k.wak_revoked_at IS NULL
UNION ALL
SELECT k.wak_workspace_id, k.wak_id, d.sad_template_id, b.sb_action
FROM workspace_api_keys k
JOIN workspace_api_key_tags m ON m.wakt_key_id=k.wak_id AND m.wakt_workspace_id=k.wak_workspace_id
JOIN perm_tags tag ON tag.pt_public_id=m.wakt_tag_id AND tag.pt_workspace_id=k.wak_workspace_id
JOIN scope_bindings b ON b.sb_company=tag.pt_provider AND b.sb_issuer=tag.pt_provider AND b.sb_tag=tag.pt_tag
JOIN scope_actions a ON a.sa_action=b.sb_action
JOIN perm_tag_actions p ON p.pta_provider=tag.pt_provider AND p.pta_tag=tag.pt_tag AND p.pta_action=a.sa_legacy_action
JOIN scope_allowed_docs d ON d.sad_company=b.sb_company AND d.sad_id=b.sb_scope_id
JOIN perm_owners o ON o.po_template_id=d.sad_template_id AND o.po_customer=d.sad_company
WHERE k.wak_mode='tag' AND k.wak_revoked_at IS NULL
  AND b.sb_action IN ('list','read','versions','schema')
  AND EXISTS (SELECT FROM template_versions v WHERE v.tv_template_id=d.sad_template_id)
  -- Restoring a trashed template must not silently re-grant a broad scope.
  AND (NOT o.po_api_regrant_required OR EXISTS (
    SELECT FROM scope_documents sd WHERE sd.sd_scope_id=b.sb_scope_id
      AND sd.sd_company=b.sb_company AND sd.sd_template_id=d.sad_template_id
  ));
