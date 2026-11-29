DO $upgrade$
BEGIN
  IF to_regclass(format('%I.workspace_members',current_schema())) IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE workspace_members RENAME COLUMN legacy_workspace_key TO wm_legacy_workspace_key;
  ALTER TABLE workspace_members RENAME COLUMN account_id TO wm_account_id;
  ALTER TABLE workspace_members RENAME COLUMN invitation_id TO wm_invitation_id;
  ALTER TABLE workspace_members RENAME COLUMN invited_by TO wm_invited_by;
  ALTER TABLE workspace_members RENAME COLUMN accepted_at TO wm_accepted_at;
  ALTER TABLE workspace_members RENAME COLUMN can_invite TO wm_can_invite;
  ALTER TABLE workspace_members RENAME COLUMN workspace_id TO wm_workspace_id;

  -- The permission view keeps its existing public aliases and column dependencies.
  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION register_personal_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
    DECLARE ws text:='personal:'||NEW.account_id;
    BEGIN
      INSERT INTO workspaces(ws_legacy_workspace_key,ws_kind,ws_personal_account_id,ws_display_name)
        VALUES(ws,'personal',NEW.account_id,NEW.login);
      INSERT INTO workspace_members(wm_legacy_workspace_key,wm_account_id,wm_invited_by,wm_accepted_at)
        VALUES(ws,NEW.account_id,NEW.account_id,now());
      RETURN NEW;
    END $body$
  $definition$;

  EXECUTE $definition$
    CREATE FUNCTION bind_workspace_member_uuid() RETURNS trigger LANGUAGE plpgsql AS $body$
    DECLARE canonical uuid;
    BEGIN
      IF NEW.wm_legacy_workspace_key IS NULL THEN
        IF NEW.wm_workspace_id IS NULL THEN
          RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502';
        END IF;
        SELECT ws_legacy_workspace_key INTO STRICT NEW.wm_legacy_workspace_key
        FROM workspaces WHERE ws_id=NEW.wm_workspace_id;
        RETURN NEW;
      END IF;

      SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.wm_legacy_workspace_key;
      IF NEW.wm_workspace_id IS NOT NULL AND NEW.wm_workspace_id<>canonical THEN
        RAISE EXCEPTION 'Workspace mismatch';
      END IF;
      NEW.wm_workspace_id=canonical;
      RETURN NEW;
    END $body$
  $definition$;

  CREATE OR REPLACE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON workspace_members
    FOR EACH ROW EXECUTE FUNCTION bind_workspace_member_uuid();
END $upgrade$;

DO $upgrade$
BEGIN
 IF to_regclass(format('%I.perm_draft_reviews',current_schema())) IS NOT NULL THEN
  ALTER TABLE perm_draft_reviews RENAME COLUMN template_id TO pdr_template_id;
  ALTER TABLE perm_draft_reviews RENAME COLUMN revision TO pdr_revision;
  ALTER TABLE perm_draft_reviews RENAME COLUMN reviewer TO pdr_reviewer;
  ALTER TABLE perm_draft_reviews RENAME COLUMN reviewed_at TO pdr_reviewed_at;
 END IF;

 IF to_regclass(format('%I.perm_draft_contributors',current_schema())) IS NULL THEN
  RETURN;
 END IF;

 ALTER TABLE perm_draft_contributors RENAME COLUMN template_id TO pdc_template_id;
 ALTER TABLE perm_draft_contributors RENAME COLUMN revision TO pdc_revision;
 ALTER TABLE perm_draft_contributors RENAME COLUMN account_id TO pdc_account_id;
 ALTER TABLE perm_publication_boundaries RENAME COLUMN template_id TO ppb_template_id;
 ALTER TABLE perm_publication_boundaries RENAME COLUMN revision TO ppb_revision;

 EXECUTE $definition$
  CREATE OR REPLACE FUNCTION perm_capture_writer() RETURNS trigger LANGUAGE plpgsql AS $body$
  BEGIN
   INSERT INTO perm_draft_contributors(pdc_template_id,pdc_revision,pdc_account_id)
     SELECT NEW.template_id,NEW.revision,perm_writer(NEW.principal)
     ON CONFLICT DO NOTHING;
   RETURN NEW;
  END $body$
 $definition$;
 EXECUTE $definition$
  CREATE OR REPLACE FUNCTION perm_review_blocked(doc text, rev integer, actor uuid)
  RETURNS boolean LANGUAGE sql STABLE AS $body$
   SELECT EXISTS (
    SELECT FROM perm_owners o JOIN perm_company_spaces s ON s.company=o.customer
    JOIN perm_draft_contributors c ON c.pdc_template_id=o.template_id
    WHERE o.template_id=doc AND s.independent_review AND c.pdc_account_id=actor AND c.pdc_revision<=rev
      AND c.pdc_revision>COALESCE((
       SELECT max(b.ppb_revision) FROM perm_publication_boundaries b
       WHERE b.ppb_template_id=doc AND b.ppb_revision<rev
      ),0)
   )
  $body$
 $definition$;
END $upgrade$;


-- Permission auditing is installed only on workspace-enabled trial databases.
DO $audit_columns$
BEGIN
  IF to_regclass(format('%I.permission_audit_events',current_schema())) IS NOT NULL THEN
    ALTER TABLE permission_audit_events RENAME COLUMN id TO pae_id;
    ALTER TABLE permission_audit_events RENAME COLUMN company TO pae_company;
    ALTER TABLE permission_audit_events RENAME COLUMN changed_at TO pae_changed_at;
    ALTER TABLE permission_audit_events RENAME COLUMN actor_id TO pae_actor_id;
    ALTER TABLE permission_audit_events RENAME COLUMN actor_name TO pae_actor_name;
    ALTER TABLE permission_audit_events RENAME COLUMN action TO pae_action;
    ALTER TABLE permission_audit_events RENAME COLUMN subject TO pae_subject;
    ALTER TABLE permission_audit_events RENAME COLUMN before_rows TO pae_before_rows;
    ALTER TABLE permission_audit_events RENAME COLUMN after_rows TO pae_after_rows;
    ALTER TABLE permission_audit_events RENAME COLUMN member_names TO pae_member_names;
    ALTER TABLE permission_audit_events RENAME COLUMN document_ids TO pae_document_ids;
  END IF;
  IF to_regclass(format('%I.permission_audit_facts',current_schema())) IS NOT NULL THEN
    ALTER VIEW permission_audit_facts RENAME COLUMN company TO paf_company;
    ALTER VIEW permission_audit_facts RENAME COLUMN kind TO paf_kind;
    ALTER VIEW permission_audit_facts RENAME COLUMN issuer TO paf_issuer;
    ALTER VIEW permission_audit_facts RENAME COLUMN tag TO paf_tag;
    ALTER VIEW permission_audit_facts RENAME COLUMN login TO paf_login;
    ALTER VIEW permission_audit_facts RENAME COLUMN account_id TO paf_account_id;
    ALTER VIEW permission_audit_facts RENAME COLUMN document_id TO paf_document_id;
    ALTER VIEW permission_audit_facts RENAME COLUMN document_name TO paf_document_name;
    ALTER VIEW permission_audit_facts RENAME COLUMN capability TO paf_capability;
    ALTER VIEW permission_audit_facts RENAME COLUMN value TO paf_value;
  END IF;
END $audit_columns$;
