// Repository row shape consumed by jobs and tasks.
export const generationJobColumns = `
  gj_id AS id, gj_template_version_id AS template_version_id, gj_original_input AS original_input,
  gj_prepared_input AS prepared_input, gj_warnings_json AS warnings_json, gj_skipped_indices AS skipped_indices,
  gj_errors_json AS errors_json, gj_status AS status, gj_created_at AS created_at,
  gj_started_at AS started_at, gj_finished_at AS finished_at, gj_preview_template_id AS preview_template_id,
  gj_preview_revision AS preview_revision, gj_preview_definition AS preview_definition, gj_preview_fingerprint AS preview_fingerprint,
  gj_task_id AS task_id, gj_task_warning_count AS task_warning_count, gj_output_format AS output_format
`;

export const generationJobsRead = `(SELECT ${generationJobColumns} FROM generation_jobs)`;
