-- The owner preview and OpenAPI must resolve the same document/action pairs.
CREATE VIEW workspace_api_tag_grants AS
SELECT tag.pt_workspace_id AS workspace_id, tag.pt_public_id AS tag_id,
       d.sad_template_id AS template_id, b.sb_action AS action
FROM perm_tags tag
JOIN scope_bindings b ON b.sb_company=tag.pt_provider AND b.sb_issuer=tag.pt_provider AND b.sb_tag=tag.pt_tag
JOIN scope_actions a ON a.sa_action=b.sb_action
JOIN perm_tag_actions p ON p.pta_provider=tag.pt_provider AND p.pta_tag=tag.pt_tag AND p.pta_action=a.sa_legacy_action
JOIN scope_allowed_docs d ON d.sad_company=b.sb_company AND d.sad_id=b.sb_scope_id
JOIN perm_owners o ON o.po_template_id=d.sad_template_id AND o.po_customer=d.sad_company
JOIN templates t ON t.tpl_id=d.sad_template_id AND t.tpl_workspace_id=tag.pt_workspace_id
WHERE b.sb_action IN ('list','read','versions','schema')
  AND EXISTS (SELECT FROM template_versions v WHERE v.tv_template_id=d.sad_template_id)
  -- Restoring a trashed template must not silently re-grant a broad scope.
  AND (NOT o.po_api_regrant_required OR EXISTS (
    SELECT FROM scope_documents sd WHERE sd.sd_scope_id=b.sb_scope_id
      AND sd.sd_company=b.sb_company AND sd.sd_template_id=d.sad_template_id
  ));

CREATE OR REPLACE VIEW workspace_api_effective_grants AS
SELECT k.wak_workspace_id AS workspace_id, k.wak_id AS key_id,
       g.wakg_template_id AS template_id, g.wakg_action AS action
FROM workspace_api_keys k
JOIN workspace_api_key_grants g ON g.wakg_key_id=k.wak_id
WHERE k.wak_mode='direct' AND k.wak_revoked_at IS NULL
UNION ALL
SELECT k.wak_workspace_id, k.wak_id, g.template_id, g.action
FROM workspace_api_keys k
JOIN workspace_api_key_tags m ON m.wakt_key_id=k.wak_id AND m.wakt_workspace_id=k.wak_workspace_id
JOIN workspace_api_tag_grants g ON g.workspace_id=m.wakt_workspace_id AND g.tag_id=m.wakt_tag_id
WHERE k.wak_mode='tag' AND k.wak_revoked_at IS NULL;
