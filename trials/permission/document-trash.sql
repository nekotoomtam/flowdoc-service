ALTER TABLE perm_owners ADD COLUMN trashed_at timestamptz, ADD COLUMN trashed_by uuid REFERENCES perm_web_accounts(account_id),
 ADD CHECK ((trashed_at IS NULL)=(trashed_by IS NULL));
CREATE OR REPLACE VIEW scope_allowed_docs AS
 SELECT s.id,s.company,o.template_id FROM scope_sets s JOIN perm_owners o ON o.customer=s.company
 WHERE o.trashed_at IS NULL AND (s.all_docs OR EXISTS(SELECT FROM scope_documents d WHERE d.scope_id=s.id AND d.template_id=o.template_id));
