ALTER TABLE upload_sessions RENAME COLUMN id TO us_id;
ALTER TABLE upload_sessions RENAME COLUMN request_key TO us_request_key;
ALTER TABLE upload_sessions RENAME COLUMN manifest_digest TO us_manifest_digest;
ALTER TABLE upload_sessions RENAME COLUMN status TO us_status;
ALTER TABLE upload_sessions RENAME COLUMN reserved_bytes TO us_reserved_bytes;
ALTER TABLE upload_sessions RENAME COLUMN created_at TO us_created_at;
ALTER TABLE upload_sessions RENAME COLUMN updated_at TO us_updated_at;
ALTER TABLE upload_sessions RENAME COLUMN last_progress_at TO us_last_progress_at;
ALTER TABLE upload_sessions RENAME COLUMN ready_at TO us_ready_at;
ALTER TABLE upload_sessions RENAME COLUMN expires_at TO us_expires_at;
ALTER TABLE upload_sessions RENAME COLUMN absolute_expires_at TO us_absolute_expires_at;
ALTER TABLE upload_sessions RENAME COLUMN retired_at TO us_retired_at;
ALTER TABLE upload_sessions RENAME COLUMN deleted_at TO us_deleted_at;
ALTER TABLE upload_sessions RENAME COLUMN authoring_principal TO us_authoring_principal;
ALTER TABLE upload_sessions RENAME COLUMN workspace_id TO us_workspace_id;

ALTER TABLE upload_items RENAME COLUMN id TO ui_id;
ALTER TABLE upload_items RENAME COLUMN upload_id TO ui_upload_id;
ALTER TABLE upload_items RENAME COLUMN key TO ui_key;
ALTER TABLE upload_items RENAME COLUMN source_kind TO ui_source_kind;
ALTER TABLE upload_items RENAME COLUMN media_type TO ui_media_type;
ALTER TABLE upload_items RENAME COLUMN expected_bytes TO ui_expected_bytes;
ALTER TABLE upload_items RENAME COLUMN received_bytes TO ui_received_bytes;
ALTER TABLE upload_items RENAME COLUMN source_url TO ui_source_url;
ALTER TABLE upload_items RENAME COLUMN status TO ui_status;
ALTER TABLE upload_items RENAME COLUMN storage_key TO ui_storage_key;
ALTER TABLE upload_items RENAME COLUMN checksum TO ui_checksum;
ALTER TABLE upload_items RENAME COLUMN attempt_id TO ui_attempt_id;
ALTER TABLE upload_items RENAME COLUMN error_code TO ui_error_code;
ALTER TABLE upload_items RENAME COLUMN created_at TO ui_created_at;
ALTER TABLE upload_items RENAME COLUMN updated_at TO ui_updated_at;

ALTER TABLE upload_job_claims RENAME COLUMN upload_id TO ujc_upload_id;
ALTER TABLE upload_job_claims RENAME COLUMN job_id TO ujc_job_id;
ALTER TABLE upload_job_claims RENAME COLUMN resource_ids TO ujc_resource_ids;
ALTER TABLE upload_job_claims RENAME COLUMN created_at TO ujc_created_at;

-- Workspace-bound trial uploads carry both the legacy key and the workspace UUID.
DO $upload_columns$
BEGIN
  IF EXISTS (SELECT FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='upload_sessions' AND column_name='legacy_workspace_key') THEN
    ALTER TABLE upload_sessions RENAME COLUMN legacy_workspace_key TO us_legacy_workspace_key;

    EXECUTE $definition$
      CREATE OR REPLACE FUNCTION bind_upload_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
      BEGIN
        IF NEW.us_legacy_workspace_key IS NULL THEN
          NEW.us_legacy_workspace_key=workspace_for_principal(NEW.us_authoring_principal);
          IF NEW.us_legacy_workspace_key IS NULL THEN
            SELECT ws_legacy_workspace_key INTO NEW.us_legacy_workspace_key FROM workspaces
            WHERE ws_id=coalesce(NEW.us_workspace_id,nullif(current_setting('flowdoc.workspace_id',true),'')::uuid);
          END IF;
        END IF;
        RETURN NEW;
      END $body$
    $definition$;

    EXECUTE $definition$
      CREATE FUNCTION bind_upload_session_workspace_uuid() RETURNS trigger LANGUAGE plpgsql AS $body$
      DECLARE canonical uuid;
      BEGIN
        IF NEW.us_legacy_workspace_key IS NULL AND NEW.us_workspace_id IS NOT NULL THEN
          SELECT ws_legacy_workspace_key INTO STRICT NEW.us_legacy_workspace_key FROM workspaces WHERE ws_id=NEW.us_workspace_id;
        END IF;
        IF NEW.us_legacy_workspace_key IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
        SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.us_legacy_workspace_key;
        IF NEW.us_workspace_id IS NOT NULL AND NEW.us_workspace_id<>canonical THEN RAISE EXCEPTION 'Workspace mismatch'; END IF;
        NEW.us_workspace_id=canonical;
        RETURN NEW;
      END $body$
    $definition$;

    EXECUTE $definition$
      CREATE FUNCTION preserve_upload_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
      BEGIN
        IF NEW.us_workspace_id IS DISTINCT FROM OLD.us_workspace_id THEN RAISE EXCEPTION 'Workspace ownership is immutable'; END IF;
        RETURN NEW;
      END $body$
    $definition$;

    CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON upload_sessions
      FOR EACH ROW EXECUTE FUNCTION bind_upload_session_workspace_uuid();
    CREATE OR REPLACE TRIGGER preserve_workspace BEFORE UPDATE OF us_legacy_workspace_key ON upload_sessions
      FOR EACH ROW EXECUTE FUNCTION preserve_upload_workspace();
  END IF;

  IF EXISTS (SELECT FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='upload_job_claims' AND column_name='legacy_workspace_key') THEN
    ALTER TABLE upload_job_claims RENAME COLUMN legacy_workspace_key TO ujc_legacy_workspace_key;
    ALTER TABLE upload_job_claims RENAME COLUMN workspace_id TO ujc_workspace_id;

    EXECUTE $definition$
      CREATE FUNCTION bind_upload_claim_parent_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
      BEGIN
        IF NEW.ujc_legacy_workspace_key IS NULL THEN
          SELECT legacy_workspace_key INTO NEW.ujc_legacy_workspace_key FROM generation_jobs WHERE id=NEW.ujc_job_id;
        END IF;
        RETURN NEW;
      END $body$
    $definition$;

    EXECUTE $definition$
      CREATE FUNCTION bind_upload_claim_workspace_uuid() RETURNS trigger LANGUAGE plpgsql AS $body$
      DECLARE canonical uuid;
      BEGIN
        IF NEW.ujc_legacy_workspace_key IS NULL AND NEW.ujc_workspace_id IS NOT NULL THEN
          SELECT ws_legacy_workspace_key INTO STRICT NEW.ujc_legacy_workspace_key FROM workspaces WHERE ws_id=NEW.ujc_workspace_id;
        END IF;
        IF NEW.ujc_legacy_workspace_key IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
        SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.ujc_legacy_workspace_key;
        IF NEW.ujc_workspace_id IS NOT NULL AND NEW.ujc_workspace_id<>canonical THEN RAISE EXCEPTION 'Workspace mismatch'; END IF;
        NEW.ujc_workspace_id=canonical;
        RETURN NEW;
      END $body$
    $definition$;

    CREATE OR REPLACE TRIGGER bind_workspace BEFORE INSERT ON upload_job_claims
      FOR EACH ROW EXECUTE FUNCTION bind_upload_claim_parent_workspace();
    CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON upload_job_claims
      FOR EACH ROW EXECUTE FUNCTION bind_upload_claim_workspace_uuid();
  END IF;
END $upload_columns$;
