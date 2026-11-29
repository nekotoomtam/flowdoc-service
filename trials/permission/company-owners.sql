CREATE TABLE IF NOT EXISTS perm_company_owners (
  company text PRIMARY KEY,
  account_id uuid NOT NULL,
  FOREIGN KEY (company,account_id) REFERENCES perm_company_access(company,account_id)
);
-- The original lab bootstraps A's account as administrator of company A.
INSERT INTO perm_company_owners(company,account_id)
SELECT m.company,m.account_id FROM perm_company_access m JOIN perm_web_accounts w USING(account_id)
WHERE m.company='A' AND w.login='A' AND m.can_invite AND m.accepted_at IS NOT NULL
ON CONFLICT DO NOTHING;
