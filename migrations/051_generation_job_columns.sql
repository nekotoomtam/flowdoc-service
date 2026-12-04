ALTER TABLE generation_jobs RENAME COLUMN id TO gj_id;
ALTER TABLE generation_jobs RENAME COLUMN template_version_id TO gj_template_version_id;
ALTER TABLE generation_jobs RENAME COLUMN original_input TO gj_original_input;
ALTER TABLE generation_jobs RENAME COLUMN prepared_input TO gj_prepared_input;
ALTER TABLE generation_jobs RENAME COLUMN warnings_json TO gj_warnings_json;
ALTER TABLE generation_jobs RENAME COLUMN skipped_indices TO gj_skipped_indices;
ALTER TABLE generation_jobs RENAME COLUMN errors_json TO gj_errors_json;
ALTER TABLE generation_jobs RENAME COLUMN status TO gj_status;
ALTER TABLE generation_jobs RENAME COLUMN created_at TO gj_created_at;
ALTER TABLE generation_jobs RENAME COLUMN started_at TO gj_started_at;
ALTER TABLE generation_jobs RENAME COLUMN finished_at TO gj_finished_at;
ALTER TABLE generation_jobs RENAME COLUMN preview_template_id TO gj_preview_template_id;
ALTER TABLE generation_jobs RENAME COLUMN preview_revision TO gj_preview_revision;
ALTER TABLE generation_jobs RENAME COLUMN preview_definition TO gj_preview_definition;
ALTER TABLE generation_jobs RENAME COLUMN preview_fingerprint TO gj_preview_fingerprint;
ALTER TABLE generation_jobs RENAME COLUMN task_id TO gj_task_id;
ALTER TABLE generation_jobs RENAME COLUMN task_warning_count TO gj_task_warning_count;
ALTER TABLE generation_jobs RENAME COLUMN output_format TO gj_output_format;

CREATE OR REPLACE FUNCTION protect_job_input() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_pin jsonb; expected_model integer; pinned tasks%ROWTYPE; expected_request jsonb; expected_job jsonb;
BEGIN
 IF TG_OP='UPDATE' AND NEW.gj_output_format IS DISTINCT FROM OLD.gj_output_format THEN RAISE EXCEPTION 'Job format is immutable' USING ERRCODE='55000'; END IF;
 IF NEW.gj_task_id IS NULL AND NEW.gj_output_format<>'pdf' THEN RAISE EXCEPTION 'Legacy job requires PDF' USING ERRCODE='23514'; END IF;
 IF TG_OP='UPDATE' AND NEW.gj_task_id IS DISTINCT FROM OLD.gj_task_id THEN RAISE EXCEPTION 'Task job ownership is immutable' USING ERRCODE='55000'; END IF;
 IF NEW.gj_task_id IS NOT NULL THEN
  IF TG_OP='UPDATE' AND (NEW.gj_template_version_id,NEW.gj_original_input,NEW.gj_prepared_input,NEW.gj_warnings_json,NEW.gj_skipped_indices) IS DISTINCT FROM (OLD.gj_template_version_id,OLD.gj_original_input,OLD.gj_prepared_input,OLD.gj_warnings_json,OLD.gj_skipped_indices) THEN RAISE EXCEPTION 'Task job input is immutable' USING ERRCODE='55000'; END IF;
  SELECT * INTO pinned FROM tasks WHERE task_id=NEW.gj_task_id;
  expected_request := jsonb_build_object('contract','flowdoc-task-request/1','taskId',pinned.task_id,'inputDigest',pinned.task_input_digest);
  expected_job := jsonb_build_object('contract','flowdoc-task-job/1','taskId',pinned.task_id,'normalizedFileId',pinned.task_normalized_file_id,'normalizedDigest',pinned.task_normalized_digest,'core',jsonb_build_object('version',pinned.task_normalization_summary->>'coreVersion','sha256',pinned.task_normalization_summary->>'coreSha256'));
  IF pinned.task_normalization_version=2 THEN
   expected_request := expected_request || jsonb_build_object('contract','flowdoc-task-request/2','outputFormat',pinned.task_output_format);
   expected_job := expected_job || jsonb_build_object('contract','flowdoc-task-job/2','outputFormat',pinned.task_output_format);
  END IF;
  IF NEW.gj_output_format IS DISTINCT FROM pinned.task_output_format OR pinned.task_normalized_at IS NULL OR NEW.gj_template_version_id IS DISTINCT FROM pinned.task_template_version_id OR NEW.gj_preview_template_id IS NOT NULL OR
   NEW.gj_prepared_input IS DISTINCT FROM expected_job OR
   NEW.gj_original_input IS DISTINCT FROM expected_request OR NEW.gj_warnings_json<>'[]'::jsonb OR NEW.gj_skipped_indices<>'[]'::jsonb
  THEN RAISE EXCEPTION 'Invalid task job pin' USING ERRCODE='23514'; END IF;
  RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND (NEW.gj_template_version_id IS DISTINCT FROM OLD.gj_template_version_id
 OR NEW.gj_original_input IS DISTINCT FROM OLD.gj_original_input
 OR NEW.gj_prepared_input IS DISTINCT FROM OLD.gj_prepared_input
 OR NEW.gj_warnings_json IS DISTINCT FROM OLD.gj_warnings_json
 OR NEW.gj_skipped_indices IS DISTINCT FROM OLD.gj_skipped_indices) THEN
  RAISE EXCEPTION 'Accepted job input is immutable' USING ERRCODE='55000';
 END IF;
 SELECT jsonb_build_object('templateId',v.tv_template_id,'docKey',t.tpl_doc_key,
  'version',v.tv_version,'fingerprint',v.tv_fingerprint), (v.tv_definition_json->>'nodeModelVersion')::integer INTO expected_pin,expected_model
 FROM template_versions v JOIN templates t ON t.tpl_id=v.tv_template_id WHERE v.tv_id=NEW.gj_template_version_id;
 IF expected_pin IS NULL THEN RETURN NEW; END IF;
 IF expected_model=19 THEN
  expected_pin:=expected_pin||jsonb_build_object('nodeModelVersion',19);
  IF NEW.gj_prepared_input->'schemaVersion' IS DISTINCT FROM '2'::jsonb THEN RAISE EXCEPTION 'Invalid model19 prepared schema' USING ERRCODE='23514'; END IF;
 ELSIF expected_model=20 THEN
  expected_pin:=expected_pin||jsonb_build_object('nodeModelVersion',20);
  IF NEW.gj_prepared_input->'schemaVersion' IS DISTINCT FROM '3'::jsonb THEN RAISE EXCEPTION 'Invalid model20 prepared schema' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.gj_prepared_input->'template' IS DISTINCT FROM expected_pin
 OR NEW.gj_prepared_input->'warnings' IS DISTINCT FROM NEW.gj_warnings_json
 OR NEW.gj_prepared_input->'skippedContentIndices' IS DISTINCT FROM NEW.gj_skipped_indices THEN
  RAISE EXCEPTION 'Prepared job does not match selected version or metadata' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION protect_preview_input() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE expected_key text; expected_pin jsonb;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.gj_preview_template_id IS DISTINCT FROM OLD.gj_preview_template_id
 OR NEW.gj_preview_revision IS DISTINCT FROM OLD.gj_preview_revision OR NEW.gj_preview_definition IS DISTINCT FROM OLD.gj_preview_definition
 OR NEW.gj_preview_fingerprint IS DISTINCT FROM OLD.gj_preview_fingerprint) THEN
 RAISE EXCEPTION 'Preview input is immutable' USING ERRCODE='55000'; END IF;
 IF NEW.gj_preview_template_id IS NOT NULL THEN
 SELECT tpl_doc_key INTO expected_key FROM templates WHERE tpl_id=NEW.gj_preview_template_id;
 expected_pin:=jsonb_build_object('templateId',NEW.gj_preview_template_id,'docKey',expected_key,'version',1,'fingerprint',NEW.gj_preview_fingerprint);
 IF NEW.gj_preview_definition->>'nodeModelVersion'='19' THEN
  expected_pin:=expected_pin||jsonb_build_object('nodeModelVersion',19);
  IF NEW.gj_prepared_input->'schemaVersion' IS DISTINCT FROM '2'::jsonb THEN RAISE EXCEPTION 'Invalid model19 prepared schema' USING ERRCODE='23514'; END IF;
 ELSIF NEW.gj_preview_definition->>'nodeModelVersion'='20' THEN
  expected_pin:=expected_pin||jsonb_build_object('nodeModelVersion',20);
  IF NEW.gj_prepared_input->'schemaVersion' IS DISTINCT FROM '3'::jsonb THEN RAISE EXCEPTION 'Invalid model20 prepared schema' USING ERRCODE='23514'; END IF;
 END IF;
 IF NEW.gj_preview_definition->>'templateId' IS DISTINCT FROM NEW.gj_preview_template_id
 OR NEW.gj_preview_definition->>'docKey' IS DISTINCT FROM expected_key
 OR NEW.gj_preview_definition->'version' IS DISTINCT FROM '1'::jsonb
 OR NEW.gj_prepared_input->'template' IS DISTINCT FROM expected_pin
 OR NEW.gj_prepared_input->'warnings' IS DISTINCT FROM NEW.gj_warnings_json
 OR NEW.gj_prepared_input->'skippedContentIndices' IS DISTINCT FROM NEW.gj_skipped_indices THEN
 RAISE EXCEPTION 'Invalid preview pin' USING ERRCODE='23514'; END IF;
 END IF; RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION protect_output_format() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE job_format text; task_version integer;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.do_output_format,NEW.do_job_id,NEW.do_media_type,NEW.do_page_count) IS DISTINCT FROM
    (OLD.do_output_format,OLD.do_job_id,OLD.do_media_type,OLD.do_page_count) THEN
  RAISE EXCEPTION 'Output identity is immutable' USING ERRCODE='55000';
 END IF;
 SELECT j.gj_output_format,t.task_normalization_version INTO job_format,task_version
 FROM generation_jobs j LEFT JOIN tasks t ON t.task_id=j.gj_task_id WHERE j.gj_id=NEW.do_job_id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.do_output_format IS DISTINCT FROM job_format OR
    (task_version=2 AND NEW.do_output_format='pdf' AND NEW.do_page_count IS NULL) THEN
  RAISE EXCEPTION 'Output does not match job format' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION bind_upload_claim_parent_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
      BEGIN
        IF NEW.ujc_legacy_workspace_key IS NULL THEN
          SELECT gj_legacy_workspace_key INTO NEW.ujc_legacy_workspace_key FROM generation_jobs WHERE gj_id=NEW.ujc_job_id;
        END IF;
        RETURN NEW;
      END $body$;


CREATE FUNCTION bind_generation_job_parent_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
BEGIN
 IF NEW.gj_legacy_workspace_key IS NULL THEN
  IF NEW.gj_template_version_id IS NOT NULL THEN
   SELECT tv_legacy_workspace_key INTO NEW.gj_legacy_workspace_key FROM template_versions WHERE tv_id=NEW.gj_template_version_id;
  ELSE
   SELECT tpl_legacy_workspace_key INTO NEW.gj_legacy_workspace_key FROM templates WHERE tpl_id=NEW.gj_preview_template_id;
  END IF;
 END IF;
 RETURN NEW;
END $body$;

CREATE FUNCTION bind_generation_job_workspace_uuid() RETURNS trigger LANGUAGE plpgsql AS $body$
DECLARE canonical uuid;
BEGIN
 IF NEW.gj_legacy_workspace_key IS NULL AND NEW.gj_workspace_id IS NOT NULL THEN
  SELECT ws_legacy_workspace_key INTO STRICT NEW.gj_legacy_workspace_key FROM workspaces WHERE ws_id=NEW.gj_workspace_id;
 END IF;
 IF NEW.gj_legacy_workspace_key IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
 SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.gj_legacy_workspace_key;
 IF NEW.gj_workspace_id IS NOT NULL AND NEW.gj_workspace_id<>canonical THEN RAISE EXCEPTION 'Workspace mismatch'; END IF;
 NEW.gj_workspace_id=canonical;
 RETURN NEW;
END $body$;

DO $upgrade$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_attribute WHERE attrelid='generation_jobs'::regclass AND attname='workspace_id' AND NOT attisdropped) THEN
  RETURN;
 END IF;
 ALTER TABLE generation_jobs RENAME COLUMN legacy_workspace_key TO gj_legacy_workspace_key;
 ALTER TABLE generation_jobs RENAME COLUMN workspace_id TO gj_workspace_id;

 CREATE OR REPLACE TRIGGER bind_version BEFORE INSERT ON generation_jobs FOR EACH ROW WHEN (NEW.gj_template_version_id IS NOT NULL)
   EXECUTE FUNCTION bind_generation_job_parent_workspace();
 CREATE OR REPLACE TRIGGER bind_draft BEFORE INSERT ON generation_jobs FOR EACH ROW WHEN (NEW.gj_preview_template_id IS NOT NULL)
   EXECUTE FUNCTION bind_generation_job_parent_workspace();
 CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON generation_jobs
   FOR EACH ROW EXECUTE FUNCTION bind_generation_job_workspace_uuid();
END $upgrade$;
