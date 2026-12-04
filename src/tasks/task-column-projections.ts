// Physical task columns projected to the stable Service row shape.
export const taskColumns = `task_id AS id,task_owner_key AS owner_key,task_created_by_principal AS created_by_principal,task_client_actor_ref AS client_actor_ref,
 task_external_reference AS external_reference,task_billing_subject_key AS billing_subject_key,task_request_kind AS request_kind,task_template_version_id AS template_version_id,
 task_template_pin AS template_pin,task_contract_version AS contract_version,task_resource_policy AS resource_policy,task_status AS status,
 task_state_version AS state_version,task_created_at AS created_at,task_updated_at AS updated_at,task_expires_at AS expires_at,
 task_terminal_at AS terminal_at,task_receive_started_at AS receive_started_at,task_sealed_at AS sealed_at,task_input_digest AS input_digest,
 task_request_bytes AS request_bytes,task_lease_token AS lease_token,task_lease_expires_at AS lease_expires_at,task_writer_pid AS writer_pid,
 task_writer_host AS writer_host,task_terminal_reason AS terminal_reason,task_cleanup_status AS cleanup_status,task_cleanup_completed_at AS cleanup_completed_at,
 task_stop_requested_at AS stop_requested_at,task_validation_started_at AS validation_started_at,task_normalized_at AS normalized_at,task_normalized_digest AS normalized_digest,
 task_normalized_file_id AS normalized_file_id,task_normalization_summary AS normalization_summary,task_processing_started_at AS processing_started_at,task_send_started_at AS send_started_at,
 task_child_pid AS child_pid,task_child_host AS child_host,task_writer_start_identity AS writer_start_identity,task_generation_summary AS generation_summary,
 task_output_format AS output_format,task_normalization_version AS normalization_version,task_default_file_name AS default_file_name,task_file_name AS file_name,
 task_runtime_owner_id AS runtime_owner_id,task_storage_identity AS storage_identity`;

export const tasksRead = `(SELECT ${taskColumns} FROM tasks)`;