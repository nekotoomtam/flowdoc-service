ALTER TABLE templates RENAME COLUMN id TO tpl_id;
ALTER TABLE templates RENAME COLUMN doc_key TO tpl_doc_key;
ALTER TABLE templates RENAME COLUMN name TO tpl_name;
ALTER TABLE templates RENAME COLUMN created_at TO tpl_created_at;
ALTER TABLE templates RENAME COLUMN updated_at TO tpl_updated_at;
ALTER TABLE templates RENAME COLUMN workspace_id TO tpl_workspace_id;

ALTER TABLE template_versions RENAME COLUMN id TO tv_id;
ALTER TABLE template_versions RENAME COLUMN template_id TO tv_template_id;
ALTER TABLE template_versions RENAME COLUMN version TO tv_version;
ALTER TABLE template_versions RENAME COLUMN definition_json TO tv_definition_json;
ALTER TABLE template_versions RENAME COLUMN fingerprint TO tv_fingerprint;
ALTER TABLE template_versions RENAME COLUMN created_at TO tv_created_at;

ALTER TABLE template_current RENAME COLUMN template_id TO tc_template_id;
ALTER TABLE template_current RENAME COLUMN revision TO tc_revision;
ALTER TABLE template_current RENAME COLUMN payload TO tc_payload;
ALTER TABLE template_current RENAME COLUMN created_at TO tc_created_at;
ALTER TABLE template_current RENAME COLUMN updated_at TO tc_updated_at;

ALTER TABLE template_snapshots RENAME COLUMN version_id TO ts_version_id;
ALTER TABLE template_snapshots RENAME COLUMN payload TO ts_payload;
ALTER TABLE template_snapshots RENAME COLUMN created_at TO ts_created_at;

ALTER TABLE publication_receipts RENAME COLUMN template_id TO pr_template_id;
ALTER TABLE publication_receipts RENAME COLUMN request_id TO pr_request_id;
ALTER TABLE publication_receipts RENAME COLUMN version_id TO pr_version_id;
ALTER TABLE publication_receipts RENAME COLUMN created_at TO pr_created_at;

CREATE OR REPLACE FUNCTION protect_template_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.tpl_id IS DISTINCT FROM OLD.tpl_id OR NEW.tpl_doc_key IS DISTINCT FROM OLD.tpl_doc_key THEN
  RAISE EXCEPTION 'Template identity is immutable' USING ERRCODE='55000';
 END IF;
 RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION check_version_identity() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_key text;
BEGIN
 SELECT tpl_doc_key INTO expected_key FROM templates WHERE tpl_id=NEW.tv_template_id;
 IF expected_key IS NULL THEN RETURN NEW; END IF; -- FK owns the missing-parent error.
 IF NEW.tv_definition_json->>'templateId' IS DISTINCT FROM NEW.tv_template_id
 OR NEW.tv_definition_json->>'docKey' IS DISTINCT FROM expected_key
 OR NEW.tv_definition_json->'version' IS DISTINCT FROM to_jsonb(NEW.tv_version) THEN
  RAISE EXCEPTION 'Definition identity does not match version' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION check_section_current_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id text; modern boolean;
BEGIN
 IF TG_TABLE_NAME='variables' THEN
   SELECT vs_template_id INTO owner_id FROM variable_schemas WHERE vs_id=NEW.var_schema_id;
 ELSIF TG_TABLE_NAME='template_current' THEN owner_id:=NEW.tc_template_id;
 ELSIF TG_TABLE_NAME='formats' THEN owner_id:=NEW.fm_template_id;
 ELSE owner_id:=NEW.vs_template_id; END IF;
 SELECT COALESCE((tc_payload->>'nodeModelVersion')::integer,0) IN (15,16,17,18,19,20) INTO modern
 FROM template_current WHERE tc_template_id=owner_id;
 IF EXISTS(SELECT 1 FROM variable_schemas s LEFT JOIN formats f ON f.fm_id=s.vs_format_id WHERE s.vs_template_id=owner_id AND
 ((s.vs_format_id IS NOT NULL AND s.vs_section_id IS DISTINCT FROM f.fm_section_id) OR
 (modern AND s.vs_scope IN ('section','header','footer') AND s.vs_section_id IS NULL) OR
 (NOT modern AND (s.vs_section_id IS NOT NULL OR s.vs_scope='section')))) OR
 EXISTS(SELECT 1 FROM formats f LEFT JOIN variables v ON v.var_id=f.fm_owner_area_variable_id LEFT JOIN variable_schemas s ON s.vs_id=v.var_schema_id WHERE f.fm_template_id=owner_id AND
 ((f.fm_owner_area_variable_id IS NOT NULL AND f.fm_section_id IS DISTINCT FROM s.vs_section_id) OR (modern AND f.fm_owner_area_variable_id IS NULL AND f.fm_section_id IS NULL) OR (NOT modern AND f.fm_section_id IS NOT NULL)))
 THEN RAISE EXCEPTION 'Invalid section ownership' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION check_section_version_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id uuid; modern boolean;
BEGIN
 IF TG_TABLE_NAME='variable_versions' THEN
   SELECT vsv_template_version_id INTO owner_id FROM variable_schema_versions WHERE vsv_id=NEW.vv_schema_version_id;
 ELSIF TG_TABLE_NAME='template_snapshots' THEN owner_id:=NEW.ts_version_id;
 ELSIF TG_TABLE_NAME='format_versions' THEN owner_id:=NEW.fmv_template_version_id;
 ELSE owner_id:=NEW.vsv_template_version_id; END IF;
 SELECT COALESCE((ts_payload->>'nodeModelVersion')::integer,0) IN (15,16,17,18,19,20) INTO modern
 FROM template_snapshots WHERE ts_version_id=owner_id;
 IF EXISTS(SELECT 1 FROM variable_schema_versions s LEFT JOIN format_versions f ON f.fmv_id=s.vsv_format_version_id WHERE s.vsv_template_version_id=owner_id AND
 ((s.vsv_format_version_id IS NOT NULL AND s.vsv_section_version_id IS DISTINCT FROM f.fmv_section_version_id) OR
 (modern AND s.vsv_scope IN ('section','header','footer') AND s.vsv_section_version_id IS NULL) OR
 (NOT modern AND (s.vsv_section_version_id IS NOT NULL OR s.vsv_scope='section')))) OR
 EXISTS(SELECT 1 FROM format_versions f LEFT JOIN variable_versions v ON v.vv_id=f.fmv_owner_area_variable_version_id LEFT JOIN variable_schema_versions s ON s.vsv_id=v.vv_schema_version_id WHERE f.fmv_template_version_id=owner_id AND
 ((f.fmv_owner_area_variable_version_id IS NOT NULL AND f.fmv_section_version_id IS DISTINCT FROM s.vsv_section_version_id) OR (modern AND f.fmv_owner_area_variable_version_id IS NULL AND f.fmv_section_version_id IS NULL) OR (NOT modern AND f.fmv_section_version_id IS NOT NULL)))
 THEN RAISE EXCEPTION 'Invalid section ownership' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION protect_preview_input() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_key text; expected_pin jsonb;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.preview_template_id IS DISTINCT FROM OLD.preview_template_id
 OR NEW.preview_revision IS DISTINCT FROM OLD.preview_revision OR NEW.preview_definition IS DISTINCT FROM OLD.preview_definition
 OR NEW.preview_fingerprint IS DISTINCT FROM OLD.preview_fingerprint) THEN
 RAISE EXCEPTION 'Preview input is immutable' USING ERRCODE='55000'; END IF;
 IF NEW.preview_template_id IS NOT NULL THEN
 SELECT tpl_doc_key INTO expected_key FROM templates WHERE tpl_id=NEW.preview_template_id;
 expected_pin:=jsonb_build_object('templateId',NEW.preview_template_id,'docKey',expected_key,'version',1,'fingerprint',NEW.preview_fingerprint);
 IF NEW.preview_definition->>'nodeModelVersion'='19' THEN
  expected_pin:=expected_pin||jsonb_build_object('nodeModelVersion',19);
  IF NEW.prepared_input->'schemaVersion' IS DISTINCT FROM '2'::jsonb THEN RAISE EXCEPTION 'Invalid model19 prepared schema' USING ERRCODE='23514'; END IF;
 ELSIF NEW.preview_definition->>'nodeModelVersion'='20' THEN
  expected_pin:=expected_pin||jsonb_build_object('nodeModelVersion',20);
  IF NEW.prepared_input->'schemaVersion' IS DISTINCT FROM '3'::jsonb THEN RAISE EXCEPTION 'Invalid model20 prepared schema' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.preview_definition->>'templateId' IS DISTINCT FROM NEW.preview_template_id
 OR NEW.preview_definition->>'docKey' IS DISTINCT FROM expected_key
 OR NEW.preview_definition->'version' IS DISTINCT FROM '1'::jsonb
 OR NEW.prepared_input->'template' IS DISTINCT FROM expected_pin
 OR NEW.prepared_input->'warnings' IS DISTINCT FROM NEW.warnings_json
 OR NEW.prepared_input->'skippedContentIndices' IS DISTINCT FROM NEW.skipped_indices THEN
 RAISE EXCEPTION 'Invalid preview pin' USING ERRCODE='23514'; END IF;
 END IF; RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION protect_job_input() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_pin jsonb; expected_model integer; pinned tasks%ROWTYPE; expected_request jsonb; expected_job jsonb;
BEGIN
 IF TG_OP='UPDATE' AND NEW.output_format IS DISTINCT FROM OLD.output_format THEN RAISE EXCEPTION 'Job format is immutable' USING ERRCODE='55000'; END IF;
 IF NEW.task_id IS NULL AND NEW.output_format<>'pdf' THEN RAISE EXCEPTION 'Legacy job requires PDF' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND NEW.task_id IS DISTINCT FROM OLD.task_id THEN RAISE EXCEPTION 'Task job ownership is immutable' USING ERRCODE='55000'; END IF;
 IF NEW.task_id IS NOT NULL THEN
  IF TG_OP='UPDATE' AND (NEW.template_version_id,NEW.original_input,NEW.prepared_input,NEW.warnings_json,NEW.skipped_indices) IS DISTINCT FROM (OLD.template_version_id,OLD.original_input,OLD.prepared_input,OLD.warnings_json,OLD.skipped_indices) THEN RAISE EXCEPTION 'Task job input is immutable' USING ERRCODE='55000'; END IF;
  SELECT * INTO pinned FROM tasks WHERE task_id=NEW.task_id;
  expected_request := jsonb_build_object('contract','flowdoc-task-request/1','taskId',pinned.task_id,'inputDigest',pinned.task_input_digest);
  expected_job := jsonb_build_object('contract','flowdoc-task-job/1','taskId',pinned.task_id,'normalizedFileId',pinned.task_normalized_file_id,'normalizedDigest',pinned.task_normalized_digest,'core',jsonb_build_object('version',pinned.task_normalization_summary->>'coreVersion','sha256',pinned.task_normalization_summary->>'coreSha256'));
  IF pinned.task_normalization_version=2 THEN
   expected_request := expected_request || jsonb_build_object('contract','flowdoc-task-request/2','outputFormat',pinned.task_output_format);
   expected_job := expected_job || jsonb_build_object('contract','flowdoc-task-job/2','outputFormat',pinned.task_output_format);
  END IF;
  IF NEW.output_format IS DISTINCT FROM pinned.task_output_format OR pinned.task_normalized_at IS NULL OR NEW.template_version_id IS DISTINCT FROM pinned.task_template_version_id OR NEW.preview_template_id IS NOT NULL OR
   NEW.prepared_input IS DISTINCT FROM expected_job OR
   NEW.original_input IS DISTINCT FROM expected_request OR NEW.warnings_json<>'[]'::jsonb OR NEW.skipped_indices<>'[]'::jsonb
  THEN RAISE EXCEPTION 'Invalid task job pin' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (NEW.template_version_id IS DISTINCT FROM OLD.template_version_id
 OR NEW.original_input IS DISTINCT FROM OLD.original_input
 OR NEW.prepared_input IS DISTINCT FROM OLD.prepared_input
 OR NEW.warnings_json IS DISTINCT FROM OLD.warnings_json
 OR NEW.skipped_indices IS DISTINCT FROM OLD.skipped_indices) THEN
  RAISE EXCEPTION 'Accepted job input is immutable' USING ERRCODE='55000';
 END IF;
 SELECT jsonb_build_object('templateId',v.tv_template_id,'docKey',t.tpl_doc_key,
  'version',v.tv_version,'fingerprint',v.tv_fingerprint), (v.tv_definition_json->>'nodeModelVersion')::integer INTO expected_pin,expected_model
 FROM template_versions v JOIN templates t ON t.tpl_id=v.tv_template_id WHERE v.tv_id=NEW.template_version_id;
 IF expected_pin IS NULL THEN RETURN NEW; END IF;
 IF expected_model=19 THEN
  expected_pin:=expected_pin||jsonb_build_object('nodeModelVersion',19);
  IF NEW.prepared_input->'schemaVersion' IS DISTINCT FROM '2'::jsonb THEN RAISE EXCEPTION 'Invalid model19 prepared schema' USING ERRCODE='23514'; END IF;
 ELSIF expected_model=20 THEN
  expected_pin:=expected_pin||jsonb_build_object('nodeModelVersion',20);
  IF NEW.prepared_input->'schemaVersion' IS DISTINCT FROM '3'::jsonb THEN RAISE EXCEPTION 'Invalid model20 prepared schema' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.prepared_input->'template' IS DISTINCT FROM expected_pin
 OR NEW.prepared_input->'warnings' IS DISTINCT FROM NEW.warnings_json
 OR NEW.prepared_input->'skippedContentIndices' IS DISTINCT FROM NEW.skipped_indices THEN
  RAISE EXCEPTION 'Prepared job does not match selected version or metadata' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;

DO $upgrade$
BEGIN
 IF NOT EXISTS (SELECT FROM pg_attribute WHERE attrelid='templates'::regclass
   AND attname='legacy_workspace_key' AND NOT attisdropped) THEN
  RETURN;
 END IF;

 ALTER TABLE templates RENAME COLUMN legacy_workspace_key TO tpl_legacy_workspace_key;
 ALTER TABLE template_versions RENAME COLUMN legacy_workspace_key TO tv_legacy_workspace_key;
 ALTER TABLE template_versions RENAME COLUMN workspace_id TO tv_workspace_id;

 EXECUTE $definition$
  CREATE FUNCTION bind_template_identity_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
  DECLARE key_field text:=TG_ARGV[0]; uuid_field text:=TG_ARGV[1]; workspace_key text; canonical uuid; claimed uuid;
  BEGIN
   workspace_key:=to_jsonb(NEW)->>key_field;
   claimed:=(to_jsonb(NEW)->>uuid_field)::uuid;
   IF workspace_key IS NULL AND claimed IS NOT NULL THEN
    SELECT ws_legacy_workspace_key INTO STRICT workspace_key FROM workspaces WHERE ws_id=claimed;
   END IF;
   IF workspace_key IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
   SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=workspace_key;
   IF claimed IS NOT NULL AND claimed<>canonical THEN RAISE EXCEPTION 'Workspace mismatch'; END IF;
   NEW:=jsonb_populate_record(NEW,jsonb_build_object(key_field,workspace_key,uuid_field,canonical));
   RETURN NEW;
  END $body$
 $definition$;
 CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON templates
  FOR EACH ROW EXECUTE FUNCTION bind_template_identity_workspace('tpl_legacy_workspace_key','tpl_workspace_id');
 CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON template_versions
  FOR EACH ROW EXECUTE FUNCTION bind_template_identity_workspace('tv_legacy_workspace_key','tv_workspace_id');

 EXECUTE $definition$
  CREATE FUNCTION preserve_template_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
  BEGIN
   IF NEW.tpl_workspace_id IS DISTINCT FROM OLD.tpl_workspace_id THEN
    RAISE EXCEPTION 'Workspace ownership is immutable';
   END IF;
   RETURN NEW;
  END $body$
 $definition$;
 CREATE OR REPLACE TRIGGER preserve_workspace BEFORE UPDATE OF tpl_legacy_workspace_key ON templates
  FOR EACH ROW EXECUTE FUNCTION preserve_template_workspace();

 EXECUTE $definition$
  CREATE FUNCTION bind_template_version_parent_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
  BEGIN
   IF NEW.tv_legacy_workspace_key IS NULL THEN
    SELECT tpl_legacy_workspace_key INTO NEW.tv_legacy_workspace_key
    FROM templates WHERE tpl_id=NEW.tv_template_id;
   END IF;
   RETURN NEW;
  END $body$
 $definition$;
 CREATE OR REPLACE TRIGGER bind_workspace BEFORE INSERT ON template_versions
  FOR EACH ROW EXECUTE FUNCTION bind_template_version_parent_workspace();

 EXECUTE $definition$
  CREATE OR REPLACE FUNCTION bind_task_parent_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
  BEGIN
   IF NEW.task_legacy_workspace_key IS NULL THEN
    SELECT tv_legacy_workspace_key INTO NEW.task_legacy_workspace_key
    FROM template_versions WHERE tv_id=NEW.task_template_version_id;
   END IF;
   RETURN NEW;
  END $body$
 $definition$;

 EXECUTE $definition$
  CREATE OR REPLACE FUNCTION bind_parent_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
  DECLARE key_field text; id_field text;
  BEGIN
   IF NEW.legacy_workspace_key IS NULL THEN
    SELECT names.key_field,names.id_field INTO STRICT key_field,id_field
    FROM (VALUES ('templates','tpl_legacy_workspace_key','tpl_id'),
                 ('template_versions','tv_legacy_workspace_key','tv_id')) AS names(relation,key_field,id_field)
    WHERE names.relation=TG_ARGV[0];
    EXECUTE format('SELECT %I FROM %I WHERE %I=$1::%s',key_field,TG_ARGV[0],id_field,TG_ARGV[2])
      INTO NEW.legacy_workspace_key USING to_jsonb(NEW)->>TG_ARGV[1];
   END IF;
   RETURN NEW;
  END $body$
 $definition$;
END $upgrade$;
