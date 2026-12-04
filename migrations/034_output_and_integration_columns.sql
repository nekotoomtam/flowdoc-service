ALTER TABLE document_outputs RENAME COLUMN id TO do_id;
ALTER TABLE document_outputs RENAME COLUMN job_id TO do_job_id;
ALTER TABLE document_outputs RENAME COLUMN path TO do_path;
ALTER TABLE document_outputs RENAME COLUMN media_type TO do_media_type;
ALTER TABLE document_outputs RENAME COLUMN byte_size TO do_byte_size;
ALTER TABLE document_outputs RENAME COLUMN created_at TO do_created_at;
ALTER TABLE document_outputs RENAME COLUMN retain TO do_retain;
ALTER TABLE document_outputs RENAME COLUMN expires_at TO do_expires_at;
ALTER TABLE document_outputs RENAME COLUMN availability TO do_availability;
ALTER TABLE document_outputs RENAME COLUMN deleted_at TO do_deleted_at;
ALTER TABLE document_outputs RENAME COLUMN sha256 TO do_sha256;
ALTER TABLE document_outputs RENAME COLUMN page_count TO do_page_count;
ALTER TABLE document_outputs RENAME COLUMN output_format TO do_output_format;

CREATE OR REPLACE FUNCTION protect_output_format() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE job_format text; task_version integer;
BEGIN
 IF TG_OP='UPDATE' AND (NEW.do_output_format,NEW.do_job_id,NEW.do_media_type,NEW.do_page_count) IS DISTINCT FROM
    (OLD.do_output_format,OLD.do_job_id,OLD.do_media_type,OLD.do_page_count) THEN
  RAISE EXCEPTION 'Output identity is immutable' USING ERRCODE='55000';
 END IF;
 SELECT j.output_format,t.normalization_version INTO job_format,task_version
 FROM generation_jobs j LEFT JOIN tasks t ON t.id=j.task_id WHERE j.id=NEW.do_job_id;
 IF NOT FOUND THEN RETURN NEW; END IF;
 IF NEW.do_output_format IS DISTINCT FROM job_format OR
    (task_version=2 AND NEW.do_output_format='pdf' AND NEW.do_page_count IS NULL) THEN
  RAISE EXCEPTION 'Output does not match job format' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $$;

DO $upgrade$
BEGIN
 IF to_regclass(format('%I.ezysuite_keys',current_schema())) IS NULL THEN
  RETURN;
 END IF;

 ALTER TABLE ezysuite_keys RENAME COLUMN digest TO ek_digest;
 ALTER TABLE ezysuite_keys RENAME COLUMN company TO ek_company;
 ALTER TABLE ezysuite_keys RENAME COLUMN workspace_id TO ek_workspace_id;
 ALTER TABLE ezysuite_key_tags RENAME COLUMN company TO ekt_company;
 ALTER TABLE ezysuite_key_tags RENAME COLUMN digest TO ekt_digest;
 ALTER TABLE ezysuite_key_tags RENAME COLUMN tag_id TO ekt_tag_id;

 EXECUTE $definition$
  CREATE FUNCTION bind_ezysuite_key_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
  DECLARE canonical uuid;
  BEGIN
    SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.ek_company;
    IF NEW.ek_workspace_id IS NOT NULL AND NEW.ek_workspace_id<>canonical THEN
      RAISE EXCEPTION 'Workspace mismatch';
    END IF;
    NEW.ek_workspace_id=canonical;
    RETURN NEW;
  END $body$
 $definition$;
 CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON ezysuite_keys
   FOR EACH ROW EXECUTE FUNCTION bind_ezysuite_key_workspace();
END $upgrade$;
