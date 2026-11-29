-- Account and membership relations exist only in the permission trial.
DO $permission_identity$
BEGIN
  IF to_regclass(format('%I.perm_web_accounts',current_schema())) IS NOT NULL THEN
    ALTER TABLE perm_web_accounts RENAME COLUMN login TO pwa_login;
    ALTER TABLE perm_web_accounts RENAME COLUMN salt TO pwa_salt;
    ALTER TABLE perm_web_accounts RENAME COLUMN verifier TO pwa_verifier;
    ALTER TABLE perm_web_accounts RENAME COLUMN key_digest TO pwa_key_digest;
    IF EXISTS (SELECT FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='perm_web_accounts' AND column_name='account_id') THEN
      ALTER TABLE perm_web_accounts RENAME COLUMN account_id TO pwa_account_id;
    END IF;
  END IF;

  IF to_regclass(format('%I.perm_company_spaces',current_schema())) IS NOT NULL THEN
    ALTER TABLE perm_company_spaces RENAME COLUMN company TO pcs_company;
    IF EXISTS (SELECT FROM information_schema.columns
      WHERE table_schema=current_schema() AND table_name='perm_company_spaces' AND column_name='independent_review') THEN
      ALTER TABLE perm_company_spaces RENAME COLUMN independent_review TO pcs_independent_review;
    END IF;
  END IF;

  IF to_regclass(format('%I.perm_company_access',current_schema())) IS NOT NULL THEN
    ALTER VIEW perm_company_access RENAME COLUMN company TO pca_company;
    ALTER VIEW perm_company_access RENAME COLUMN account_id TO pca_account_id;
    ALTER VIEW perm_company_access RENAME COLUMN invitation_id TO pca_invitation_id;
    ALTER VIEW perm_company_access RENAME COLUMN invited_by TO pca_invited_by;
    ALTER VIEW perm_company_access RENAME COLUMN accepted_at TO pca_accepted_at;
    ALTER VIEW perm_company_access RENAME COLUMN can_invite TO pca_can_invite;
  END IF;

  IF to_regclass(format('%I.perm_workspace_action_sources',current_schema())) IS NOT NULL THEN
    ALTER VIEW perm_workspace_action_sources RENAME COLUMN key_digest TO pwas_key_digest;
    ALTER VIEW perm_workspace_action_sources RENAME COLUMN company TO pwas_company;
    ALTER VIEW perm_workspace_action_sources RENAME COLUMN kind TO pwas_kind;
    ALTER VIEW perm_workspace_action_sources RENAME COLUMN issuer TO pwas_issuer;
    ALTER VIEW perm_workspace_action_sources RENAME COLUMN tag TO pwas_tag;
    ALTER VIEW perm_workspace_action_sources RENAME COLUMN action TO pwas_action;
  END IF;

  IF to_regprocedure(format('%I.register_company_workspace()',current_schema())) IS NOT NULL THEN
    EXECUTE $definition$
      CREATE OR REPLACE FUNCTION register_company_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
      BEGIN
        IF NEW.pcs_company LIKE 'personal:%' THEN RAISE EXCEPTION 'Reserved personal workspace'; END IF;
        INSERT INTO workspaces(ws_legacy_workspace_key,ws_kind,ws_display_name)
          VALUES(NEW.pcs_company,'company',NEW.pcs_company)
          ON CONFLICT(ws_legacy_workspace_key) DO NOTHING;
        RETURN NEW;
      END $body$
    $definition$;
  END IF;

  IF to_regprocedure(format('%I.register_personal_workspace()',current_schema())) IS NOT NULL THEN
    EXECUTE $definition$
      CREATE OR REPLACE FUNCTION register_personal_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
      DECLARE ws text:='personal:'||NEW.pwa_account_id;
      BEGIN
        INSERT INTO workspaces(ws_legacy_workspace_key,ws_kind,ws_personal_account_id,ws_display_name)
          VALUES(ws,'personal',NEW.pwa_account_id,NEW.pwa_login);
        INSERT INTO workspace_members(wm_legacy_workspace_key,wm_account_id,wm_invited_by,wm_accepted_at)
          VALUES(ws,NEW.pwa_account_id,NEW.pwa_account_id,now());
        RETURN NEW;
      END $body$
    $definition$;
  END IF;

  IF to_regprocedure(format('%I.perm_writer(text)',current_schema())) IS NOT NULL THEN
    EXECUTE $definition$
      CREATE OR REPLACE FUNCTION perm_writer(p text) RETURNS SETOF uuid LANGUAGE sql STABLE AS $body$
        SELECT w.pwa_account_id FROM perm_web_accounts w JOIN perm_company_spaces s
          ON p IN ('company:'||s.pcs_company||':'||w.pwa_account_id::text,
                   'company:'||s.pcs_company||':'||w.pwa_key_digest)
      $body$
    $definition$;
  END IF;

  IF to_regprocedure(format('%I.perm_review_blocked(text,integer,uuid)',current_schema())) IS NOT NULL THEN
    EXECUTE $definition$
      CREATE OR REPLACE FUNCTION perm_review_blocked(doc text, rev integer, actor uuid)
      RETURNS boolean LANGUAGE sql STABLE AS $body$
        SELECT EXISTS (
          SELECT FROM perm_owners o JOIN perm_company_spaces s ON s.pcs_company=o.po_customer
          JOIN perm_draft_contributors c ON c.pdc_template_id=o.po_template_id
          WHERE o.po_template_id=doc AND s.pcs_independent_review AND c.pdc_account_id=actor AND c.pdc_revision<=rev
            AND c.pdc_revision>COALESCE((
              SELECT max(b.ppb_revision) FROM perm_publication_boundaries b
              WHERE b.ppb_template_id=doc AND b.ppb_revision<rev
            ),0)
        )
      $body$
    $definition$;
  END IF;
END $permission_identity$;
