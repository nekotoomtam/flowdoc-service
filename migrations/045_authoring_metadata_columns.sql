ALTER TABLE authoring_templates RENAME COLUMN template_id TO at_template_id;
ALTER TABLE authoring_templates RENAME COLUMN principal TO at_principal;
ALTER TABLE authoring_templates RENAME COLUMN created_at TO at_created_at;
ALTER TABLE authoring_receipts RENAME COLUMN principal TO ar_principal;
ALTER TABLE authoring_receipts RENAME COLUMN operation TO ar_operation;
ALTER TABLE authoring_receipts RENAME COLUMN target TO ar_target;
ALTER TABLE authoring_receipts RENAME COLUMN request_key TO ar_request_key;
ALTER TABLE authoring_receipts RENAME COLUMN digest TO ar_digest;
ALTER TABLE authoring_receipts RENAME COLUMN result TO ar_result;
ALTER TABLE authoring_receipts RENAME COLUMN created_at TO ar_created_at;
ALTER TABLE authoring_audit RENAME COLUMN id TO aa_id;
ALTER TABLE authoring_audit RENAME COLUMN template_id TO aa_template_id;
ALTER TABLE authoring_audit RENAME COLUMN principal TO aa_principal;
ALTER TABLE authoring_audit RENAME COLUMN revision TO aa_revision;
ALTER TABLE authoring_audit RENAME COLUMN operation TO aa_operation;
ALTER TABLE authoring_audit RENAME COLUMN summary TO aa_summary;
ALTER TABLE authoring_audit RENAME COLUMN created_at TO aa_created_at;

DO $upgrade$
DECLARE target record; relation regclass; bind_authoring boolean := false;
BEGIN
 FOR target IN SELECT * FROM (VALUES
   ('authoring_templates','at'),
   ('authoring_receipts','ar'),
   ('authoring_audit','aa')
 ) AS names(table_name,prefix)
 LOOP
  relation := to_regclass(format('%I.%I',current_schema(),target.table_name));
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid=relation AND attname='legacy_workspace_key' AND NOT attisdropped) THEN
   EXECUTE format('ALTER TABLE %s RENAME COLUMN legacy_workspace_key TO %I',relation,target.prefix||'_legacy_workspace_key');
  END IF;
  IF EXISTS (SELECT FROM pg_attribute WHERE attrelid=relation AND attname='workspace_id' AND NOT attisdropped) THEN
   EXECUTE format('ALTER TABLE %s RENAME COLUMN workspace_id TO %I',relation,target.prefix||'_workspace_id');
  END IF;

  IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid=relation AND tgname='zz_workspace_uuid' AND NOT tgisinternal) THEN
   IF NOT bind_authoring THEN
    EXECUTE $definition$
     CREATE FUNCTION bind_authoring_workspace_uuid() RETURNS trigger LANGUAGE plpgsql AS $body$
     DECLARE workspace_key text; canonical uuid; claimed uuid;
     BEGIN
      workspace_key:=workspace_for_principal(to_jsonb(NEW)->>TG_ARGV[0]);
      IF workspace_key IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
      SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=workspace_key;
      claimed:=(to_jsonb(NEW)->>TG_ARGV[1])::uuid;
      IF claimed IS NOT NULL AND claimed<>canonical THEN RAISE EXCEPTION 'Workspace mismatch'; END IF;
      NEW:=jsonb_populate_record(NEW,jsonb_build_object(TG_ARGV[1],canonical));
      RETURN NEW;
     END $body$
    $definition$;
    bind_authoring:=true;
   END IF;
   EXECUTE format(
    'CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON %s
     FOR EACH ROW EXECUTE FUNCTION bind_authoring_workspace_uuid(%L,%L)',
     relation,target.prefix||'_principal',target.prefix||'_workspace_id');
  END IF;
 END LOOP;

 IF to_regprocedure(format('%I.perm_capture_writer()',current_schema())) IS NOT NULL THEN
  EXECUTE $definition$
   CREATE OR REPLACE FUNCTION perm_capture_writer() RETURNS trigger LANGUAGE plpgsql AS $body$
   BEGIN
    INSERT INTO perm_draft_contributors(pdc_template_id,pdc_revision,pdc_account_id)
     SELECT NEW.aa_template_id,NEW.aa_revision,perm_writer(NEW.aa_principal)
     ON CONFLICT DO NOTHING;
    RETURN NEW;
   END $body$
  $definition$;
 END IF;
END $upgrade$;
