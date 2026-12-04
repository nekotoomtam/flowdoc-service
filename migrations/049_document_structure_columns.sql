ALTER TABLE format_versions RENAME COLUMN id TO fmv_id;
ALTER TABLE format_versions RENAME COLUMN template_version_id TO fmv_template_version_id;
ALTER TABLE format_versions RENAME COLUMN source_format_id TO fmv_source_format_id;
ALTER TABLE format_versions RENAME COLUMN key TO fmv_key;
ALTER TABLE format_versions RENAME COLUMN position TO fmv_position;
ALTER TABLE format_versions RENAME COLUMN payload TO fmv_payload;
ALTER TABLE format_versions RENAME COLUMN created_at TO fmv_created_at;
ALTER TABLE format_versions RENAME COLUMN owner_area_variable_version_id TO fmv_owner_area_variable_version_id;
ALTER TABLE format_versions RENAME COLUMN source_definition_id TO fmv_source_definition_id;
ALTER TABLE format_versions RENAME COLUMN section_version_id TO fmv_section_version_id;
ALTER TABLE formats RENAME COLUMN id TO fm_id;
ALTER TABLE formats RENAME COLUMN template_id TO fm_template_id;
ALTER TABLE formats RENAME COLUMN key TO fm_key;
ALTER TABLE formats RENAME COLUMN position TO fm_position;
ALTER TABLE formats RENAME COLUMN payload TO fm_payload;
ALTER TABLE formats RENAME COLUMN created_at TO fm_created_at;
ALTER TABLE formats RENAME COLUMN updated_at TO fm_updated_at;
ALTER TABLE formats RENAME COLUMN owner_area_variable_id TO fm_owner_area_variable_id;
ALTER TABLE formats RENAME COLUMN source_definition_id TO fm_source_definition_id;
ALTER TABLE formats RENAME COLUMN section_id TO fm_section_id;
ALTER TABLE section_versions RENAME COLUMN id TO sv_id;
ALTER TABLE section_versions RENAME COLUMN template_version_id TO sv_template_version_id;
ALTER TABLE section_versions RENAME COLUMN source_section_id TO sv_source_section_id;
ALTER TABLE section_versions RENAME COLUMN source_definition_id TO sv_source_definition_id;
ALTER TABLE section_versions RENAME COLUMN key TO sv_key;
ALTER TABLE section_versions RENAME COLUMN label TO sv_label;
ALTER TABLE section_versions RENAME COLUMN position TO sv_position;
ALTER TABLE section_versions RENAME COLUMN payload TO sv_payload;
ALTER TABLE section_versions RENAME COLUMN created_at TO sv_created_at;
ALTER TABLE sections RENAME COLUMN id TO sec_id;
ALTER TABLE sections RENAME COLUMN template_id TO sec_template_id;
ALTER TABLE sections RENAME COLUMN source_definition_id TO sec_source_definition_id;
ALTER TABLE sections RENAME COLUMN key TO sec_key;
ALTER TABLE sections RENAME COLUMN label TO sec_label;
ALTER TABLE sections RENAME COLUMN position TO sec_position;
ALTER TABLE sections RENAME COLUMN payload TO sec_payload;
ALTER TABLE sections RENAME COLUMN created_at TO sec_created_at;
ALTER TABLE sections RENAME COLUMN updated_at TO sec_updated_at;
ALTER TABLE variable_schema_versions RENAME COLUMN id TO vsv_id;
ALTER TABLE variable_schema_versions RENAME COLUMN template_version_id TO vsv_template_version_id;
ALTER TABLE variable_schema_versions RENAME COLUMN source_schema_id TO vsv_source_schema_id;
ALTER TABLE variable_schema_versions RENAME COLUMN format_version_id TO vsv_format_version_id;
ALTER TABLE variable_schema_versions RENAME COLUMN created_at TO vsv_created_at;
ALTER TABLE variable_schema_versions RENAME COLUMN scope TO vsv_scope;
ALTER TABLE variable_schema_versions RENAME COLUMN section_version_id TO vsv_section_version_id;
ALTER TABLE variable_schemas RENAME COLUMN id TO vs_id;
ALTER TABLE variable_schemas RENAME COLUMN template_id TO vs_template_id;
ALTER TABLE variable_schemas RENAME COLUMN format_id TO vs_format_id;
ALTER TABLE variable_schemas RENAME COLUMN created_at TO vs_created_at;
ALTER TABLE variable_schemas RENAME COLUMN updated_at TO vs_updated_at;
ALTER TABLE variable_schemas RENAME COLUMN scope TO vs_scope;
ALTER TABLE variable_schemas RENAME COLUMN section_id TO vs_section_id;
ALTER TABLE variable_types RENAME COLUMN id TO vt_id;
ALTER TABLE variable_types RENAME COLUMN code TO vt_code;
ALTER TABLE variable_types RENAME COLUMN name TO vt_name;
ALTER TABLE variable_types RENAME COLUMN created_at TO vt_created_at;
ALTER TABLE variable_types RENAME COLUMN updated_at TO vt_updated_at;
ALTER TABLE variable_versions RENAME COLUMN id TO vv_id;
ALTER TABLE variable_versions RENAME COLUMN schema_version_id TO vv_schema_version_id;
ALTER TABLE variable_versions RENAME COLUMN source_variable_id TO vv_source_variable_id;
ALTER TABLE variable_versions RENAME COLUMN parent_version_id TO vv_parent_version_id;
ALTER TABLE variable_versions RENAME COLUMN key TO vv_key;
ALTER TABLE variable_versions RENAME COLUMN type_id TO vv_type_id;
ALTER TABLE variable_versions RENAME COLUMN position TO vv_position;
ALTER TABLE variable_versions RENAME COLUMN payload TO vv_payload;
ALTER TABLE variable_versions RENAME COLUMN created_at TO vv_created_at;
ALTER TABLE variables RENAME COLUMN id TO var_id;
ALTER TABLE variables RENAME COLUMN schema_id TO var_schema_id;
ALTER TABLE variables RENAME COLUMN parent_id TO var_parent_id;
ALTER TABLE variables RENAME COLUMN key TO var_key;
ALTER TABLE variables RENAME COLUMN type_id TO var_type_id;
ALTER TABLE variables RENAME COLUMN position TO var_position;
ALTER TABLE variables RENAME COLUMN payload TO var_payload;
ALTER TABLE variables RENAME COLUMN created_at TO var_created_at;
ALTER TABLE variables RENAME COLUMN updated_at TO var_updated_at;

CREATE OR REPLACE FUNCTION check_area_current_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE changed_id uuid;
BEGIN
 changed_id:=(to_jsonb(NEW)->>CASE TG_TABLE_NAME WHEN 'formats' THEN 'fm_id' WHEN 'variables' THEN 'var_id' ELSE 'vs_id' END)::uuid;
 IF EXISTS(SELECT 1 FROM formats f LEFT JOIN variables v ON v.var_id=f.fm_owner_area_variable_id
 LEFT JOIN variable_schemas s ON s.vs_id=v.var_schema_id LEFT JOIN formats host ON host.fm_id=s.vs_format_id
 WHERE f.fm_owner_area_variable_id IS NOT NULL AND
 ((TG_TABLE_NAME='formats' AND f.fm_id=changed_id) OR (TG_TABLE_NAME='variables' AND v.var_id=changed_id) OR (TG_TABLE_NAME='variable_schemas' AND s.vs_id=changed_id))
 AND (v.var_id IS NULL OR v.var_type_id<>110006 OR s.vs_template_id IS DISTINCT FROM f.fm_template_id OR host.fm_owner_area_variable_id IS NOT NULL))
 THEN RAISE EXCEPTION 'Invalid area ownership' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION check_area_version_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE changed_id uuid;
BEGIN
 changed_id:=(to_jsonb(NEW)->>CASE TG_TABLE_NAME WHEN 'format_versions' THEN 'fmv_id' WHEN 'variable_versions' THEN 'vv_id' ELSE 'vsv_id' END)::uuid;
 IF EXISTS(SELECT 1 FROM format_versions f LEFT JOIN variable_versions v ON v.vv_id=f.fmv_owner_area_variable_version_id
 LEFT JOIN variable_schema_versions s ON s.vsv_id=v.vv_schema_version_id LEFT JOIN format_versions host ON host.fmv_id=s.vsv_format_version_id
 WHERE f.fmv_owner_area_variable_version_id IS NOT NULL AND
 ((TG_TABLE_NAME='format_versions' AND f.fmv_id=changed_id) OR (TG_TABLE_NAME='variable_versions' AND v.vv_id=changed_id) OR (TG_TABLE_NAME='variable_schema_versions' AND s.vsv_id=changed_id))
 AND (v.vv_id IS NULL OR v.vv_type_id<>110006 OR s.vsv_template_version_id IS DISTINCT FROM f.fmv_template_version_id OR host.fmv_owner_area_variable_version_id IS NOT NULL))
 THEN RAISE EXCEPTION 'Invalid area ownership' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION check_section_current_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id text; modern boolean;
BEGIN
 IF TG_TABLE_NAME='variables' THEN
   SELECT vs_template_id INTO owner_id FROM variable_schemas WHERE vs_id=NEW.var_schema_id;
 ELSIF TG_TABLE_NAME='template_current' THEN owner_id:=NEW.template_id;
 ELSIF TG_TABLE_NAME='formats' THEN owner_id:=NEW.fm_template_id;
 ELSE owner_id:=NEW.vs_template_id; END IF;
 SELECT COALESCE((payload->>'nodeModelVersion')::integer,0) IN (15,16,17,18,19,20) INTO modern
 FROM template_current WHERE template_id=owner_id;
 IF EXISTS(SELECT 1 FROM variable_schemas s LEFT JOIN formats f ON f.fm_id=s.vs_format_id WHERE s.vs_template_id=owner_id AND
 ((s.vs_format_id IS NOT NULL AND s.vs_section_id IS DISTINCT FROM f.fm_section_id) OR
 (modern AND s.vs_scope IN ('section','header','footer') AND s.vs_section_id IS NULL) OR
 (NOT modern AND (s.vs_section_id IS NOT NULL OR s.vs_scope='section')))) OR
 EXISTS(SELECT 1 FROM formats f LEFT JOIN variables v ON v.var_id=f.fm_owner_area_variable_id LEFT JOIN variable_schemas s ON s.vs_id=v.var_schema_id WHERE f.fm_template_id=owner_id AND
 ((f.fm_owner_area_variable_id IS NOT NULL AND f.fm_section_id IS DISTINCT FROM s.vs_section_id) OR (modern AND f.fm_owner_area_variable_id IS NULL AND f.fm_section_id IS NULL) OR (NOT modern AND f.fm_section_id IS NOT NULL)))
 THEN RAISE EXCEPTION 'Invalid section ownership' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION check_section_version_owner() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE owner_id uuid; modern boolean;
BEGIN
 IF TG_TABLE_NAME='variable_versions' THEN
   SELECT vsv_template_version_id INTO owner_id FROM variable_schema_versions WHERE vsv_id=NEW.vv_schema_version_id;
 ELSIF TG_TABLE_NAME='template_snapshots' THEN owner_id:=NEW.version_id;
 ELSIF TG_TABLE_NAME='format_versions' THEN owner_id:=NEW.fmv_template_version_id;
 ELSE owner_id:=NEW.vsv_template_version_id; END IF;
 SELECT COALESCE((payload->>'nodeModelVersion')::integer,0) IN (15,16,17,18,19,20) INTO modern
 FROM template_snapshots WHERE version_id=owner_id;
 IF EXISTS(SELECT 1 FROM variable_schema_versions s LEFT JOIN format_versions f ON f.fmv_id=s.vsv_format_version_id WHERE s.vsv_template_version_id=owner_id AND
 ((s.vsv_format_version_id IS NOT NULL AND s.vsv_section_version_id IS DISTINCT FROM f.fmv_section_version_id) OR
 (modern AND s.vsv_scope IN ('section','header','footer') AND s.vsv_section_version_id IS NULL) OR
 (NOT modern AND (s.vsv_section_version_id IS NOT NULL OR s.vsv_scope='section')))) OR
 EXISTS(SELECT 1 FROM format_versions f LEFT JOIN variable_versions v ON v.vv_id=f.fmv_owner_area_variable_version_id LEFT JOIN variable_schema_versions s ON s.vsv_id=v.vv_schema_version_id WHERE f.fmv_template_version_id=owner_id AND
 ((f.fmv_owner_area_variable_version_id IS NOT NULL AND f.fmv_section_version_id IS DISTINCT FROM s.vsv_section_version_id) OR (modern AND f.fmv_owner_area_variable_version_id IS NULL AND f.fmv_section_version_id IS NULL) OR (NOT modern AND f.fmv_section_version_id IS NOT NULL)))
 THEN RAISE EXCEPTION 'Invalid section ownership' USING ERRCODE='23514'; END IF;
 RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION protect_type_code() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.vt_id IS DISTINCT FROM OLD.vt_id OR NEW.vt_code IS DISTINCT FROM OLD.vt_code THEN
   RAISE EXCEPTION 'Master meaning is immutable' USING ERRCODE='55000';
 END IF;
 RETURN NEW;
END $$;
