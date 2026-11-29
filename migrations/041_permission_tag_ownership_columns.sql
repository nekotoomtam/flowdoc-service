DO $upgrade$
DECLARE col record; target regclass;
BEGIN
 -- Historical permission labs provide only the original tag and owner columns.
 FOR col IN SELECT * FROM (VALUES
   ('perm_tags','provider','pt_provider'),
   ('perm_tags','tag','pt_tag'),
   ('perm_tags','public_id','pt_public_id'),
   ('perm_tags','workspace_id','pt_workspace_id'),
   ('perm_company_member_tags','company','pcmt_company'),
   ('perm_company_member_tags','account_id','pcmt_account_id'),
   ('perm_company_member_tags','tag','pcmt_tag'),
   ('perm_company_tag_managers','company','pctm_company'),
   ('perm_company_tag_managers','account_id','pctm_account_id'),
   ('perm_company_tag_managers','tag','pctm_tag'),
   ('perm_company_owners','company','pco_company'),
   ('perm_company_owners','account_id','pco_account_id'),
   ('perm_owners','template_id','po_template_id'),
   ('perm_owners','customer','po_customer'),
   ('perm_owners','trashed_at','po_trashed_at'),
   ('perm_owners','trashed_by','po_trashed_by'),
   ('perm_owners','review_required','po_review_required'),
   ('perm_owners','workspace_id','po_workspace_id')
 ) AS names(relation_name,old_name,new_name)
 LOOP
  target:=to_regclass(format('%I.%I',current_schema(),col.relation_name));
  IF target IS NOT NULL AND EXISTS (
   SELECT FROM pg_attribute WHERE attrelid=target AND attname=col.old_name AND attnum>0 AND NOT attisdropped
  ) THEN
   EXECUTE format('ALTER TABLE %s RENAME COLUMN %I TO %I',target,col.old_name,col.new_name);
  END IF;
 END LOOP;

 IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid=to_regclass(format('%I.perm_tags',current_schema()))
            AND tgname='zz_workspace_uuid' AND NOT tgisinternal) THEN
  EXECUTE $definition$
   CREATE OR REPLACE FUNCTION bind_perm_tags_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
   DECLARE canonical uuid;
   BEGIN
    IF NEW.pt_provider IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
    SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.pt_provider;
    IF NEW.pt_workspace_id IS NOT NULL AND NEW.pt_workspace_id<>canonical THEN
     RAISE EXCEPTION 'Workspace mismatch';
    END IF;
    NEW.pt_workspace_id=canonical;
    RETURN NEW;
   END $body$
  $definition$;
  CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON perm_tags
   FOR EACH ROW EXECUTE FUNCTION bind_perm_tags_workspace();
 END IF;

 IF EXISTS (SELECT FROM pg_trigger WHERE tgrelid=to_regclass(format('%I.perm_owners',current_schema()))
            AND tgname='zz_workspace_uuid' AND NOT tgisinternal) THEN
  EXECUTE $definition$
   CREATE OR REPLACE FUNCTION bind_perm_owners_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
   DECLARE canonical uuid;
   BEGIN
    IF NEW.po_customer IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
    SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.po_customer;
    IF NEW.po_workspace_id IS NOT NULL AND NEW.po_workspace_id<>canonical THEN
     RAISE EXCEPTION 'Workspace mismatch';
    END IF;
    NEW.po_workspace_id=canonical;
    RETURN NEW;
   END $body$
  $definition$;
  CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON perm_owners
   FOR EACH ROW EXECUTE FUNCTION bind_perm_owners_workspace();
 END IF;

 IF to_regprocedure(format('%I.perm_review_blocked(text,integer,uuid)',current_schema())) IS NOT NULL THEN
  EXECUTE $definition$
   CREATE OR REPLACE FUNCTION perm_review_blocked(doc text, rev integer, actor uuid)
   RETURNS boolean LANGUAGE sql STABLE AS $body$
    SELECT EXISTS (
     SELECT FROM perm_owners o JOIN perm_company_spaces s ON s.company=o.po_customer
     JOIN perm_draft_contributors c ON c.pdc_template_id=o.po_template_id
     WHERE o.po_template_id=doc AND s.independent_review AND c.pdc_account_id=actor AND c.pdc_revision<=rev
       AND c.pdc_revision>COALESCE((
        SELECT max(b.ppb_revision) FROM perm_publication_boundaries b
        WHERE b.ppb_template_id=doc AND b.ppb_revision<rev
       ),0)
    )
   $body$
  $definition$;
 END IF;
END $upgrade$;
