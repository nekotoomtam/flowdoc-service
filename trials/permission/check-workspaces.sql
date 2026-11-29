-- Reusable checks on a migrated trial; every fixture rolls back.
BEGIN;
DO $$
DECLARE member_id uuid; private_ws text; personal_id uuid; company_id uuid; new_member_id uuid; probe text:=gen_random_uuid()::text; new_key text:=replace(probe,'-','')||replace(probe,'-','');
BEGIN
  SELECT pwa_account_id INTO STRICT member_id FROM perm_web_accounts WHERE pwa_login='May';
  private_ws='personal:'||member_id;
  SELECT ws_id INTO STRICT personal_id FROM workspaces WHERE ws_personal_account_id=member_id;
  IF NOT EXISTS(SELECT FROM workspace_members WHERE wm_workspace_id=personal_id AND wm_account_id=member_id AND wm_accepted_at IS NOT NULL) THEN RAISE EXCEPTION 'Missing personal membership'; END IF;
  IF EXISTS(SELECT FROM perm_company_access WHERE pca_company=private_ws) THEN RAISE EXCEPTION 'Personal listed as company'; END IF;
  INSERT INTO perm_company_spaces(pcs_company) VALUES(probe);
  SELECT ws_id INTO STRICT company_id FROM workspaces WHERE ws_legacy_workspace_key=probe;
  INSERT INTO perm_company_access(pca_company,pca_account_id,pca_invited_by) VALUES(probe,member_id,member_id)
    ON CONFLICT(pca_company,pca_account_id) DO NOTHING;
  IF NOT EXISTS(SELECT FROM workspace_members WHERE wm_workspace_id=company_id AND wm_account_id=member_id AND wm_accepted_at IS NULL) THEN RAISE EXCEPTION 'Missing invitation'; END IF;
  UPDATE perm_company_access SET pca_accepted_at=now() WHERE pca_company=probe AND pca_account_id=member_id;
  IF NOT EXISTS(SELECT FROM workspace_members WHERE wm_workspace_id=company_id AND wm_account_id=member_id AND wm_accepted_at IS NOT NULL) THEN RAISE EXCEPTION 'Acceptance lost'; END IF;
  INSERT INTO perm_keys(pk_digest,pk_actor,pk_provider,pk_customer,pk_allow_edit)
    SELECT new_key,k.pk_actor,k.pk_provider,k.pk_customer,false
    FROM perm_keys k JOIN perm_web_accounts a ON a.pwa_key_digest=k.pk_digest WHERE a.pwa_account_id=member_id;
  INSERT INTO perm_web_accounts(pwa_login,pwa_salt,pwa_verifier,pwa_key_digest) VALUES(probe,'fixture',decode('00','hex'),new_key)
    RETURNING pwa_account_id INTO STRICT new_member_id;
  IF NOT EXISTS(
    SELECT FROM workspace_members m JOIN workspaces w ON w.ws_id=m.wm_workspace_id
    WHERE m.wm_account_id=new_member_id AND w.ws_personal_account_id=new_member_id
      AND m.wm_invited_by=new_member_id AND m.wm_accepted_at IS NOT NULL AND NOT m.wm_can_invite
  ) THEN RAISE EXCEPTION 'New account has no accepted personal membership'; END IF;
  INSERT INTO workspace_members(wm_workspace_id,wm_account_id,wm_invited_by)
    VALUES(company_id,new_member_id,member_id);
  IF NOT EXISTS(
    SELECT FROM perm_company_access WHERE pca_company=probe AND pca_account_id=new_member_id
      AND pca_invitation_id IS NOT NULL AND pca_invited_by=member_id
  ) THEN RAISE EXCEPTION 'UUID-only membership did not resolve its legacy company'; END IF;
  BEGIN
    INSERT INTO templates(tpl_id,tpl_doc_key,tpl_name) VALUES(probe,probe,probe);
    RAISE EXCEPTION 'Unscoped create succeeded';
  EXCEPTION WHEN not_null_violation THEN NULL; END;
  PERFORM set_config('flowdoc.authoring_principal','company:'||probe||':'||member_id,true);
  INSERT INTO templates(tpl_id,tpl_doc_key,tpl_name) VALUES(probe,probe,probe);
  IF NOT EXISTS(SELECT FROM templates WHERE tpl_id=probe AND tpl_workspace_id=company_id) THEN RAISE EXCEPTION 'Wrong create scope'; END IF;
  INSERT INTO perm_owners(po_template_id,po_customer) VALUES(probe,probe);
  BEGIN
    UPDATE perm_owners SET po_customer='A' WHERE po_template_id=probe;
    RAISE EXCEPTION 'Cross-workspace transfer succeeded';
  EXCEPTION WHEN foreign_key_violation OR raise_exception THEN IF SQLERRM LIKE 'Cross-workspace% succeeded' THEN RAISE; END IF; END;
  BEGIN
    INSERT INTO authoring_templates(at_template_id,at_principal) VALUES(probe,private_ws);
    RAISE EXCEPTION 'Cross-workspace author succeeded';
  EXCEPTION WHEN foreign_key_violation OR raise_exception THEN IF SQLERRM LIKE 'Cross-workspace% succeeded' THEN RAISE; END IF; END;
END $$;
ROLLBACK;
