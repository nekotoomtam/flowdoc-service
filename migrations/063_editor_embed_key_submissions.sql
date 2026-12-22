-- Historical account submissions keep their draft and revision. Each new
-- submission must reference exactly one source, including the actual Key.
ALTER TABLE editor_embed_key_drafts
  ADD UNIQUE (draft_id, key_id, parent_origin, external_job_id);

ALTER TABLE editor_embed_review_submissions
  DROP CONSTRAINT editor_embed_review_submissions_draft_id_fkey,
  ADD COLUMN submitted_key_id uuid,
  ADD COLUMN submitted_key_name text,
  ADD COLUMN submitted_origin text,
  ADD COLUMN submitted_job_id text,
  ADD COLUMN account_draft_id text GENERATED ALWAYS AS
    (CASE WHEN submitted_key_id IS NULL THEN draft_id END) STORED,
  ADD CHECK (
    (submitted_key_id IS NULL AND submitted_key_name IS NULL AND submitted_origin IS NULL AND submitted_job_id IS NULL)
    OR (submitted_key_id IS NOT NULL AND submitted_key_name IS NOT NULL AND char_length(submitted_key_name) BETWEEN 1 AND 60
        AND submitted_origin IS NOT NULL AND submitted_job_id IS NOT NULL)
  ),
  ADD FOREIGN KEY (account_draft_id) REFERENCES editor_embed_drafts(draft_id) ON DELETE CASCADE,
  ADD FOREIGN KEY (draft_id, submitted_key_id, submitted_origin, submitted_job_id)
    REFERENCES editor_embed_key_drafts(draft_id, key_id, parent_origin, external_job_id) ON DELETE CASCADE;

-- Listing and opening a review use identical workspace and original-document
-- boundaries. Removing a grant later does not rewrite the submission history.
CREATE VIEW editor_embed_review_sources AS
SELECT s.submission_id, e.workspace_id, e.template_id, e.source_version_id, e.actor_account_id
FROM editor_embed_review_submissions s
JOIN editor_embed_drafts e ON e.draft_id=s.account_draft_id
UNION ALL
SELECT s.submission_id, e.workspace_id, e.template_id, e.source_version_id, NULL::uuid
FROM editor_embed_review_submissions s
JOIN editor_embed_key_drafts e ON e.draft_id=s.draft_id AND e.key_id=s.submitted_key_id;
