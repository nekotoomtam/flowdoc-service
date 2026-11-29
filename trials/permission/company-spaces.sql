CREATE TABLE perm_company_spaces (
  company text PRIMARY KEY
);

-- An invitation becomes a membership in place when its recipient accepts.
CREATE TABLE perm_company_access (
  company text NOT NULL REFERENCES perm_company_spaces,
  account_id uuid NOT NULL REFERENCES perm_web_accounts(account_id),
  invitation_id uuid NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  invited_by uuid NOT NULL REFERENCES perm_web_accounts(account_id),
  accepted_at timestamptz,
  can_invite boolean NOT NULL DEFAULT false CHECK (NOT can_invite OR accepted_at IS NOT NULL),
  PRIMARY KEY (company, account_id)
);

-- A company controls its own tags separately from a provider's delegated tags.
CREATE TABLE perm_company_tag_managers (
  company text NOT NULL, account_id uuid NOT NULL, tag text NOT NULL,
  PRIMARY KEY (company,account_id,tag),
  FOREIGN KEY (company,account_id) REFERENCES perm_company_access ON DELETE CASCADE,
  FOREIGN KEY (company,tag) REFERENCES perm_tags(provider,tag) ON DELETE CASCADE
);
CREATE TABLE perm_company_member_tags (
  company text NOT NULL, account_id uuid NOT NULL, tag text NOT NULL,
  PRIMARY KEY (company,account_id,tag),
  FOREIGN KEY (company,account_id) REFERENCES perm_company_access ON DELETE CASCADE,
  FOREIGN KEY (company,tag) REFERENCES perm_tags(provider,tag) ON DELETE CASCADE
);

CREATE VIEW perm_workspace_action_sources AS
  SELECT w.key_digest, m.company, 'direct'::text AS kind, m.company AS issuer, t.tag, t.action
  FROM perm_web_accounts w JOIN perm_company_access m USING(account_id)
  JOIN perm_company_member_tags a USING(company,account_id)
  JOIN perm_tag_actions t ON t.provider=a.company AND t.tag=a.tag
  WHERE m.accepted_at IS NOT NULL
  UNION ALL
  SELECT w.key_digest, a.customer, 'team', a.provider, t.tag, t.action
  FROM perm_web_accounts w JOIN perm_keys k ON k.digest=w.key_digest
  JOIN perm_assignments a ON (a.provider,a.actor,a.customer)=(k.provider,k.actor,k.customer)
  JOIN perm_company_spaces s ON s.company=a.customer
  JOIN perm_tag_actions t ON (t.provider,t.tag)=(a.provider,a.tag)
  JOIN perm_delegations d ON (d.customer,d.provider,d.action)=(a.customer,a.provider,t.action);

CREATE TABLE perm_draft_reviews (
  template_id text NOT NULL REFERENCES perm_owners(template_id),
  revision integer NOT NULL,
  reviewer uuid NOT NULL REFERENCES perm_web_accounts(account_id),
  reviewed_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id,revision,reviewer)
);
