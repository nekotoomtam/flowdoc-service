ALTER TABLE job_processing RENAME COLUMN job_id TO jp_job_id;
ALTER TABLE job_processing RENAME COLUMN stage TO jp_stage;
ALTER TABLE job_processing RENAME COLUMN completed TO jp_completed;
ALTER TABLE job_processing RENAME COLUMN total TO jp_total;
ALTER TABLE job_processing RENAME COLUMN warnings_json TO jp_warnings_json;
ALTER TABLE job_processing RENAME COLUMN created_at TO jp_created_at;
ALTER TABLE job_processing RENAME COLUMN updated_at TO jp_updated_at;

ALTER TABLE task_usage RENAME COLUMN task_id TO tu_task_id;
ALTER TABLE task_usage RENAME COLUMN revision TO tu_revision;
ALTER TABLE task_usage RENAME COLUMN measurement_version TO tu_measurement_version;
ALTER TABLE task_usage RENAME COLUMN facts TO tu_facts;
ALTER TABLE task_usage RENAME COLUMN supersedes_revision TO tu_supersedes_revision;
ALTER TABLE task_usage RENAME COLUMN correction_reason TO tu_correction_reason;
ALTER TABLE task_usage RENAME COLUMN created_at TO tu_created_at;

ALTER TABLE task_resource_reservations RENAME COLUMN task_id TO trr_task_id;
ALTER TABLE task_resource_reservations RENAME COLUMN storage_held_bytes TO trr_storage_held_bytes;
ALTER TABLE task_resource_reservations RENAME COLUMN storage_used_bytes TO trr_storage_used_bytes;
ALTER TABLE task_resource_reservations RENAME COLUMN queue_slot_held TO trr_queue_slot_held;
ALTER TABLE task_resource_reservations RENAME COLUMN policy_version TO trr_policy_version;
ALTER TABLE task_resource_reservations RENAME COLUMN created_at TO trr_created_at;
ALTER TABLE task_resource_reservations RENAME COLUMN updated_at TO trr_updated_at;
ALTER TABLE task_resource_reservations RENAME COLUMN released_at TO trr_released_at;

CREATE OR REPLACE FUNCTION check_task_terminal_facts() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.status IN ('failed','expired','succeeded')
   AND NOT EXISTS(SELECT 1 FROM task_usage WHERE tu_task_id=NEW.id AND tu_revision=1) THEN
  RAISE EXCEPTION 'Terminal task requires usage facts' USING ERRCODE='23514';
 END IF;
 RETURN NULL;
END; $$;