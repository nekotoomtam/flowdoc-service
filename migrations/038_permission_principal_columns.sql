-- Older permission-only fixtures may install this schema after Service migrations.
DO $permission_principals$
BEGIN
  IF to_regclass(format('%I.perm_actions',current_schema())) IS NULL THEN
    RETURN;
  END IF;

  ALTER TABLE perm_actions RENAME COLUMN action TO pa_action;

  ALTER TABLE perm_keys RENAME COLUMN digest TO pk_digest;
  ALTER TABLE perm_keys RENAME COLUMN actor TO pk_actor;
  ALTER TABLE perm_keys RENAME COLUMN provider TO pk_provider;
  ALTER TABLE perm_keys RENAME COLUMN customer TO pk_customer;
  ALTER TABLE perm_keys RENAME COLUMN allow_edit TO pk_allow_edit;

  ALTER TABLE perm_members RENAME COLUMN provider TO pm_provider;
  ALTER TABLE perm_members RENAME COLUMN actor TO pm_actor;

  ALTER TABLE perm_delegations RENAME COLUMN customer TO pd_customer;
  ALTER TABLE perm_delegations RENAME COLUMN provider TO pd_provider;
  ALTER TABLE perm_delegations RENAME COLUMN action TO pd_action;

  ALTER TABLE perm_assignable_actions RENAME COLUMN provider TO paa_provider;
  ALTER TABLE perm_assignable_actions RENAME COLUMN actor TO paa_actor;
  ALTER TABLE perm_assignable_actions RENAME COLUMN customer TO paa_customer;
  ALTER TABLE perm_assignable_actions RENAME COLUMN action TO paa_action;

  ALTER TABLE perm_assignments RENAME COLUMN provider TO pas_provider;
  ALTER TABLE perm_assignments RENAME COLUMN actor TO pas_actor;
  ALTER TABLE perm_assignments RENAME COLUMN customer TO pas_customer;
  ALTER TABLE perm_assignments RENAME COLUMN tag TO pas_tag;

  ALTER TABLE perm_management_keys RENAME COLUMN digest TO pmk_digest;
  ALTER TABLE perm_management_keys RENAME COLUMN assign_tags TO pmk_assign_tags;
  ALTER TABLE perm_management_keys RENAME COLUMN edit_provider_tags TO pmk_edit_provider_tags;

  ALTER TABLE perm_provider_tag_editor_actions RENAME COLUMN provider TO pptea_provider;
  ALTER TABLE perm_provider_tag_editor_actions RENAME COLUMN actor TO pptea_actor;
  ALTER TABLE perm_provider_tag_editor_actions RENAME COLUMN action TO pptea_action;

  ALTER TABLE perm_tag_actions RENAME COLUMN provider TO pta_provider;
  ALTER TABLE perm_tag_actions RENAME COLUMN tag TO pta_tag;
  ALTER TABLE perm_tag_actions RENAME COLUMN action TO pta_action;
END $permission_principals$;
