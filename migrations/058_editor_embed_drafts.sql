CREATE TABLE editor_embed_drafts (
  workspace_id uuid NOT NULL REFERENCES workspaces(ws_id),
  actor_account_id uuid NOT NULL REFERENCES perm_web_accounts(pwa_account_id),
  template_id text NOT NULL,
  source_version_id uuid NOT NULL REFERENCES template_versions(tv_id),
  draft_id text NOT NULL UNIQUE,
  PRIMARY KEY (workspace_id, actor_account_id, template_id, source_version_id),
  FOREIGN KEY (template_id, workspace_id) REFERENCES templates(tpl_id, tpl_workspace_id),
  FOREIGN KEY (draft_id, workspace_id) REFERENCES templates(tpl_id, tpl_workspace_id) ON DELETE CASCADE,
  CHECK (draft_id <> template_id)
);
