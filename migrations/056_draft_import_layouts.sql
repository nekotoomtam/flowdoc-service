-- Server-owned drawing evidence for a PDF import draft and its original structure.
CREATE TABLE draft_import_layouts (
  template_id text PRIMARY KEY REFERENCES templates(tpl_id) ON DELETE CASCADE,
  definition_fingerprint text NOT NULL,
  layout_json jsonb NOT NULL CHECK (jsonb_typeof(layout_json) = 'object')
);
