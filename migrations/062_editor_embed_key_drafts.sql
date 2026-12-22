-- An integration resumes one job on one origin using the same key and
-- published version. Keep account drafts and their review history separate.
CREATE TABLE editor_embed_key_drafts (
  workspace_id uuid NOT NULL,
  key_id uuid NOT NULL,
  parent_origin text NOT NULL CHECK (length(parent_origin) BETWEEN 1 AND 256),
  external_job_id text NOT NULL CHECK (length(external_job_id) BETWEEN 1 AND 128),
  template_id text NOT NULL,
  source_version_id uuid NOT NULL REFERENCES template_versions(tv_id),
  draft_id text NOT NULL UNIQUE,
  PRIMARY KEY (workspace_id, key_id, parent_origin, external_job_id, template_id, source_version_id),
  FOREIGN KEY (workspace_id,key_id) REFERENCES workspace_api_keys(wak_workspace_id,wak_id),
  FOREIGN KEY (template_id, workspace_id) REFERENCES templates(tpl_id, tpl_workspace_id),
  FOREIGN KEY (draft_id, workspace_id) REFERENCES templates(tpl_id, tpl_workspace_id) ON DELETE CASCADE,
  CHECK (draft_id <> template_id)
);

-- Resolve edit with the same local issuer, publication and restore checks
-- as the catalog. Only the embedding path can consume the edit capability.
CREATE VIEW workspace_tag_document_grants AS
SELECT tag.pt_workspace_id AS workspace_id, tag.pt_public_id AS tag_id,
       d.sad_template_id AS template_id, b.sb_action AS action
FROM perm_tags tag
JOIN scope_bindings b ON b.sb_company=tag.pt_provider AND b.sb_issuer=tag.pt_provider AND b.sb_tag=tag.pt_tag
JOIN scope_actions a ON a.sa_action=b.sb_action
JOIN perm_tag_actions p ON p.pta_provider=tag.pt_provider AND p.pta_tag=tag.pt_tag AND p.pta_action=a.sa_legacy_action
JOIN scope_allowed_docs d ON d.sad_company=b.sb_company AND d.sad_id=b.sb_scope_id
JOIN perm_owners o ON o.po_template_id=d.sad_template_id AND o.po_customer=d.sad_company
JOIN templates t ON t.tpl_id=d.sad_template_id AND t.tpl_workspace_id=tag.pt_workspace_id
WHERE b.sb_action IN ('list','read','versions','schema','edit')
  AND EXISTS (SELECT FROM template_versions v WHERE v.tv_template_id=d.sad_template_id)
  -- Restoring a trashed template must not silently re-grant a broad scope.
  AND (NOT o.po_api_regrant_required OR EXISTS (
    SELECT FROM scope_documents sd WHERE sd.sd_scope_id=b.sb_scope_id
      AND sd.sd_company=b.sb_company AND sd.sd_template_id=d.sad_template_id
  ));

CREATE OR REPLACE VIEW workspace_api_tag_grants AS
SELECT workspace_id, tag_id, template_id, action
FROM workspace_tag_document_grants WHERE action <> 'edit';
