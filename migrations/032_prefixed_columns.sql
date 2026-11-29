ALTER TABLE schema_migrations RENAME COLUMN name TO sm_name;
ALTER TABLE schema_migrations RENAME COLUMN checksum TO sm_checksum;
ALTER TABLE schema_migrations RENAME COLUMN applied_at TO sm_applied_at;

ALTER TABLE document_baselines RENAME COLUMN owner_key TO db_owner_key;
ALTER TABLE document_baselines RENAME COLUMN principal_id TO db_principal_id;
ALTER TABLE document_baselines RENAME COLUMN template_id TO db_template_id;
ALTER TABLE document_baselines RENAME COLUMN version TO db_version;
