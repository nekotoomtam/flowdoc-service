// Keep permission joins readable and the existing API field names stable.
// These simple read projections preserve row locking through the underlying relations.
export const permissionAccounts = `(SELECT pwa_account_id AS account_id,pwa_login AS login,pwa_key_digest AS key_digest
  FROM perm_web_accounts)`;

export const companyAccess = `(SELECT pca_company AS company,pca_account_id AS account_id,
  pca_invitation_id AS invitation_id,pca_invited_by AS invited_by,pca_accepted_at AS accepted_at,pca_can_invite AS can_invite
  FROM perm_company_access)`;

export const workspaceActions = `(SELECT pwas_key_digest AS key_digest,pwas_company AS company,pwas_kind AS kind,
  pwas_issuer AS issuer,pwas_tag AS tag,pwas_action AS action FROM perm_workspace_action_sources)`;

// One delegated customer per key. Workspace ownership alone does not grant team tag management.
export const assignedTagManager = `SELECT k.pk_provider, k.pk_customer, k.pk_actor
  FROM perm_keys k JOIN perm_management_keys m ON m.pmk_digest=k.pk_digest
  WHERE k.pk_digest=$1 AND m.pmk_assign_tags
    AND EXISTS(SELECT FROM perm_assignable_actions c
      WHERE (c.paa_provider,c.paa_customer,c.paa_actor)=(k.pk_provider,k.pk_customer,k.pk_actor))`;
