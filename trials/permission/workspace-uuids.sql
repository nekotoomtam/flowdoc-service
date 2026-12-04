BEGIN;
SET CONSTRAINTS ALL IMMEDIATE;
ALTER TABLE workspaces RENAME COLUMN workspace_id TO legacy_workspace_key;
ALTER TABLE workspaces ADD COLUMN workspace_id uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN display_name text;
UPDATE workspaces SET display_name=CASE WHEN kind='company' THEN legacy_workspace_key ELSE
  (SELECT login FROM perm_web_accounts WHERE account_id=personal_account_id) END;
ALTER TABLE workspaces ALTER COLUMN display_name SET NOT NULL,
  ADD CHECK(length(trim(display_name))>0),
  ADD UNIQUE(legacy_workspace_key,workspace_id);

-- Keep historical foreign keys while replacing the primary key they referenced.
CREATE TEMP TABLE workspace_old_fks ON COMMIT DROP AS
 SELECT conrelid::regclass AS rel,conname,pg_get_constraintdef(oid) AS definition
 FROM pg_constraint WHERE confrelid='workspaces'::regclass AND contype='f';
DO $$
DECLARE r record;
BEGIN
 FOR r IN SELECT * FROM workspace_old_fks LOOP
   EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I',r.rel,r.conname);
 END LOOP;
 ALTER TABLE workspaces DROP CONSTRAINT workspaces_pkey,
   ADD UNIQUE(legacy_workspace_key), ADD PRIMARY KEY(workspace_id);
 FOR r IN SELECT * FROM workspace_old_fks LOOP
   EXECUTE format('ALTER TABLE %s ADD CONSTRAINT %I %s',r.rel,r.conname,r.definition);
 END LOOP;
END $$;

CREATE OR REPLACE FUNCTION register_company_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.company LIKE 'personal:%' THEN RAISE EXCEPTION 'Reserved personal workspace'; END IF;
 INSERT INTO workspaces(legacy_workspace_key,kind,display_name) VALUES(NEW.company,'company',NEW.company)
 ON CONFLICT(legacy_workspace_key) DO NOTHING;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION register_personal_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ws text:='personal:'||NEW.account_id;
BEGIN
 INSERT INTO workspaces(legacy_workspace_key,kind,personal_account_id,display_name)
 VALUES(ws,'personal',NEW.account_id,NEW.login);
 INSERT INTO workspace_members(legacy_workspace_key,account_id,invited_by,accepted_at)
 VALUES(ws,NEW.account_id,NEW.account_id,now());
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION bind_parent_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.legacy_workspace_key IS NULL THEN
   EXECUTE format('SELECT legacy_workspace_key FROM %I WHERE id=$1::%s',TG_ARGV[0],TG_ARGV[2])
     INTO NEW.legacy_workspace_key USING to_jsonb(NEW)->>TG_ARGV[1];
 END IF;
 RETURN NEW;
END $$;
CREATE OR REPLACE FUNCTION bind_upload_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.legacy_workspace_key IS NULL THEN
   NEW.legacy_workspace_key=workspace_for_principal(NEW.authoring_principal);
   IF NEW.legacy_workspace_key IS NULL THEN
     SELECT legacy_workspace_key INTO NEW.legacy_workspace_key FROM workspaces
     WHERE workspace_id=coalesce(NEW.workspace_id,nullif(current_setting('flowdoc.workspace_id',true),'')::uuid);
   END IF;
 END IF;
 RETURN NEW;
END $$;
ALTER TABLE upload_sessions ADD CHECK(authoring_principal IS NULL OR workspace_for_principal(authoring_principal) IS NOT DISTINCT FROM workspace_id);

CREATE FUNCTION bind_workspace_uuid() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE k text; canonical uuid;
BEGIN
 IF TG_NARGS=1 AND TG_ARGV[0]='principal' THEN k=workspace_for_principal(NEW.principal);
 ELSIF TG_NARGS=1 THEN k=to_jsonb(NEW)->>TG_ARGV[0];
 ELSE k=NEW.legacy_workspace_key; END IF;
 IF k IS NULL AND TG_NARGS=0 AND NEW.workspace_id IS NOT NULL THEN
   SELECT legacy_workspace_key INTO STRICT NEW.legacy_workspace_key FROM workspaces WHERE workspace_id=NEW.workspace_id;
   k=NEW.legacy_workspace_key;
 END IF;
 IF k IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
 SELECT workspace_id INTO STRICT canonical FROM workspaces WHERE legacy_workspace_key=k;
 IF NEW.workspace_id IS NOT NULL AND NEW.workspace_id<>canonical THEN RAISE EXCEPTION 'Workspace mismatch'; END IF;
 NEW.workspace_id=canonical;
 RETURN NEW;
END $$;
DO $$
DECLARE t text; args text;
BEGIN
 ALTER TABLE template_versions DISABLE TRIGGER immutable_version;
 FOREACH t IN ARRAY ARRAY['workspace_members','templates','template_versions','tasks','generation_jobs','upload_sessions','upload_job_claims','authoring_templates','authoring_receipts','authoring_audit'] LOOP
  EXECUTE format('ALTER TABLE %I RENAME COLUMN workspace_id TO legacy_workspace_key',t);
  EXECUTE format('ALTER TABLE %I ADD COLUMN workspace_id uuid',t);
  EXECUTE format('UPDATE %I r SET workspace_id=w.workspace_id FROM workspaces w WHERE r.legacy_workspace_key=w.legacy_workspace_key',t);
  EXECUTE format('ALTER TABLE %I ALTER COLUMN workspace_id SET NOT NULL, ADD FOREIGN KEY(legacy_workspace_key,workspace_id) REFERENCES workspaces(legacy_workspace_key,workspace_id)',t);
  args=CASE WHEN t IN ('authoring_templates','authoring_receipts','authoring_audit') THEN quote_literal('principal') ELSE '' END;
  EXECUTE format('CREATE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION bind_workspace_uuid(%s)',t,args);
 END LOOP;
 ALTER TABLE template_versions ENABLE TRIGGER immutable_version;
END $$;
DO $$
DECLARE t text; key_col text;
BEGIN
 FOREACH t IN ARRAY ARRAY['ezysuite_keys','perm_tags','perm_owners'] LOOP
  key_col=CASE t WHEN 'ezysuite_keys' THEN 'company' WHEN 'perm_tags' THEN 'provider' ELSE 'customer' END;
  EXECUTE format('ALTER TABLE %I ADD COLUMN workspace_id uuid',t);
  EXECUTE format('UPDATE %I r SET workspace_id=w.workspace_id FROM workspaces w WHERE r.%I=w.legacy_workspace_key',t,key_col);
  EXECUTE format('ALTER TABLE %I ALTER COLUMN workspace_id SET NOT NULL, ADD FOREIGN KEY(%I,workspace_id) REFERENCES workspaces(legacy_workspace_key,workspace_id)',t,key_col);
  EXECUTE format('CREATE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON %I FOR EACH ROW EXECUTE FUNCTION bind_workspace_uuid(%L)',t,key_col);
 END LOOP;
END $$;
ALTER TABLE workspace_members ADD UNIQUE(workspace_id,account_id);
CREATE INDEX templates_workspace_uuid ON templates(workspace_id,id);
CREATE TRIGGER immutable_workspace_uuid BEFORE UPDATE OF workspace_id ON workspaces FOR EACH ROW EXECUTE FUNCTION preserve_workspace();
COMMIT;
