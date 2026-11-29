// Keep permission joins readable and the existing API field names stable.
// These simple read projections preserve row locking through the underlying relations.
export const permissionAccounts = `(SELECT pwa_account_id AS account_id,pwa_login AS login,pwa_key_digest AS key_digest
  FROM perm_web_accounts)`;

export const companyAccess = `(SELECT pca_company AS company,pca_account_id AS account_id,
  pca_invitation_id AS invitation_id,pca_invited_by AS invited_by,pca_accepted_at AS accepted_at,pca_can_invite AS can_invite
  FROM perm_company_access)`;

export const workspaceActions = `(SELECT pwas_key_digest AS key_digest,pwas_company AS company,pwas_kind AS kind,
  pwas_issuer AS issuer,pwas_tag AS tag,pwas_action AS action FROM perm_workspace_action_sources)`;
