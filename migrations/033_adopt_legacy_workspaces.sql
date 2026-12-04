-- Adopt existing rows once. Runtime writes must never default to company A.
LOCK TABLE templates, upload_sessions, authoring_templates, upload_job_claims,
  generation_jobs, template_versions IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE IF NOT EXISTS workspaces (
  legacy_workspace_key text NOT NULL UNIQUE,
  kind text NOT NULL CHECK (kind IN ('company','personal')),
  personal_account_id uuid UNIQUE,
  workspace_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  display_name text NOT NULL CHECK (length(trim(display_name))>0),
  CHECK (CASE WHEN kind='personal' THEN personal_account_id IS NOT NULL
    AND legacy_workspace_key='personal:'||personal_account_id::text
    ELSE personal_account_id IS NULL AND legacy_workspace_key NOT LIKE 'personal:%' END)
);
LOCK TABLE workspaces IN SHARE ROW EXCLUSIVE MODE;
ALTER TABLE templates ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES workspaces(workspace_id);
ALTER TABLE upload_sessions ADD COLUMN IF NOT EXISTS workspace_id uuid REFERENCES workspaces(workspace_id);

DO $$
BEGIN
  -- An already-adopted workspace database has no unassigned rows.
  IF NOT EXISTS (SELECT 1 FROM templates WHERE workspace_id IS NULL)
     AND NOT EXISTS (SELECT 1 FROM upload_sessions WHERE workspace_id IS NULL) THEN
    RETURN;
  END IF;

  INSERT INTO workspaces(legacy_workspace_key,kind,display_name) VALUES ('A','company','A')
    ON CONFLICT (legacy_workspace_key) DO NOTHING;
  IF NOT EXISTS (SELECT 1 FROM workspaces WHERE legacy_workspace_key='A' AND kind='company') THEN
    RAISE EXCEPTION 'Company A workspace is unavailable for legacy adoption' USING ERRCODE='FW002';
  END IF;

  -- The permission trial may already record canonical document ownership.
  IF to_regclass(format('%I.perm_owners',current_schema())) IS NOT NULL THEN
    IF EXISTS (
      SELECT 1 FROM perm_owners o JOIN templates t ON t.id=o.template_id
      LEFT JOIN workspaces w ON w.legacy_workspace_key=o.customer
      WHERE t.workspace_id IS NULL AND w.workspace_id IS NULL
    ) THEN
      RAISE EXCEPTION 'A legacy document owner has no matching workspace' USING ERRCODE='FW001';
    END IF;
    UPDATE templates t SET workspace_id=w.workspace_id
    FROM perm_owners o JOIN workspaces w ON w.legacy_workspace_key=o.customer
    WHERE t.id=o.template_id AND t.workspace_id IS NULL;
  END IF;
END $$;

-- Resolve legacy principals that name a workspace before using the fallback.
CREATE TEMP TABLE workspace_adoption_principals ON COMMIT DROP AS
WITH principals(principal) AS (
  SELECT a.principal FROM authoring_templates a JOIN templates t ON t.id=a.template_id
  WHERE t.workspace_id IS NULL
  UNION
  SELECT authoring_principal FROM upload_sessions WHERE workspace_id IS NULL
)
SELECT p.principal,w.workspace_id
FROM principals p
LEFT JOIN workspaces w ON w.legacy_workspace_key=
  CASE WHEN p.principal LIKE 'personal:%' THEN p.principal ELSE split_part(p.principal,':',2) END
WHERE p.principal LIKE 'personal:%' OR p.principal LIKE 'company:%';

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM workspace_adoption_principals WHERE workspace_id IS NULL) THEN
    RAISE EXCEPTION 'A legacy authoring principal has no matching workspace' USING ERRCODE='FW001';
  END IF;
END $$;

UPDATE templates t SET workspace_id=p.workspace_id
FROM authoring_templates a JOIN workspace_adoption_principals p ON p.principal=a.principal
WHERE t.id=a.template_id AND t.workspace_id IS NULL;

UPDATE upload_sessions u SET workspace_id=p.workspace_id
FROM workspace_adoption_principals p
WHERE u.authoring_principal=p.principal AND u.workspace_id IS NULL;

-- A claimed legacy upload can inherit the known workspace of its document.
UPDATE upload_sessions u SET workspace_id=t.workspace_id
FROM upload_job_claims c JOIN generation_jobs j ON j.id=c.job_id
LEFT JOIN template_versions v ON v.id=j.template_version_id
JOIN templates t ON t.id=coalesce(j.preview_template_id,v.template_id)
WHERE u.id=c.upload_id AND u.workspace_id IS NULL AND t.workspace_id IS NOT NULL;

UPDATE templates t SET workspace_id=w.workspace_id
FROM workspaces w WHERE t.workspace_id IS NULL AND w.legacy_workspace_key='A' AND w.kind='company';

UPDATE upload_sessions u SET workspace_id=w.workspace_id
FROM workspaces w WHERE u.workspace_id IS NULL AND w.legacy_workspace_key='A' AND w.kind='company';

ALTER TABLE workspaces RENAME COLUMN legacy_workspace_key TO ws_legacy_workspace_key;
ALTER TABLE workspaces RENAME COLUMN kind TO ws_kind;
ALTER TABLE workspaces RENAME COLUMN personal_account_id TO ws_personal_account_id;
ALTER TABLE workspaces RENAME COLUMN workspace_id TO ws_id;
ALTER TABLE workspaces RENAME COLUMN display_name TO ws_display_name;

-- These triggers are present on UUID-enabled permission trial databases.
-- PostgreSQL renames constraint dependencies, but PL/pgSQL source names are explicit.
DO $upgrade$
BEGIN
  IF to_regprocedure(format('%I.bind_workspace_uuid()',current_schema())) IS NULL THEN
    RETURN;
  END IF;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION register_company_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
    BEGIN
      IF NEW.company LIKE 'personal:%' THEN RAISE EXCEPTION 'Reserved personal workspace'; END IF;
      INSERT INTO workspaces(ws_legacy_workspace_key,ws_kind,ws_display_name) VALUES(NEW.company,'company',NEW.company)
        ON CONFLICT(ws_legacy_workspace_key) DO NOTHING;
      RETURN NEW;
    END $body$
  $definition$;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION register_personal_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
    DECLARE ws text:='personal:'||NEW.account_id;
    BEGIN
      INSERT INTO workspaces(ws_legacy_workspace_key,ws_kind,ws_personal_account_id,ws_display_name)
        VALUES(ws,'personal',NEW.account_id,NEW.login);
      INSERT INTO workspace_members(legacy_workspace_key,account_id,invited_by,accepted_at)
        VALUES(ws,NEW.account_id,NEW.account_id,now());
      RETURN NEW;
    END $body$
  $definition$;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION bind_upload_workspace() RETURNS trigger LANGUAGE plpgsql AS $body$
    BEGIN
      IF NEW.legacy_workspace_key IS NULL THEN
        NEW.legacy_workspace_key=workspace_for_principal(NEW.authoring_principal);
        IF NEW.legacy_workspace_key IS NULL THEN
          SELECT ws_legacy_workspace_key INTO NEW.legacy_workspace_key FROM workspaces
          WHERE ws_id=coalesce(NEW.workspace_id,nullif(current_setting('flowdoc.workspace_id',true),'')::uuid);
        END IF;
      END IF;
      RETURN NEW;
    END $body$
  $definition$;

  EXECUTE $definition$
    CREATE OR REPLACE FUNCTION bind_workspace_uuid() RETURNS trigger LANGUAGE plpgsql AS $body$
    DECLARE k text; canonical uuid;
    BEGIN
      IF TG_NARGS=1 AND TG_ARGV[0]='principal' THEN k=workspace_for_principal(NEW.principal);
      ELSIF TG_NARGS=1 THEN k=to_jsonb(NEW)->>TG_ARGV[0];
      ELSE k=NEW.legacy_workspace_key; END IF;
      IF k IS NULL AND TG_NARGS=0 AND NEW.workspace_id IS NOT NULL THEN
        SELECT ws_legacy_workspace_key INTO STRICT NEW.legacy_workspace_key FROM workspaces WHERE ws_id=NEW.workspace_id;
        k=NEW.legacy_workspace_key;
      END IF;
      IF k IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
      SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=k;
      IF NEW.workspace_id IS NOT NULL AND NEW.workspace_id<>canonical THEN RAISE EXCEPTION 'Workspace mismatch'; END IF;
      NEW.workspace_id=canonical;
      RETURN NEW;
    END $body$
  $definition$;
END $upgrade$;

CREATE FUNCTION preserve_workspace_identity() RETURNS trigger LANGUAGE plpgsql AS $body$
BEGIN
  IF NEW.ws_id IS DISTINCT FROM OLD.ws_id THEN RAISE EXCEPTION 'Workspace identity is immutable'; END IF;
  RETURN NEW;
END $body$;
CREATE OR REPLACE TRIGGER immutable_workspace_uuid BEFORE UPDATE OF ws_id ON workspaces
  FOR EACH ROW EXECUTE FUNCTION preserve_workspace_identity();
