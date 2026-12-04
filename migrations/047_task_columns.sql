ALTER TABLE tasks RENAME COLUMN id TO task_id;
ALTER TABLE tasks RENAME COLUMN owner_key TO task_owner_key;
ALTER TABLE tasks RENAME COLUMN created_by_principal TO task_created_by_principal;
ALTER TABLE tasks RENAME COLUMN client_actor_ref TO task_client_actor_ref;
ALTER TABLE tasks RENAME COLUMN external_reference TO task_external_reference;
ALTER TABLE tasks RENAME COLUMN billing_subject_key TO task_billing_subject_key;
ALTER TABLE tasks RENAME COLUMN request_kind TO task_request_kind;
ALTER TABLE tasks RENAME COLUMN template_version_id TO task_template_version_id;
ALTER TABLE tasks RENAME COLUMN template_pin TO task_template_pin;
ALTER TABLE tasks RENAME COLUMN contract_version TO task_contract_version;
ALTER TABLE tasks RENAME COLUMN resource_policy TO task_resource_policy;
ALTER TABLE tasks RENAME COLUMN status TO task_status;
ALTER TABLE tasks RENAME COLUMN state_version TO task_state_version;
ALTER TABLE tasks RENAME COLUMN created_at TO task_created_at;
ALTER TABLE tasks RENAME COLUMN updated_at TO task_updated_at;
ALTER TABLE tasks RENAME COLUMN expires_at TO task_expires_at;
ALTER TABLE tasks RENAME COLUMN terminal_at TO task_terminal_at;
ALTER TABLE tasks RENAME COLUMN receive_started_at TO task_receive_started_at;
ALTER TABLE tasks RENAME COLUMN sealed_at TO task_sealed_at;
ALTER TABLE tasks RENAME COLUMN input_digest TO task_input_digest;
ALTER TABLE tasks RENAME COLUMN request_bytes TO task_request_bytes;
ALTER TABLE tasks RENAME COLUMN lease_token TO task_lease_token;
ALTER TABLE tasks RENAME COLUMN lease_expires_at TO task_lease_expires_at;
ALTER TABLE tasks RENAME COLUMN writer_pid TO task_writer_pid;
ALTER TABLE tasks RENAME COLUMN writer_host TO task_writer_host;
ALTER TABLE tasks RENAME COLUMN terminal_reason TO task_terminal_reason;
ALTER TABLE tasks RENAME COLUMN cleanup_status TO task_cleanup_status;
ALTER TABLE tasks RENAME COLUMN cleanup_completed_at TO task_cleanup_completed_at;
ALTER TABLE tasks RENAME COLUMN stop_requested_at TO task_stop_requested_at;
ALTER TABLE tasks RENAME COLUMN validation_started_at TO task_validation_started_at;
ALTER TABLE tasks RENAME COLUMN normalized_at TO task_normalized_at;
ALTER TABLE tasks RENAME COLUMN normalized_digest TO task_normalized_digest;
ALTER TABLE tasks RENAME COLUMN normalized_file_id TO task_normalized_file_id;
ALTER TABLE tasks RENAME COLUMN normalization_summary TO task_normalization_summary;
ALTER TABLE tasks RENAME COLUMN processing_started_at TO task_processing_started_at;
ALTER TABLE tasks RENAME COLUMN send_started_at TO task_send_started_at;
ALTER TABLE tasks RENAME COLUMN child_pid TO task_child_pid;
ALTER TABLE tasks RENAME COLUMN child_host TO task_child_host;
ALTER TABLE tasks RENAME COLUMN writer_start_identity TO task_writer_start_identity;
ALTER TABLE tasks RENAME COLUMN generation_summary TO task_generation_summary;
ALTER TABLE tasks RENAME COLUMN output_format TO task_output_format;
ALTER TABLE tasks RENAME COLUMN normalization_version TO task_normalization_version;
ALTER TABLE tasks RENAME COLUMN default_file_name TO task_default_file_name;
ALTER TABLE tasks RENAME COLUMN file_name TO task_file_name;
ALTER TABLE tasks RENAME COLUMN runtime_owner_id TO task_runtime_owner_id;
ALTER TABLE tasks RENAME COLUMN storage_identity TO task_storage_identity;

CREATE OR REPLACE FUNCTION guard_task_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_OP='DELETE' THEN RAISE EXCEPTION 'Task history is retained' USING ERRCODE='55000'; END IF;
 IF (NEW.task_id,NEW.task_owner_key,NEW.task_created_by_principal,NEW.task_billing_subject_key,NEW.task_request_kind,NEW.task_created_at,NEW.task_expires_at,NEW.task_template_version_id,NEW.task_template_pin,NEW.task_contract_version,NEW.task_resource_policy)
 IS DISTINCT FROM (OLD.task_id,OLD.task_owner_key,OLD.task_created_by_principal,OLD.task_billing_subject_key,OLD.task_request_kind,OLD.task_created_at,OLD.task_expires_at,OLD.task_template_version_id,OLD.task_template_pin,OLD.task_contract_version,OLD.task_resource_policy)
 OR (OLD.task_sealed_at IS NOT NULL AND (NEW.task_client_actor_ref,NEW.task_external_reference,NEW.task_sealed_at,NEW.task_input_digest) IS DISTINCT FROM (OLD.task_client_actor_ref,OLD.task_external_reference,OLD.task_sealed_at,OLD.task_input_digest))
 OR (OLD.task_status IN ('failed','expired','succeeded') AND (NEW.task_status,NEW.task_terminal_at,NEW.task_terminal_reason) IS DISTINCT FROM (OLD.task_status,OLD.task_terminal_at,OLD.task_terminal_reason)) THEN
 RAISE EXCEPTION 'Task pin or terminal outcome is immutable' USING ERRCODE='55000'; END IF;
 RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION guard_task_normalization() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.task_validation_started_at IS NOT NULL AND NEW.task_validation_started_at IS DISTINCT FROM OLD.task_validation_started_at THEN RAISE EXCEPTION 'Task validation start is immutable' USING ERRCODE='55000'; END IF;
 IF OLD.task_normalized_at IS NOT NULL AND (NEW.task_normalized_at,NEW.task_normalized_digest,NEW.task_normalized_file_id,NEW.task_normalization_summary) IS DISTINCT FROM (OLD.task_normalized_at,OLD.task_normalized_digest,OLD.task_normalized_file_id,OLD.task_normalization_summary) THEN
 RAISE EXCEPTION 'Task normalization pin is immutable' USING ERRCODE='55000'; END IF; RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION guard_task_generation_summary() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF OLD.task_generation_summary IS NOT NULL AND NEW.task_generation_summary IS DISTINCT FROM OLD.task_generation_summary THEN RAISE EXCEPTION 'Task generation observations are immutable' USING ERRCODE='55000'; END IF;
 RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION protect_task_file_name() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.task_default_file_name IS DISTINCT FROM OLD.task_default_file_name OR
    (OLD.task_file_name IS NOT NULL AND NEW.task_file_name IS DISTINCT FROM OLD.task_file_name) THEN
  RAISE EXCEPTION 'Task output name is immutable' USING ERRCODE='55000';
 END IF;
 IF OLD.task_file_name IS NULL AND NEW.task_file_name IS NOT NULL AND
    NOT (OLD.task_status='receiving' AND NEW.task_status='validating' AND OLD.task_sealed_at IS NULL AND NEW.task_sealed_at IS NOT NULL) THEN
  RAISE EXCEPTION 'Task output name must be frozen at seal' USING ERRCODE='55000';
 END IF;
 RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION protect_task_output_format() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.task_output_format,NEW.task_normalization_version) IS DISTINCT FROM (OLD.task_output_format,OLD.task_normalization_version) THEN
  RAISE EXCEPTION 'Task format is immutable' USING ERRCODE='55000';
 END IF;
 RETURN NEW;
END; $$;

CREATE OR REPLACE FUNCTION protect_task_runtime_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF (NEW.task_runtime_owner_id,NEW.task_storage_identity) IS DISTINCT FROM (OLD.task_runtime_owner_id,OLD.task_storage_identity) THEN
  RAISE EXCEPTION 'Task runtime origin is immutable' USING ERRCODE='55000';
 END IF;
 RETURN NEW;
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
 SELECT jsonb_build_object('templateId',v.template_id,'docKey',t.doc_key,
  'version',v.version,'fingerprint',v.fingerprint), (v.definition_json->>'nodeModelVersion')::integer INTO expected_pin,expected_model
 FROM template_versions v JOIN templates t ON t.id=v.template_id WHERE v.id=NEW.template_version_id;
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

CREATE OR REPLACE FUNCTION protect_output_format() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE job_format text; task_version integer;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.do_output_format,NEW.do_job_id,NEW.do_media_type,NEW.do_page_count) IS DISTINCT FROM
    (OLD.do_output_format,OLD.do_job_id,OLD.do_media_type,OLD.do_page_count) THEN
  RAISE EXCEPTION 'Output identity is immutable' USING ERRCODE='55000';
 END IF;
 SELECT j.output_format,t.task_normalization_version INTO job_format,task_version
 FROM generation_jobs j LEFT JOIN tasks t ON t.task_id=j.task_id WHERE j.id=NEW.do_job_id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.do_output_format IS DISTINCT FROM job_format OR
    (task_version=2 AND NEW.do_output_format='pdf' AND NEW.do_page_count IS NULL) THEN
  RAISE EXCEPTION 'Output does not match job format' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION check_task_terminal_facts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.task_status IN ('failed','expired','succeeded')
   AND NOT EXISTS(SELECT 1 FROM task_usage WHERE tu_task_id=NEW.task_id AND tu_revision=1) THEN
  RAISE EXCEPTION 'Terminal task requires usage facts' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END; $$;

-- Trial workspace ownership is optional in the standard Service schema.
DO $upgrade$
BEGIN
 IF NOT EXISTS(
   SELECT 1 FROM pg_attribute WHERE attrelid='tasks'::regclass AND attname='legacy_workspace_key' AND NOT attisdropped
 ) THEN
  RETURN;
 END IF;

 ALTER TABLE tasks RENAME COLUMN legacy_workspace_key TO task_legacy_workspace_key;
 ALTER TABLE tasks RENAME COLUMN workspace_id TO task_workspace_id;

 EXECUTE $definition$
  CREATE FUNCTION bind_task_parent_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
  BEGIN
   IF NEW.task_legacy_workspace_key IS NULL THEN
    SELECT legacy_workspace_key INTO NEW.task_legacy_workspace_key FROM template_versions WHERE id=NEW.task_template_version_id;
   END IF;
   RETURN NEW;
  END $body$
 $definition$;
 CREATE OR REPLACE TRIGGER bind_workspace BEFORE INSERT ON tasks FOR EACH ROW EXECUTE FUNCTION bind_task_parent_workspace();

 EXECUTE $definition$
  CREATE FUNCTION bind_task_workspace_uuid() RETURNS trigger LANGUAGE plpgsql AS $body$
  DECLARE canonical uuid;
  BEGIN
   IF NEW.task_legacy_workspace_key IS NULL AND NEW.task_workspace_id IS NOT NULL THEN
    SELECT ws_legacy_workspace_key INTO STRICT NEW.task_legacy_workspace_key FROM workspaces WHERE ws_id=NEW.task_workspace_id;
   END IF;
   IF NEW.task_legacy_workspace_key IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
   SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.task_legacy_workspace_key;
   IF NEW.task_workspace_id IS NOT NULL AND NEW.task_workspace_id<>canonical THEN RAISE EXCEPTION 'Workspace mismatch'; END IF;
   NEW.task_workspace_id=canonical;
   RETURN NEW;
  END $body$
 $definition$;
 CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON tasks FOR EACH ROW EXECUTE FUNCTION bind_task_workspace_uuid();
END $upgrade$;