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
