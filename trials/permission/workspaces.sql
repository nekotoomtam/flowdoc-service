BEGIN;
SET CONSTRAINTS ALL IMMEDIATE;
CREATE TABLE workspaces (
  workspace_id text PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('company','personal')),
  personal_account_id uuid UNIQUE REFERENCES perm_web_accounts(account_id),
  CHECK (CASE WHEN kind='personal' THEN personal_account_id IS NOT NULL AND workspace_id='personal:'||personal_account_id::text
              ELSE personal_account_id IS NULL AND workspace_id NOT LIKE 'personal:%' END)
);
INSERT INTO workspaces(workspace_id,kind)
SELECT company,'company' FROM perm_company_spaces
UNION SELECT provider,'company' FROM perm_members
UNION SELECT provider,'company' FROM perm_tags;
INSERT INTO workspaces SELECT 'personal:'||account_id,'personal',account_id FROM perm_web_accounts;

CREATE FUNCTION register_company_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO workspaces(workspace_id,kind) VALUES (NEW.company,'company') ON CONFLICT DO NOTHING;
  IF NEW.company LIKE 'personal:%' THEN RAISE EXCEPTION 'Reserved personal workspace'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER register_company BEFORE INSERT ON perm_company_spaces FOR EACH ROW EXECUTE FUNCTION register_company_workspace();
ALTER TABLE perm_company_spaces ADD FOREIGN KEY(company) REFERENCES workspaces;
ALTER TABLE perm_tags ADD FOREIGN KEY(provider) REFERENCES workspaces;
ALTER TABLE perm_members ADD FOREIGN KEY(provider) REFERENCES workspaces;
ALTER TABLE permission_audit_events ADD FOREIGN KEY(company) REFERENCES workspaces;
ALTER TABLE perm_keys ADD FOREIGN KEY(customer) REFERENCES workspaces;
ALTER TABLE perm_assignments ADD FOREIGN KEY(customer) REFERENCES workspaces;
ALTER TABLE perm_delegations ADD FOREIGN KEY(customer) REFERENCES workspaces, ADD FOREIGN KEY(provider) REFERENCES workspaces;

ALTER TABLE perm_company_access RENAME TO workspace_members;
ALTER TABLE workspace_members RENAME COLUMN company TO workspace_id;
ALTER TABLE workspace_members DROP CONSTRAINT perm_company_access_company_fkey,
  ADD FOREIGN KEY(workspace_id) REFERENCES workspaces,
  ADD CHECK (workspace_id NOT LIKE 'personal:%' OR (workspace_id='personal:'||account_id::text AND accepted_at IS NOT NULL AND NOT can_invite));
CREATE VIEW perm_company_access AS
  SELECT workspace_id AS company,account_id,invitation_id,invited_by,accepted_at,can_invite
  FROM workspace_members WHERE workspace_id NOT LIKE 'personal:%' WITH LOCAL CHECK OPTION;
INSERT INTO workspace_members(workspace_id,account_id,invited_by,accepted_at)
  SELECT workspace_id,personal_account_id,personal_account_id,now() FROM workspaces WHERE kind='personal';
CREATE FUNCTION register_personal_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE ws text := 'personal:'||NEW.account_id;
BEGIN
  INSERT INTO workspaces VALUES(ws,'personal',NEW.account_id);
  INSERT INTO workspace_members(workspace_id,account_id,invited_by,accepted_at) VALUES(ws,NEW.account_id,NEW.account_id,now());
  RETURN NEW;
END $$;
CREATE TRIGGER register_personal AFTER INSERT ON perm_web_accounts FOR EACH ROW EXECUTE FUNCTION register_personal_workspace();

CREATE FUNCTION workspace_for_principal(p text) RETURNS text LANGUAGE sql IMMUTABLE STRICT AS $$
  SELECT CASE WHEN p LIKE 'personal:%' THEN p WHEN p LIKE 'company:%' THEN split_part(p,':',2) END
$$;
ALTER TABLE templates ADD COLUMN workspace_id text REFERENCES workspaces;
UPDATE templates t SET workspace_id=workspace_for_principal(a.principal) FROM authoring_templates a WHERE a.template_id=t.id;
UPDATE templates t SET workspace_id=o.customer FROM perm_owners o WHERE o.template_id=t.id AND t.workspace_id IS NULL;
ALTER TABLE templates ALTER COLUMN workspace_id SET NOT NULL,
  ALTER COLUMN workspace_id SET DEFAULT workspace_for_principal(current_setting('flowdoc.authoring_principal',true)),
  ADD UNIQUE(id,workspace_id);
ALTER TABLE perm_owners ADD FOREIGN KEY(template_id,customer) REFERENCES templates(id,workspace_id);
ALTER TABLE authoring_templates ADD COLUMN workspace_id text GENERATED ALWAYS AS (workspace_for_principal(principal)) STORED NOT NULL,
  ADD FOREIGN KEY(template_id,workspace_id) REFERENCES templates(id,workspace_id);
CREATE INDEX templates_workspace ON templates(workspace_id,id);

ALTER TABLE upload_sessions ADD COLUMN workspace_id text REFERENCES workspaces;
UPDATE upload_sessions SET workspace_id=workspace_for_principal(authoring_principal);
ALTER TABLE upload_sessions ALTER COLUMN workspace_id SET NOT NULL;
CREATE FUNCTION bind_upload_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.workspace_id IS NULL THEN NEW.workspace_id=coalesce(workspace_for_principal(NEW.authoring_principal),nullif(current_setting('flowdoc.workspace_id',true),'')); END IF;
  IF NEW.authoring_principal IS NOT NULL AND workspace_for_principal(NEW.authoring_principal) IS DISTINCT FROM NEW.workspace_id THEN RAISE EXCEPTION 'Upload workspace mismatch'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER bind_upload BEFORE INSERT OR UPDATE ON upload_sessions FOR EACH ROW EXECUTE FUNCTION bind_upload_workspace();

-- Derive a child's workspace from its authoritative parent. Composite foreign
-- keys below also cover the optional second parent on jobs and upload claims.
CREATE FUNCTION bind_parent_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE parent_workspace text;
BEGIN
  EXECUTE format('SELECT workspace_id FROM %I WHERE id=$1::%s',TG_ARGV[0],TG_ARGV[2])
    INTO parent_workspace USING to_jsonb(NEW)->>TG_ARGV[1];
  IF NEW.workspace_id IS NULL THEN NEW.workspace_id=parent_workspace; END IF;
  RETURN NEW;
END $$;
ALTER TABLE template_versions ADD COLUMN workspace_id text;
ALTER TABLE template_versions DISABLE TRIGGER immutable_version;
UPDATE template_versions v SET workspace_id=t.workspace_id FROM templates t WHERE t.id=v.template_id;
ALTER TABLE template_versions ENABLE TRIGGER immutable_version;
ALTER TABLE template_versions ALTER COLUMN workspace_id SET NOT NULL, ADD UNIQUE(id,workspace_id),
  ADD FOREIGN KEY(template_id,workspace_id) REFERENCES templates(id,workspace_id);
CREATE TRIGGER bind_workspace BEFORE INSERT ON template_versions FOR EACH ROW EXECUTE FUNCTION bind_parent_workspace('templates','template_id','text');

ALTER TABLE tasks ADD COLUMN workspace_id text;
UPDATE tasks t SET workspace_id=v.workspace_id FROM template_versions v WHERE v.id=t.template_version_id;
ALTER TABLE tasks ALTER COLUMN workspace_id SET NOT NULL, ADD UNIQUE(id,workspace_id),
  ADD FOREIGN KEY(template_version_id,workspace_id) REFERENCES template_versions(id,workspace_id);
CREATE TRIGGER bind_workspace BEFORE INSERT ON tasks FOR EACH ROW EXECUTE FUNCTION bind_parent_workspace('template_versions','template_version_id','uuid');

ALTER TABLE generation_jobs ADD COLUMN workspace_id text;
UPDATE generation_jobs j SET workspace_id=coalesce(
  (SELECT workspace_id FROM template_versions WHERE id=j.template_version_id),
  (SELECT workspace_id FROM templates WHERE id=j.preview_template_id));
ALTER TABLE generation_jobs ALTER COLUMN workspace_id SET NOT NULL, ADD UNIQUE(id,workspace_id),
  ADD FOREIGN KEY(template_version_id,workspace_id) REFERENCES template_versions(id,workspace_id),
  ADD FOREIGN KEY(preview_template_id,workspace_id) REFERENCES templates(id,workspace_id),
  ADD FOREIGN KEY(task_id,workspace_id) REFERENCES tasks(id,workspace_id);
CREATE TRIGGER bind_version BEFORE INSERT ON generation_jobs FOR EACH ROW WHEN (NEW.template_version_id IS NOT NULL)
  EXECUTE FUNCTION bind_parent_workspace('template_versions','template_version_id','uuid');
CREATE TRIGGER bind_draft BEFORE INSERT ON generation_jobs FOR EACH ROW WHEN (NEW.preview_template_id IS NOT NULL)
  EXECUTE FUNCTION bind_parent_workspace('templates','preview_template_id','text');

ALTER TABLE upload_sessions ADD UNIQUE(id,workspace_id);
ALTER TABLE upload_job_claims ADD COLUMN workspace_id text;
UPDATE upload_job_claims c SET workspace_id=j.workspace_id FROM generation_jobs j WHERE j.id=c.job_id;
ALTER TABLE upload_job_claims ALTER COLUMN workspace_id SET NOT NULL,
  ADD FOREIGN KEY(upload_id,workspace_id) REFERENCES upload_sessions(id,workspace_id),
  ADD FOREIGN KEY(job_id,workspace_id) REFERENCES generation_jobs(id,workspace_id);
CREATE TRIGGER bind_workspace BEFORE INSERT ON upload_job_claims FOR EACH ROW EXECUTE FUNCTION bind_parent_workspace('generation_jobs','job_id','uuid');
ALTER TABLE authoring_receipts ADD COLUMN workspace_id text GENERATED ALWAYS AS (workspace_for_principal(principal)) STORED NOT NULL REFERENCES workspaces;
ALTER TABLE authoring_audit ADD COLUMN workspace_id text GENERATED ALWAYS AS (workspace_for_principal(principal)) STORED NOT NULL,
  ADD FOREIGN KEY(template_id,workspace_id) REFERENCES templates(id,workspace_id);

CREATE FUNCTION preserve_workspace() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.workspace_id IS DISTINCT FROM OLD.workspace_id THEN RAISE EXCEPTION 'Workspace ownership is immutable'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER preserve_workspace BEFORE UPDATE OF workspace_id ON templates FOR EACH ROW EXECUTE FUNCTION preserve_workspace();
CREATE TRIGGER preserve_workspace BEFORE UPDATE OF workspace_id ON upload_sessions FOR EACH ROW EXECUTE FUNCTION preserve_workspace();
COMMIT;
