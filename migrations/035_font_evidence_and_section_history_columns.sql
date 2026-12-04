ALTER TABLE font_audit_events RENAME COLUMN id TO fae_id;
ALTER TABLE font_audit_events RENAME COLUMN actor TO fae_actor;
ALTER TABLE font_audit_events RENAME COLUMN action TO fae_action;
ALTER TABLE font_audit_events RENAME COLUMN reason TO fae_reason;
ALTER TABLE font_audit_events RENAME COLUMN request_id TO fae_request_id;
ALTER TABLE font_audit_events RENAME COLUMN release_id TO fae_release_id;
ALTER TABLE font_audit_events RENAME COLUMN summary TO fae_summary;
ALTER TABLE font_audit_events RENAME COLUMN created_at TO fae_created_at;
ALTER TABLE font_height_adjustment_proposals RENAME COLUMN id TO fhap_id;
ALTER TABLE font_height_adjustment_proposals RENAME COLUMN template_id TO fhap_template_id;
ALTER TABLE font_height_adjustment_proposals RENAME COLUMN principal TO fhap_principal;
ALTER TABLE font_height_adjustment_proposals RENAME COLUMN payload TO fhap_payload;
ALTER TABLE font_height_adjustment_proposals RENAME COLUMN created_at TO fhap_created_at;
ALTER TABLE font_height_adjustment_proposals RENAME COLUMN expires_at TO fhap_expires_at;
ALTER TABLE font_height_profile_reviews RENAME COLUMN id TO fhpr_id;
ALTER TABLE font_height_profile_reviews RENAME COLUMN profile_id TO fhpr_profile_id;
ALTER TABLE font_height_profile_reviews RENAME COLUMN profile_digest TO fhpr_profile_digest;
ALTER TABLE font_height_profile_reviews RENAME COLUMN decision TO fhpr_decision;
ALTER TABLE font_height_profile_reviews RENAME COLUMN sequence TO fhpr_sequence;
ALTER TABLE font_height_profile_reviews RENAME COLUMN reviewer TO fhpr_reviewer;
ALTER TABLE font_height_profile_reviews RENAME COLUMN reason TO fhpr_reason;
ALTER TABLE font_height_profile_reviews RENAME COLUMN created_at TO fhpr_created_at;
ALTER TABLE font_receipts RENAME COLUMN principal TO frec_principal;
ALTER TABLE font_receipts RENAME COLUMN operation TO frec_operation;
ALTER TABLE font_receipts RENAME COLUMN target TO frec_target;
ALTER TABLE font_receipts RENAME COLUMN request_id TO frec_request_id;
ALTER TABLE font_receipts RENAME COLUMN digest TO frec_digest;
ALTER TABLE font_receipts RENAME COLUMN result TO frec_result;
ALTER TABLE font_receipts RENAME COLUMN created_at TO frec_created_at;
ALTER TABLE font_source_evidence RENAME COLUMN id TO fse_id;
ALTER TABLE font_source_evidence RENAME COLUMN import_id TO fse_import_id;
ALTER TABLE font_source_evidence RENAME COLUMN client_key TO fse_client_key;
ALTER TABLE font_source_evidence RENAME COLUMN asset_id TO fse_asset_id;
ALTER TABLE font_source_evidence RENAME COLUMN metadata TO fse_metadata;
ALTER TABLE font_source_evidence RENAME COLUMN created_at TO fse_created_at;
ALTER TABLE job_font_assets RENAME COLUMN job_id TO jfa_job_id;
ALTER TABLE job_font_assets RENAME COLUMN asset_id TO jfa_asset_id;
ALTER TABLE job_font_snapshots RENAME COLUMN job_id TO jfs_job_id;
ALTER TABLE job_font_snapshots RENAME COLUMN snapshot TO jfs_snapshot;
ALTER TABLE job_font_snapshots RENAME COLUMN created_at TO jfs_created_at;
ALTER TABLE section_instance_history RENAME COLUMN template_id TO sih_template_id;
ALTER TABLE section_instance_history RENAME COLUMN public_id TO sih_public_id;
ALTER TABLE section_instance_history RENAME COLUMN created_at TO sih_created_at;

CREATE OR REPLACE FUNCTION check_font_face() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE asset jsonb; evidence jsonb; asset_kind text;
BEGIN
 SELECT parsed_metadata,format INTO asset,asset_kind FROM font_assets WHERE id=NEW.asset_id;
 SELECT fse_metadata INTO evidence FROM font_source_evidence WHERE fse_id=NEW.source_evidence_id AND fse_asset_id=NEW.asset_id;
 IF asset_kind IS DISTINCT FROM 'ttf-static' OR (asset->>'rawWeight')::integer IS DISTINCT FROM NEW.raw_weight
 OR asset->>'style' IS DISTINCT FROM NEW.style OR evidence IS NULL
 OR (evidence->>'sourceWeight')::integer IS DISTINCT FROM NEW.source_weight THEN
  RAISE EXCEPTION 'Face binding differs from immutable asset or source evidence';
 END IF;
 RETURN NEW;
END $$;
