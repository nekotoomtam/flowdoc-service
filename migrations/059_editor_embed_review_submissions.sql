CREATE TABLE editor_embed_review_submissions (
  submission_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  draft_id text NOT NULL REFERENCES editor_embed_drafts(draft_id) ON DELETE CASCADE,
  draft_revision integer NOT NULL CHECK (draft_revision > 0),
  definition jsonb NOT NULL CHECK (jsonb_typeof(definition) = 'object'),
  fingerprint text NOT NULL,
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewed_at timestamptz,
  reviewed_by uuid REFERENCES perm_web_accounts(pwa_account_id),
  UNIQUE (draft_id, draft_revision),
  CHECK ((reviewed_at IS NULL) = (reviewed_by IS NULL))
);
