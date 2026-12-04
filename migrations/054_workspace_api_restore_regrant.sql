-- A restore brings back the document. API scopes must be granted again.
DO $migration$
BEGIN
 IF NOT EXISTS (
   SELECT FROM pg_attribute
   WHERE attrelid=to_regclass(format('%I.perm_owners',current_schema()))
     AND attname='po_trashed_at' AND NOT attisdropped
 ) THEN RETURN;
 END IF;

 ALTER TABLE perm_owners ADD COLUMN po_api_regrant_required boolean NOT NULL DEFAULT false;

 CREATE FUNCTION clear_trashed_workspace_api_access() RETURNS trigger
 LANGUAGE plpgsql SET search_path FROM CURRENT AS $trash$
 BEGIN
   NEW.po_api_regrant_required := true;
   IF to_regclass(format('%I.scope_documents',current_schema())) IS NOT NULL THEN
     DELETE FROM scope_documents
     WHERE sd_company=NEW.po_customer AND sd_template_id=NEW.po_template_id;
   END IF;
   DELETE FROM workspace_api_key_grants g
   USING workspace_api_keys k JOIN workspaces w ON w.ws_id=k.wak_workspace_id
   WHERE g.wakg_key_id=k.wak_id
     AND w.ws_legacy_workspace_key=NEW.po_customer AND g.wakg_template_id=NEW.po_template_id;
   RETURN NEW;
 END;
 $trash$;

 CREATE TRIGGER revoke_trashed_workspace_api_access
 BEFORE UPDATE OF po_trashed_at ON perm_owners
 FOR EACH ROW WHEN (OLD.po_trashed_at IS NULL AND NEW.po_trashed_at IS NOT NULL)
 EXECUTE FUNCTION clear_trashed_workspace_api_access();

 -- Documents already in the trash must follow the new rule when restored.
 UPDATE perm_owners SET po_api_regrant_required=true WHERE po_trashed_at IS NOT NULL;
 IF to_regclass(format('%I.scope_documents',current_schema())) IS NOT NULL THEN
   DELETE FROM scope_documents d USING perm_owners o
   WHERE d.sd_company=o.po_customer AND d.sd_template_id=o.po_template_id AND o.po_trashed_at IS NOT NULL;
 END IF;
 DELETE FROM workspace_api_key_grants g
 USING workspace_api_keys k JOIN workspaces w ON w.ws_id=k.wak_workspace_id, perm_owners o
 WHERE g.wakg_key_id=k.wak_id AND w.ws_legacy_workspace_key=o.po_customer
   AND g.wakg_template_id=o.po_template_id AND o.po_trashed_at IS NOT NULL;
END;
$migration$;
