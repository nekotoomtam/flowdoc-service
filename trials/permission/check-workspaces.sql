-- Reusable checks on a migrated trial; every fixture rolls back.
BEGIN;
DO $$
DECLARE member_id uuid; private_ws text; probe text:=gen_random_uuid()::text;
BEGIN
  SELECT account_id INTO STRICT member_id FROM perm_web_accounts WHERE login='May';
  private_ws='personal:'||member_id;
  IF NOT EXISTS(SELECT FROM workspace_members WHERE workspace_id=private_ws AND account_id=member_id AND accepted_at IS NOT NULL) THEN RAISE EXCEPTION 'Missing personal membership'; END IF;
  IF EXISTS(SELECT FROM perm_company_access WHERE company=private_ws) THEN RAISE EXCEPTION 'Personal listed as company'; END IF;
  INSERT INTO perm_company_spaces VALUES(probe);
  INSERT INTO perm_company_access(company,account_id,invited_by) VALUES(probe,member_id,member_id)
    ON CONFLICT(company,account_id) DO NOTHING;
  IF NOT EXISTS(SELECT FROM workspace_members WHERE workspace_id=probe AND account_id=member_id AND accepted_at IS NULL) THEN RAISE EXCEPTION 'Missing invitation'; END IF;
  UPDATE perm_company_access SET accepted_at=now() WHERE company=probe AND account_id=member_id;
  IF NOT EXISTS(SELECT FROM workspace_members WHERE workspace_id=probe AND accepted_at IS NOT NULL) THEN RAISE EXCEPTION 'Acceptance lost'; END IF;
  BEGIN
    INSERT INTO templates(id,doc_key,name) VALUES(probe,probe,probe);
    RAISE EXCEPTION 'Unscoped create succeeded';
  EXCEPTION WHEN not_null_violation THEN NULL; END;
  PERFORM set_config('flowdoc.authoring_principal','company:'||probe||':'||member_id,true);
  INSERT INTO templates(id,doc_key,name) VALUES(probe,probe,probe);
  IF NOT EXISTS(SELECT FROM templates WHERE id=probe AND workspace_id=probe) THEN RAISE EXCEPTION 'Wrong create scope'; END IF;
  INSERT INTO perm_owners(template_id,customer) VALUES(probe,probe);
  BEGIN
    UPDATE perm_owners SET customer='A' WHERE template_id=probe;
    RAISE EXCEPTION 'Cross-workspace transfer succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
  BEGIN
    INSERT INTO authoring_templates(template_id,principal) VALUES(probe,private_ws);
    RAISE EXCEPTION 'Cross-workspace author succeeded';
  EXCEPTION WHEN foreign_key_violation THEN NULL; END;
END $$;
ROLLBACK;
