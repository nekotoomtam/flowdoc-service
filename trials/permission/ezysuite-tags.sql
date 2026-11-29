BEGIN;
ALTER TABLE perm_tags ADD COLUMN public_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid();
ALTER TABLE perm_tags ADD UNIQUE (provider, public_id);

CREATE TABLE ezysuite_keys (
  digest text PRIMARY KEY CHECK (digest ~ '^[0-9a-f]{64}$'),
  company text NOT NULL REFERENCES perm_company_spaces ON DELETE CASCADE,
  UNIQUE (company, digest)
);
CREATE TABLE ezysuite_key_tags (
  company text NOT NULL,
  digest text NOT NULL,
  tag_id uuid NOT NULL,
  PRIMARY KEY (digest, tag_id),
  FOREIGN KEY (company, digest) REFERENCES ezysuite_keys(company, digest) ON DELETE CASCADE,
  FOREIGN KEY (company, tag_id) REFERENCES perm_tags(provider, public_id) ON DELETE CASCADE
);
COMMIT;
