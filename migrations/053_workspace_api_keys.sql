CREATE TABLE workspace_api_keys (
 wak_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 wak_workspace_id uuid NOT NULL REFERENCES workspaces(ws_id) ON DELETE CASCADE,
 wak_name text NOT NULL CHECK (char_length(wak_name) BETWEEN 1 AND 60),
 wak_digest text NOT NULL UNIQUE CHECK (wak_digest ~ '^[0-9a-f]{64}$'),
 wak_key_prefix text NOT NULL,
 wak_tag_uuid uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
 wak_created_at timestamptz NOT NULL DEFAULT now(),
 wak_revoked_at timestamptz
);

CREATE INDEX workspace_api_keys_workspace_idx
 ON workspace_api_keys(wak_workspace_id, wak_created_at DESC, wak_id);

CREATE TABLE workspace_api_key_grants (
 wakg_key_id uuid NOT NULL REFERENCES workspace_api_keys(wak_id) ON DELETE CASCADE,
 wakg_template_id text NOT NULL REFERENCES templates(tpl_id) ON DELETE CASCADE,
 wakg_action text NOT NULL CHECK (wakg_action IN ('list','read','versions','schema','render')),
 PRIMARY KEY (wakg_key_id, wakg_template_id, wakg_action)
);
