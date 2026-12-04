// Stable repository row names used by font lifecycle and export callers.
const fontAssetsColumns = `
  fa_id AS id, fa_sha256 AS sha256, fa_byte_length AS byte_length,
  fa_format AS format, fa_storage_key AS storage_key, fa_parsed_metadata AS parsed_metadata,
  fa_created_at AS created_at
`;

export const fontAssetsRead = `(SELECT ${fontAssetsColumns} FROM font_assets)`;

const fontFacesColumns = `
  ff_id AS id, ff_release_id AS release_id, ff_asset_id AS asset_id,
  ff_source_evidence_id AS source_evidence_id, ff_raw_weight AS raw_weight, ff_source_weight AS source_weight,
  ff_approved_weight AS approved_weight, ff_style AS style, ff_created_at AS created_at,
  ff_conflict_resolution AS conflict_resolution
`;

export const fontFacesRead = `(SELECT ${fontFacesColumns} FROM font_faces)`;

const fontFamiliesColumns = `
  ffm_id AS id, ffm_display_name AS display_name, ffm_internal_names AS internal_names,
  ffm_source_identity AS source_identity, ffm_revision AS revision, ffm_default_release_id AS default_release_id,
  ffm_created_at AS created_at, ffm_updated_at AS updated_at
`;

export const fontFamiliesRead = `(SELECT ${fontFamiliesColumns} FROM font_families)`;

export const fontReleasesColumns = `
  frel_id AS id, frel_family_id AS family_id, frel_version AS version,
  frel_state AS state, frel_revision AS revision, frel_manifest_digest AS manifest_digest,
  frel_language_scope AS language_scope, frel_issues AS issues, frel_ever_activated_at AS ever_activated_at,
  frel_created_at AS created_at, frel_updated_at AS updated_at, frel_deleted_at AS deleted_at
`;

export const fontReleasesRead = `(SELECT ${fontReleasesColumns} FROM font_releases)`;

const fontReviewsColumns = `
  frv_id AS id, frv_release_id AS release_id, frv_purpose AS purpose,
  frv_mode AS mode, frv_status AS status, frv_manifest_digest AS manifest_digest,
  frv_snapshot AS snapshot, frv_renderer AS renderer, frv_suite_digest AS suite_digest,
  frv_report AS report, frv_report_digest AS report_digest, frv_approved_by AS approved_by,
  frv_approved_at AS approved_at, frv_created_at AS created_at, frv_updated_at AS updated_at
`;

export const fontReviewsRead = `(SELECT ${fontReviewsColumns} FROM font_reviews)`;
