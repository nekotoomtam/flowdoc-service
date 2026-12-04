DO $upgrade$
BEGIN
 IF to_regclass(format('%I.scope_actions',current_schema())) IS NULL THEN
  RETURN;
 END IF;

 ALTER TABLE scope_actions RENAME COLUMN action TO sa_action;
 ALTER TABLE scope_actions RENAME COLUMN legacy_action TO sa_legacy_action;

 ALTER TABLE scope_sets RENAME COLUMN id TO ss_id;
 ALTER TABLE scope_sets RENAME COLUMN company TO ss_company;
 ALTER TABLE scope_sets RENAME COLUMN all_docs TO ss_all_docs;

 ALTER TABLE scope_documents RENAME COLUMN scope_id TO sd_scope_id;
 ALTER TABLE scope_documents RENAME COLUMN company TO sd_company;
 ALTER TABLE scope_documents RENAME COLUMN template_id TO sd_template_id;

 ALTER TABLE scope_bindings RENAME COLUMN company TO sb_company;
 ALTER TABLE scope_bindings RENAME COLUMN issuer TO sb_issuer;
 ALTER TABLE scope_bindings RENAME COLUMN tag TO sb_tag;
 ALTER TABLE scope_bindings RENAME COLUMN action TO sb_action;
 ALTER TABLE scope_bindings RENAME COLUMN scope_id TO sb_scope_id;

 ALTER TABLE scope_ceilings RENAME COLUMN company TO sc_company;
 ALTER TABLE scope_ceilings RENAME COLUMN issuer TO sc_issuer;
 ALTER TABLE scope_ceilings RENAME COLUMN action TO sc_action;
 ALTER TABLE scope_ceilings RENAME COLUMN scope_id TO sc_scope_id;

 ALTER VIEW scope_allowed_docs RENAME COLUMN id TO sad_id;
 ALTER VIEW scope_allowed_docs RENAME COLUMN company TO sad_company;
 ALTER VIEW scope_allowed_docs RENAME COLUMN template_id TO sad_template_id;

 ALTER VIEW scope_paths RENAME COLUMN key_digest TO sp_key_digest;
 ALTER VIEW scope_paths RENAME COLUMN company TO sp_company;
 ALTER VIEW scope_paths RENAME COLUMN kind TO sp_kind;
 ALTER VIEW scope_paths RENAME COLUMN issuer TO sp_issuer;
 ALTER VIEW scope_paths RENAME COLUMN tag TO sp_tag;
 ALTER VIEW scope_paths RENAME COLUMN action TO sp_action;
 ALTER VIEW scope_paths RENAME COLUMN template_id TO sp_template_id;
END $upgrade$;
