ALTER TABLE font_assets RENAME COLUMN id TO fa_id;
ALTER TABLE font_assets RENAME COLUMN sha256 TO fa_sha256;
ALTER TABLE font_assets RENAME COLUMN byte_length TO fa_byte_length;
ALTER TABLE font_assets RENAME COLUMN format TO fa_format;
ALTER TABLE font_assets RENAME COLUMN storage_key TO fa_storage_key;
ALTER TABLE font_assets RENAME COLUMN parsed_metadata TO fa_parsed_metadata;
ALTER TABLE font_assets RENAME COLUMN created_at TO fa_created_at;
ALTER TABLE font_faces RENAME COLUMN id TO ff_id;
ALTER TABLE font_faces RENAME COLUMN release_id TO ff_release_id;
ALTER TABLE font_faces RENAME COLUMN asset_id TO ff_asset_id;
ALTER TABLE font_faces RENAME COLUMN source_evidence_id TO ff_source_evidence_id;
ALTER TABLE font_faces RENAME COLUMN raw_weight TO ff_raw_weight;
ALTER TABLE font_faces RENAME COLUMN source_weight TO ff_source_weight;
ALTER TABLE font_faces RENAME COLUMN approved_weight TO ff_approved_weight;
ALTER TABLE font_faces RENAME COLUMN style TO ff_style;
ALTER TABLE font_faces RENAME COLUMN created_at TO ff_created_at;
ALTER TABLE font_faces RENAME COLUMN conflict_resolution TO ff_conflict_resolution;
ALTER TABLE font_families RENAME COLUMN id TO ffm_id;
ALTER TABLE font_families RENAME COLUMN display_name TO ffm_display_name;
ALTER TABLE font_families RENAME COLUMN internal_names TO ffm_internal_names;
ALTER TABLE font_families RENAME COLUMN source_identity TO ffm_source_identity;
ALTER TABLE font_families RENAME COLUMN revision TO ffm_revision;
ALTER TABLE font_families RENAME COLUMN default_release_id TO ffm_default_release_id;
ALTER TABLE font_families RENAME COLUMN created_at TO ffm_created_at;
ALTER TABLE font_families RENAME COLUMN updated_at TO ffm_updated_at;
ALTER TABLE font_releases RENAME COLUMN id TO frel_id;
ALTER TABLE font_releases RENAME COLUMN family_id TO frel_family_id;
ALTER TABLE font_releases RENAME COLUMN version TO frel_version;
ALTER TABLE font_releases RENAME COLUMN state TO frel_state;
ALTER TABLE font_releases RENAME COLUMN revision TO frel_revision;
ALTER TABLE font_releases RENAME COLUMN manifest_digest TO frel_manifest_digest;
ALTER TABLE font_releases RENAME COLUMN language_scope TO frel_language_scope;
ALTER TABLE font_releases RENAME COLUMN issues TO frel_issues;
ALTER TABLE font_releases RENAME COLUMN ever_activated_at TO frel_ever_activated_at;
ALTER TABLE font_releases RENAME COLUMN created_at TO frel_created_at;
ALTER TABLE font_releases RENAME COLUMN updated_at TO frel_updated_at;
ALTER TABLE font_releases RENAME COLUMN deleted_at TO frel_deleted_at;
ALTER TABLE font_reviews RENAME COLUMN id TO frv_id;
ALTER TABLE font_reviews RENAME COLUMN release_id TO frv_release_id;
ALTER TABLE font_reviews RENAME COLUMN purpose TO frv_purpose;
ALTER TABLE font_reviews RENAME COLUMN mode TO frv_mode;
ALTER TABLE font_reviews RENAME COLUMN status TO frv_status;
ALTER TABLE font_reviews RENAME COLUMN manifest_digest TO frv_manifest_digest;
ALTER TABLE font_reviews RENAME COLUMN snapshot TO frv_snapshot;
ALTER TABLE font_reviews RENAME COLUMN renderer TO frv_renderer;
ALTER TABLE font_reviews RENAME COLUMN suite_digest TO frv_suite_digest;
ALTER TABLE font_reviews RENAME COLUMN report TO frv_report;
ALTER TABLE font_reviews RENAME COLUMN report_digest TO frv_report_digest;
ALTER TABLE font_reviews RENAME COLUMN approved_by TO frv_approved_by;
ALTER TABLE font_reviews RENAME COLUMN approved_at TO frv_approved_at;
ALTER TABLE font_reviews RENAME COLUMN created_at TO frv_created_at;
ALTER TABLE font_reviews RENAME COLUMN updated_at TO frv_updated_at;

CREATE OR REPLACE FUNCTION check_font_face() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE asset jsonb; evidence jsonb; asset_kind text;
BEGIN
 SELECT fa_parsed_metadata,fa_format INTO asset,asset_kind FROM font_assets WHERE fa_id=NEW.ff_asset_id;
 SELECT fse_metadata INTO evidence FROM font_source_evidence
   WHERE fse_id=NEW.ff_source_evidence_id AND fse_asset_id=NEW.ff_asset_id;
 IF asset_kind IS DISTINCT FROM 'ttf-static' OR (asset->>'rawWeight')::integer IS DISTINCT FROM NEW.ff_raw_weight
 OR asset->>'style' IS DISTINCT FROM NEW.ff_style OR evidence IS NULL
 OR (evidence->>'sourceWeight')::integer IS DISTINCT FROM NEW.ff_source_weight THEN
  RAISE EXCEPTION 'Face binding differs from immutable asset or source evidence';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION check_font_default() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.ffm_default_release_id IS NOT NULL AND NOT EXISTS(
  SELECT 1 FROM font_releases WHERE frel_id=NEW.ffm_default_release_id AND frel_family_id=NEW.ffm_id
    AND frel_state='active' AND frel_deleted_at IS NULL
 ) THEN RAISE EXCEPTION 'Font default requires an active same-family release'; END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION check_font_default_retirement() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.frel_state<>'active' AND EXISTS(SELECT 1 FROM font_families WHERE ffm_default_release_id=NEW.frel_id) THEN
  RAISE EXCEPTION 'Font default must be replaced or cleared before retirement';
 END IF;
 RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION protect_activated_font() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF TG_TABLE_NAME='font_faces' THEN
  IF EXISTS(SELECT 1 FROM font_releases WHERE frel_id=COALESCE(NEW.ff_release_id,OLD.ff_release_id) AND frel_ever_activated_at IS NOT NULL)
   THEN RAISE EXCEPTION 'Activated font faces are immutable'; END IF;
  IF TG_OP='UPDATE' AND EXISTS(SELECT 1 FROM font_releases WHERE frel_id=OLD.ff_release_id AND frel_ever_activated_at IS NOT NULL)
   THEN RAISE EXCEPTION 'Activated font faces are immutable'; END IF;
 ELSE
  IF OLD.frel_ever_activated_at IS NOT NULL AND (TG_OP='DELETE' OR
   (to_jsonb(NEW)-'frel_state'-'frel_revision'-'frel_updated_at') IS DISTINCT FROM
   (to_jsonb(OLD)-'frel_state'-'frel_revision'-'frel_updated_at'))
   THEN RAISE EXCEPTION 'Activated font content is immutable'; END IF;
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW;
END $$;
