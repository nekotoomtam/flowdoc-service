ALTER TABLE perm_company_spaces ADD COLUMN independent_review boolean NOT NULL DEFAULT false;

CREATE TABLE perm_draft_contributors (
  template_id text NOT NULL REFERENCES templates(id),
  revision integer NOT NULL,
  account_id uuid NOT NULL,
  PRIMARY KEY(template_id,revision,account_id)
);
CREATE TABLE perm_publication_boundaries (
  template_id text NOT NULL REFERENCES templates(id), revision integer NOT NULL,
  PRIMARY KEY(template_id,revision)
);

-- Resolve both principal forms used by company creation/import and Editor saves.
CREATE FUNCTION perm_writer(p text) RETURNS SETOF uuid LANGUAGE sql STABLE AS $$
  SELECT w.account_id FROM perm_web_accounts w JOIN perm_company_spaces s
    ON p IN ('company:'||s.company||':'||w.account_id::text,'company:'||s.company||':'||w.key_digest)
$$;
CREATE FUNCTION perm_capture_writer() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO perm_draft_contributors SELECT NEW.template_id,NEW.revision,perm_writer(NEW.principal)
    ON CONFLICT DO NOTHING;
  RETURN NEW;
END $$;
CREATE TRIGGER perm_capture_saved AFTER INSERT ON authoring_audit FOR EACH ROW
  WHEN (NEW.operation='save') EXECUTE FUNCTION perm_capture_writer();
INSERT INTO perm_draft_contributors SELECT DISTINCT template_id,revision,perm_writer(principal)
  FROM authoring_audit WHERE operation='save' ON CONFLICT DO NOTHING;
-- Older published snapshots have no revision pointer. Retain known authors
-- conservatively until the next publication records an exact boundary.
CREATE FUNCTION perm_review_blocked(doc text, rev integer, actor uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT FROM perm_owners o JOIN perm_company_spaces s ON s.company=o.customer
    JOIN perm_draft_contributors c ON c.template_id=o.template_id
    WHERE o.template_id=doc AND s.independent_review AND c.account_id=actor AND c.revision<=rev
    AND c.revision>COALESCE((SELECT max(revision) FROM perm_publication_boundaries WHERE template_id=doc AND revision<rev),0))
$$;
