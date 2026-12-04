-- Install Workspace permissions on standard schemas whose earlier migrations had no
-- permission relations to alter. A complete migrated permission lab keeps its
-- existing identities, memberships, credentials, scoped grants and UUIDs.
DO $workspace$
DECLARE
 existing_count integer;
 legacy_owners boolean := false;
BEGIN
 SELECT count(*) INTO existing_count FROM (VALUES
   ('ezysuite_key_tags','r'),
   ('ezysuite_keys','r'),
   ('perm_actions','r'),
   ('perm_assignable_actions','r'),
   ('perm_assignments','r'),
   ('workspace_members','r'),
   ('perm_company_access','v'),
   ('perm_company_member_tags','r'),
   ('perm_company_owners','r'),
   ('perm_company_spaces','r'),
   ('perm_company_tag_managers','r'),
   ('perm_delegations','r'),
   ('perm_draft_contributors','r'),
   ('perm_draft_reviews','r'),
   ('perm_keys','r'),
   ('perm_management_keys','r'),
   ('perm_members','r'),
   ('perm_owners','r'),
   ('perm_provider_tag_editor_actions','r'),
   ('perm_publication_boundaries','r'),
   ('perm_tag_actions','r'),
   ('perm_tags','r'),
   ('perm_web_accounts','r'),
   ('perm_workspace_action_sources','v'),
   ('permission_audit_events','r'),
   ('scope_actions','r'),
   ('scope_documents','r'),
   ('scope_sets','r'),
   ('scope_allowed_docs','v'),
   ('scope_bindings','r'),
   ('scope_ceilings','r'),
   ('scope_paths','v'),
   ('permission_audit_facts','v')
 ) AS expected(name, kind)
 JOIN pg_class relation ON relation.oid=to_regclass(format('%I.%I',current_schema(),expected.name))
  AND relation.relkind::text=expected.kind;

 IF existing_count = 33 THEN
   -- A mature permission lab acquired this rule through migration 054.
   IF NOT EXISTS (
     SELECT FROM pg_attribute WHERE attrelid='perm_owners'::regclass
      AND attname='po_api_regrant_required' AND NOT attisdropped
   ) THEN
     RAISE EXCEPTION 'Workspace permission schema is incomplete';
   END IF;
   RETURN;
 END IF;
 IF existing_count=1 AND to_regclass(format('%I.perm_owners',current_schema())) IS NOT NULL THEN
   -- Migration 033 also supported installations with only the original ownership table.
   SELECT array_agg(attname::text ORDER BY attname)=ARRAY['po_customer','po_template_id']
   INTO legacy_owners
   FROM pg_attribute
   WHERE attrelid='perm_owners'::regclass AND attnum>0 AND NOT attisdropped;
 END IF;
 IF existing_count<>0 AND NOT coalesce(legacy_owners,false) THEN
   RAISE EXCEPTION 'Workspace permission schema is incomplete';
 END IF;

 -- These composite keys enforce consistency between legacy company keys,
 -- their canonical Workspace UUIDs and the document's actual Workspace.
 ALTER TABLE workspaces ADD UNIQUE (ws_legacy_workspace_key,ws_id);
 ALTER TABLE templates ADD UNIQUE (tpl_id,tpl_workspace_id);

 CREATE TABLE ezysuite_key_tags (
     ekt_company text NOT NULL,
     ekt_digest text NOT NULL,
     ekt_tag_id uuid NOT NULL,
     CONSTRAINT ezysuite_key_tags_pkey PRIMARY KEY (ekt_digest, ekt_tag_id)
 );

 CREATE TABLE ezysuite_keys (
     ek_digest text NOT NULL,
     ek_company text NOT NULL,
     ek_workspace_id uuid NOT NULL,
     CONSTRAINT ezysuite_keys_digest_check CHECK (ek_digest ~ '^[0-9a-f]{64}$'),
     CONSTRAINT ezysuite_keys_company_digest_key UNIQUE (ek_company, ek_digest),
     CONSTRAINT ezysuite_keys_pkey PRIMARY KEY (ek_digest)
 );

 CREATE TABLE perm_actions (
     pa_action text NOT NULL,
     CONSTRAINT perm_actions_pkey PRIMARY KEY (pa_action)
 );

 CREATE TABLE perm_assignable_actions (
     paa_provider text NOT NULL,
     paa_actor text NOT NULL,
     paa_customer text NOT NULL,
     paa_action text NOT NULL,
     CONSTRAINT perm_assignable_actions_pkey PRIMARY KEY (paa_provider, paa_actor, paa_customer, paa_action)
 );

 CREATE TABLE perm_assignments (
     pas_provider text NOT NULL,
     pas_actor text NOT NULL,
     pas_customer text NOT NULL,
     pas_tag text NOT NULL,
     CONSTRAINT perm_assignments_pkey PRIMARY KEY (pas_provider, pas_actor, pas_customer, pas_tag)
 );

 CREATE TABLE workspace_members (
     wm_legacy_workspace_key text NOT NULL,
     wm_account_id uuid NOT NULL,
     wm_invitation_id uuid DEFAULT gen_random_uuid() NOT NULL,
     wm_invited_by uuid NOT NULL,
     wm_accepted_at timestamptz,
     wm_can_invite boolean DEFAULT false NOT NULL,
     wm_workspace_id uuid NOT NULL,
     CONSTRAINT perm_company_access_check CHECK (NOT wm_can_invite OR wm_accepted_at IS NOT NULL),
     CONSTRAINT workspace_members_check CHECK (wm_legacy_workspace_key NOT LIKE 'personal:%' OR
       (wm_legacy_workspace_key='personal:'||wm_account_id::text AND wm_accepted_at IS NOT NULL AND NOT wm_can_invite)),
     CONSTRAINT perm_company_access_invitation_id_key UNIQUE (wm_invitation_id),
     CONSTRAINT perm_company_access_pkey PRIMARY KEY (wm_legacy_workspace_key, wm_account_id),
     CONSTRAINT workspace_members_workspace_id_account_id_key UNIQUE (wm_workspace_id, wm_account_id)
 );

 CREATE TABLE perm_company_member_tags (
     pcmt_company text NOT NULL,
     pcmt_account_id uuid NOT NULL,
     pcmt_tag text NOT NULL,
     CONSTRAINT perm_company_member_tags_pkey PRIMARY KEY (pcmt_company, pcmt_account_id, pcmt_tag)
 );

 CREATE TABLE perm_company_owners (
     pco_company text NOT NULL,
     pco_account_id uuid NOT NULL,
     CONSTRAINT perm_company_owners_pkey PRIMARY KEY (pco_company)
 );

 CREATE TABLE perm_company_spaces (
     pcs_company text NOT NULL,
     pcs_independent_review boolean DEFAULT false NOT NULL,
     CONSTRAINT perm_company_spaces_pkey PRIMARY KEY (pcs_company)
 );

 CREATE TABLE perm_company_tag_managers (
     pctm_company text NOT NULL,
     pctm_account_id uuid NOT NULL,
     pctm_tag text NOT NULL,
     CONSTRAINT perm_company_tag_managers_pkey PRIMARY KEY (pctm_company, pctm_account_id, pctm_tag)
 );

 CREATE TABLE perm_delegations (
     pd_customer text NOT NULL,
     pd_provider text NOT NULL,
     pd_action text NOT NULL,
     CONSTRAINT perm_delegations_pkey PRIMARY KEY (pd_customer, pd_provider, pd_action)
 );

 CREATE TABLE perm_draft_contributors (
     pdc_template_id text NOT NULL,
     pdc_revision integer NOT NULL,
     pdc_account_id uuid NOT NULL,
     CONSTRAINT perm_draft_contributors_pkey PRIMARY KEY (pdc_template_id, pdc_revision, pdc_account_id)
 );

 CREATE TABLE perm_draft_reviews (
     pdr_template_id text NOT NULL,
     pdr_revision integer NOT NULL,
     pdr_reviewer uuid NOT NULL,
     pdr_reviewed_at timestamptz DEFAULT now() NOT NULL,
     CONSTRAINT perm_draft_reviews_pkey PRIMARY KEY (pdr_template_id, pdr_revision, pdr_reviewer)
 );

 CREATE TABLE perm_keys (
     pk_digest text NOT NULL,
     pk_actor text NOT NULL,
     pk_provider text NOT NULL,
     pk_customer text NOT NULL,
     pk_allow_edit boolean DEFAULT false NOT NULL,
     CONSTRAINT perm_keys_pkey PRIMARY KEY (pk_digest)
 );

 CREATE TABLE perm_management_keys (
     pmk_digest text NOT NULL,
     pmk_assign_tags boolean DEFAULT false NOT NULL,
     pmk_edit_provider_tags boolean DEFAULT false NOT NULL,
     CONSTRAINT perm_management_keys_pkey PRIMARY KEY (pmk_digest)
 );

 CREATE TABLE perm_members (
     pm_provider text NOT NULL,
     pm_actor text NOT NULL,
     CONSTRAINT perm_members_pkey PRIMARY KEY (pm_provider, pm_actor)
 );

 IF legacy_owners THEN
   ALTER TABLE perm_owners
    ADD COLUMN po_trashed_at timestamptz,
    ADD COLUMN po_trashed_by uuid,
    ADD COLUMN po_review_required boolean NOT NULL DEFAULT false,
    ADD COLUMN po_workspace_id uuid,
    ADD COLUMN po_api_regrant_required boolean NOT NULL DEFAULT false,
    ADD CONSTRAINT perm_owners_check CHECK ((po_trashed_at IS NULL) = (po_trashed_by IS NULL));
   UPDATE perm_owners o SET po_workspace_id=t.tpl_workspace_id
   FROM templates t JOIN workspaces w ON w.ws_id=t.tpl_workspace_id
   WHERE o.po_template_id=t.tpl_id AND o.po_customer=w.ws_legacy_workspace_key AND w.ws_kind='company';
   ALTER TABLE perm_owners ALTER COLUMN po_workspace_id SET NOT NULL;
 ELSE
   CREATE TABLE perm_owners (
       po_template_id text NOT NULL,
       po_customer text NOT NULL,
       po_trashed_at timestamptz,
       po_trashed_by uuid,
       po_review_required boolean DEFAULT false NOT NULL,
       po_workspace_id uuid NOT NULL,
       po_api_regrant_required boolean DEFAULT false NOT NULL,
       CONSTRAINT perm_owners_check CHECK ((po_trashed_at IS NULL) = (po_trashed_by IS NULL)),
       CONSTRAINT perm_owners_pkey PRIMARY KEY (po_template_id)
   );
 END IF;

 CREATE TABLE perm_provider_tag_editor_actions (
     pptea_provider text NOT NULL,
     pptea_actor text NOT NULL,
     pptea_action text NOT NULL,
     CONSTRAINT perm_provider_tag_editor_actions_pkey PRIMARY KEY (pptea_provider, pptea_actor, pptea_action)
 );

 CREATE TABLE perm_publication_boundaries (
     ppb_template_id text NOT NULL,
     ppb_revision integer NOT NULL,
     CONSTRAINT perm_publication_boundaries_pkey PRIMARY KEY (ppb_template_id, ppb_revision)
 );

 CREATE TABLE perm_tag_actions (
     pta_provider text NOT NULL,
     pta_tag text NOT NULL,
     pta_action text NOT NULL,
     CONSTRAINT perm_tag_actions_pkey PRIMARY KEY (pta_provider, pta_tag, pta_action)
 );

 CREATE TABLE perm_tags (
     pt_provider text NOT NULL,
     pt_tag text NOT NULL,
     pt_public_id uuid DEFAULT gen_random_uuid() NOT NULL,
     pt_workspace_id uuid NOT NULL,
     CONSTRAINT perm_tags_pkey PRIMARY KEY (pt_provider, pt_tag),
     CONSTRAINT perm_tags_provider_public_id_key UNIQUE (pt_provider, pt_public_id),
     CONSTRAINT perm_tags_public_id_key UNIQUE (pt_public_id)
 );

 CREATE TABLE perm_web_accounts (
     pwa_login text NOT NULL,
     pwa_salt text NOT NULL,
     pwa_verifier bytea NOT NULL,
     pwa_key_digest text NOT NULL,
     pwa_account_id uuid DEFAULT gen_random_uuid() NOT NULL,
     CONSTRAINT perm_web_accounts_account_id_key UNIQUE (pwa_account_id),
     CONSTRAINT perm_web_accounts_key_digest_key UNIQUE (pwa_key_digest),
     CONSTRAINT perm_web_accounts_pkey PRIMARY KEY (pwa_login)
 );

 CREATE TABLE permission_audit_events (
     pae_id bigint GENERATED ALWAYS AS IDENTITY (SEQUENCE NAME permission_audit_events_id_seq),
     pae_company text NOT NULL,
     pae_changed_at timestamptz DEFAULT clock_timestamp() NOT NULL,
     pae_actor_id text NOT NULL,
     pae_actor_name text NOT NULL,
     pae_action text NOT NULL,
     pae_subject jsonb NOT NULL,
     pae_before_rows jsonb NOT NULL,
     pae_after_rows jsonb NOT NULL,
     pae_member_names text[] NOT NULL,
     pae_document_ids text[] NOT NULL,
     CONSTRAINT permission_audit_events_pkey PRIMARY KEY (pae_id)
 );

 CREATE TABLE scope_actions (
     sa_action text NOT NULL,
     sa_legacy_action text NOT NULL,
     CONSTRAINT scope_actions_pkey PRIMARY KEY (sa_action)
 );

 CREATE TABLE scope_documents (
     sd_scope_id bigint NOT NULL,
     sd_company text NOT NULL,
     sd_template_id text NOT NULL,
     CONSTRAINT scope_documents_pkey PRIMARY KEY (sd_scope_id, sd_template_id)
 );

 CREATE TABLE scope_sets (
     ss_id bigint GENERATED ALWAYS AS IDENTITY (SEQUENCE NAME scope_sets_id_seq),
     ss_company text NOT NULL,
     ss_all_docs boolean NOT NULL,
     CONSTRAINT scope_sets_id_company_key UNIQUE (ss_id, ss_company),
     CONSTRAINT scope_sets_pkey PRIMARY KEY (ss_id)
 );

 CREATE TABLE scope_bindings (
     sb_company text NOT NULL,
     sb_issuer text NOT NULL,
     sb_tag text NOT NULL,
     sb_action text NOT NULL,
     sb_scope_id bigint NOT NULL,
     CONSTRAINT scope_bindings_pkey PRIMARY KEY (sb_company, sb_issuer, sb_tag, sb_action)
 );

 CREATE TABLE scope_ceilings (
     sc_company text NOT NULL,
     sc_issuer text NOT NULL,
     sc_action text NOT NULL,
     sc_scope_id bigint NOT NULL,
     CONSTRAINT scope_ceilings_pkey PRIMARY KEY (sc_company, sc_issuer, sc_action)
 );

 CREATE INDEX permission_audit_company_cursor ON permission_audit_events USING btree (pae_company, pae_id DESC);

 CREATE INDEX permission_audit_documents ON permission_audit_events USING gin (pae_document_ids);

 CREATE INDEX permission_audit_members ON permission_audit_events USING gin (pae_member_names);

 CREATE UNIQUE INDEX scope_owner_pair ON perm_owners USING btree (po_customer, po_template_id);

 ALTER TABLE workspaces ADD CONSTRAINT workspaces_personal_account_id_fkey FOREIGN KEY (ws_personal_account_id) REFERENCES perm_web_accounts(pwa_account_id);

 -- Foreign keys resolve once all referenced table keys are present.
 ALTER TABLE ezysuite_key_tags ADD CONSTRAINT ezysuite_key_tags_company_digest_fkey FOREIGN KEY (ekt_company, ekt_digest) REFERENCES ezysuite_keys(ek_company, ek_digest) ON DELETE CASCADE;
 ALTER TABLE ezysuite_key_tags ADD CONSTRAINT ezysuite_key_tags_company_tag_id_fkey FOREIGN KEY (ekt_company, ekt_tag_id) REFERENCES perm_tags(pt_provider, pt_public_id) ON DELETE CASCADE;
 ALTER TABLE ezysuite_keys ADD CONSTRAINT ezysuite_keys_company_fkey FOREIGN KEY (ek_company) REFERENCES perm_company_spaces(pcs_company) ON DELETE CASCADE;
 ALTER TABLE ezysuite_keys ADD CONSTRAINT ezysuite_keys_company_workspace_id_fkey FOREIGN KEY (ek_company, ek_workspace_id) REFERENCES workspaces(ws_legacy_workspace_key, ws_id);
 ALTER TABLE perm_assignable_actions ADD CONSTRAINT perm_assignable_actions_customer_provider_action_fkey FOREIGN KEY (paa_customer, paa_provider, paa_action) REFERENCES perm_delegations(pd_customer, pd_provider, pd_action) ON DELETE CASCADE;
 ALTER TABLE perm_assignable_actions ADD CONSTRAINT perm_assignable_actions_provider_actor_fkey FOREIGN KEY (paa_provider, paa_actor) REFERENCES perm_members(pm_provider, pm_actor) ON DELETE CASCADE;
 ALTER TABLE perm_assignments ADD CONSTRAINT perm_assignments_customer_fkey FOREIGN KEY (pas_customer) REFERENCES workspaces(ws_legacy_workspace_key);
 ALTER TABLE perm_assignments ADD CONSTRAINT perm_assignments_provider_actor_fkey FOREIGN KEY (pas_provider, pas_actor) REFERENCES perm_members(pm_provider, pm_actor) ON DELETE CASCADE;
 ALTER TABLE perm_assignments ADD CONSTRAINT perm_assignments_provider_tag_fkey FOREIGN KEY (pas_provider, pas_tag) REFERENCES perm_tags(pt_provider, pt_tag) ON DELETE CASCADE;
 ALTER TABLE workspace_members ADD CONSTRAINT perm_company_access_account_id_fkey FOREIGN KEY (wm_account_id) REFERENCES perm_web_accounts(pwa_account_id);
 ALTER TABLE workspace_members ADD CONSTRAINT perm_company_access_invited_by_fkey FOREIGN KEY (wm_invited_by) REFERENCES perm_web_accounts(pwa_account_id);
 ALTER TABLE workspace_members ADD CONSTRAINT workspace_members_legacy_workspace_key_workspace_id_fkey FOREIGN KEY (wm_legacy_workspace_key, wm_workspace_id) REFERENCES workspaces(ws_legacy_workspace_key, ws_id);
 ALTER TABLE workspace_members ADD CONSTRAINT workspace_members_workspace_id_fkey FOREIGN KEY (wm_legacy_workspace_key) REFERENCES workspaces(ws_legacy_workspace_key);
 ALTER TABLE perm_company_member_tags ADD CONSTRAINT perm_company_member_tags_company_account_id_fkey FOREIGN KEY (pcmt_company, pcmt_account_id) REFERENCES workspace_members(wm_legacy_workspace_key, wm_account_id) ON DELETE CASCADE;
 ALTER TABLE perm_company_member_tags ADD CONSTRAINT perm_company_member_tags_company_tag_fkey FOREIGN KEY (pcmt_company, pcmt_tag) REFERENCES perm_tags(pt_provider, pt_tag) ON DELETE CASCADE;
 ALTER TABLE perm_company_owners ADD CONSTRAINT perm_company_owners_company_account_id_fkey FOREIGN KEY (pco_company, pco_account_id) REFERENCES workspace_members(wm_legacy_workspace_key, wm_account_id);
 ALTER TABLE perm_company_spaces ADD CONSTRAINT perm_company_spaces_company_fkey FOREIGN KEY (pcs_company) REFERENCES workspaces(ws_legacy_workspace_key);
 ALTER TABLE perm_company_tag_managers ADD CONSTRAINT perm_company_tag_managers_company_account_id_fkey FOREIGN KEY (pctm_company, pctm_account_id) REFERENCES workspace_members(wm_legacy_workspace_key, wm_account_id) ON DELETE CASCADE;
 ALTER TABLE perm_company_tag_managers ADD CONSTRAINT perm_company_tag_managers_company_tag_fkey FOREIGN KEY (pctm_company, pctm_tag) REFERENCES perm_tags(pt_provider, pt_tag) ON DELETE CASCADE;
 ALTER TABLE perm_delegations ADD CONSTRAINT perm_delegations_action_fkey FOREIGN KEY (pd_action) REFERENCES perm_actions(pa_action);
 ALTER TABLE perm_delegations ADD CONSTRAINT perm_delegations_customer_fkey FOREIGN KEY (pd_customer) REFERENCES workspaces(ws_legacy_workspace_key);
 ALTER TABLE perm_delegations ADD CONSTRAINT perm_delegations_provider_fkey FOREIGN KEY (pd_provider) REFERENCES workspaces(ws_legacy_workspace_key);
 ALTER TABLE perm_draft_contributors ADD CONSTRAINT perm_draft_contributors_template_id_fkey FOREIGN KEY (pdc_template_id) REFERENCES templates(tpl_id);
 ALTER TABLE perm_draft_reviews ADD CONSTRAINT perm_draft_reviews_reviewer_fkey FOREIGN KEY (pdr_reviewer) REFERENCES perm_web_accounts(pwa_account_id);
 ALTER TABLE perm_draft_reviews ADD CONSTRAINT perm_draft_reviews_template_id_fkey FOREIGN KEY (pdr_template_id) REFERENCES perm_owners(po_template_id);
 ALTER TABLE perm_keys ADD CONSTRAINT perm_keys_customer_fkey FOREIGN KEY (pk_customer) REFERENCES workspaces(ws_legacy_workspace_key);
 ALTER TABLE perm_keys ADD CONSTRAINT perm_keys_provider_actor_fkey FOREIGN KEY (pk_provider, pk_actor) REFERENCES perm_members(pm_provider, pm_actor) ON DELETE CASCADE;
 ALTER TABLE perm_management_keys ADD CONSTRAINT perm_management_keys_digest_fkey FOREIGN KEY (pmk_digest) REFERENCES perm_keys(pk_digest) ON DELETE CASCADE;
 ALTER TABLE perm_members ADD CONSTRAINT perm_members_provider_fkey FOREIGN KEY (pm_provider) REFERENCES workspaces(ws_legacy_workspace_key);
 ALTER TABLE perm_owners ADD CONSTRAINT perm_owners_customer_workspace_id_fkey FOREIGN KEY (po_customer, po_workspace_id) REFERENCES workspaces(ws_legacy_workspace_key, ws_id);
 ALTER TABLE perm_owners ADD CONSTRAINT perm_owners_template_workspace_fkey  FOREIGN KEY (po_template_id,po_workspace_id) REFERENCES templates(tpl_id,tpl_workspace_id);
 ALTER TABLE perm_owners ADD CONSTRAINT perm_owners_trashed_by_fkey FOREIGN KEY (po_trashed_by) REFERENCES perm_web_accounts(pwa_account_id);
 ALTER TABLE perm_provider_tag_editor_actions ADD CONSTRAINT perm_provider_tag_editor_actions_action_fkey FOREIGN KEY (pptea_action) REFERENCES perm_actions(pa_action);
 ALTER TABLE perm_provider_tag_editor_actions ADD CONSTRAINT perm_provider_tag_editor_actions_provider_actor_fkey FOREIGN KEY (pptea_provider, pptea_actor) REFERENCES perm_members(pm_provider, pm_actor) ON DELETE CASCADE;
 ALTER TABLE perm_publication_boundaries ADD CONSTRAINT perm_publication_boundaries_template_id_fkey FOREIGN KEY (ppb_template_id) REFERENCES templates(tpl_id);
 ALTER TABLE perm_tag_actions ADD CONSTRAINT perm_tag_actions_action_fkey FOREIGN KEY (pta_action) REFERENCES perm_actions(pa_action);
 ALTER TABLE perm_tag_actions ADD CONSTRAINT perm_tag_actions_provider_tag_fkey FOREIGN KEY (pta_provider, pta_tag) REFERENCES perm_tags(pt_provider, pt_tag) ON DELETE CASCADE;
 ALTER TABLE perm_tags ADD CONSTRAINT perm_tags_provider_fkey FOREIGN KEY (pt_provider) REFERENCES workspaces(ws_legacy_workspace_key);
 ALTER TABLE perm_tags ADD CONSTRAINT perm_tags_provider_workspace_id_fkey FOREIGN KEY (pt_provider, pt_workspace_id) REFERENCES workspaces(ws_legacy_workspace_key, ws_id);
 ALTER TABLE perm_web_accounts ADD CONSTRAINT perm_web_accounts_key_digest_fkey FOREIGN KEY (pwa_key_digest) REFERENCES perm_keys(pk_digest) ON DELETE CASCADE;
 ALTER TABLE permission_audit_events ADD CONSTRAINT permission_audit_events_company_fkey FOREIGN KEY (pae_company) REFERENCES workspaces(ws_legacy_workspace_key);
 ALTER TABLE scope_actions ADD CONSTRAINT scope_actions_legacy_action_fkey FOREIGN KEY (sa_legacy_action) REFERENCES perm_actions(pa_action);
 ALTER TABLE scope_documents ADD CONSTRAINT scope_documents_company_template_id_fkey FOREIGN KEY (sd_company, sd_template_id) REFERENCES perm_owners(po_customer, po_template_id);
 ALTER TABLE scope_documents ADD CONSTRAINT scope_documents_scope_id_company_fkey FOREIGN KEY (sd_scope_id, sd_company) REFERENCES scope_sets(ss_id, ss_company);
 ALTER TABLE scope_sets ADD CONSTRAINT scope_sets_company_fkey FOREIGN KEY (ss_company) REFERENCES perm_company_spaces(pcs_company);
 ALTER TABLE scope_bindings ADD CONSTRAINT scope_bindings_action_fkey FOREIGN KEY (sb_action) REFERENCES scope_actions(sa_action);
 ALTER TABLE scope_bindings ADD CONSTRAINT scope_bindings_issuer_tag_fkey FOREIGN KEY (sb_issuer, sb_tag) REFERENCES perm_tags(pt_provider, pt_tag);
 ALTER TABLE scope_bindings ADD CONSTRAINT scope_bindings_scope_id_company_fkey FOREIGN KEY (sb_scope_id, sb_company) REFERENCES scope_sets(ss_id, ss_company);
 ALTER TABLE scope_ceilings ADD CONSTRAINT scope_ceilings_action_fkey FOREIGN KEY (sc_action) REFERENCES scope_actions(sa_action);
 ALTER TABLE scope_ceilings ADD CONSTRAINT scope_ceilings_scope_id_company_fkey FOREIGN KEY (sc_scope_id, sc_company) REFERENCES scope_sets(ss_id, ss_company);

 CREATE VIEW perm_company_access AS
  SELECT wm_legacy_workspace_key AS pca_company,
     wm_account_id AS pca_account_id,
     wm_invitation_id AS pca_invitation_id,
     wm_invited_by AS pca_invited_by,
     wm_accepted_at AS pca_accepted_at,
     wm_can_invite AS pca_can_invite
    FROM workspace_members
   WHERE (wm_legacy_workspace_key !~~ 'personal:%'::text)
   WITH LOCAL CHECK OPTION;

 CREATE VIEW perm_workspace_action_sources AS
  SELECT w.pwa_key_digest AS pwas_key_digest,
     m.company AS pwas_company,
     'direct'::text AS pwas_kind,
     m.company AS pwas_issuer,
     t.pta_tag AS pwas_tag,
     t.pta_action AS pwas_action
    FROM (((perm_web_accounts w(pwa_login, pwa_salt, pwa_verifier, pwa_key_digest, account_id)
      JOIN workspace_members m(company, account_id, wm_invitation_id, wm_invited_by, wm_accepted_at, wm_can_invite, wm_workspace_id) USING (account_id))
      JOIN perm_company_member_tags a(company, account_id, pcmt_tag) USING (company, account_id))
      JOIN perm_tag_actions t ON (((t.pta_provider = a.company) AND (t.pta_tag = a.pcmt_tag))))
   WHERE (m.wm_accepted_at IS NOT NULL)
 UNION ALL
  SELECT w.pwa_key_digest AS pwas_key_digest,
     a.pas_customer AS pwas_company,
     'team'::text AS pwas_kind,
     a.pas_provider AS pwas_issuer,
     t.pta_tag AS pwas_tag,
     t.pta_action AS pwas_action
    FROM (((((perm_web_accounts w
      JOIN perm_keys k ON ((k.pk_digest = w.pwa_key_digest)))
      JOIN perm_assignments a ON (((a.pas_provider = k.pk_provider) AND (a.pas_actor = k.pk_actor) AND (a.pas_customer = k.pk_customer))))
      JOIN perm_company_spaces s ON ((s.pcs_company = a.pas_customer)))
      JOIN perm_tag_actions t ON (((t.pta_provider = a.pas_provider) AND (t.pta_tag = a.pas_tag))))
      JOIN perm_delegations d ON (((d.pd_customer = a.pas_customer) AND (d.pd_provider = a.pas_provider) AND (d.pd_action = t.pta_action))));

 CREATE VIEW scope_allowed_docs AS
  SELECT s.ss_id AS sad_id,
     s.ss_company AS sad_company,
     o.po_template_id AS sad_template_id
    FROM (scope_sets s
      JOIN perm_owners o ON ((o.po_customer = s.ss_company)))
   WHERE ((o.po_trashed_at IS NULL) AND (s.ss_all_docs OR (EXISTS ( SELECT
            FROM scope_documents d
           WHERE ((d.sd_scope_id = s.ss_id) AND (d.sd_template_id = o.po_template_id))))));

 CREATE VIEW scope_paths AS
  SELECT p.pwas_key_digest AS sp_key_digest,
     p.pwas_company AS sp_company,
     p.pwas_kind AS sp_kind,
     p.pwas_issuer AS sp_issuer,
     p.pwas_tag AS sp_tag,
     b.sb_action AS sp_action,
     d.sad_template_id AS sp_template_id
    FROM (((perm_workspace_action_sources p
      JOIN scope_actions a ON ((a.sa_legacy_action = p.pwas_action)))
      JOIN scope_bindings b ON (((b.sb_company = p.pwas_company) AND (b.sb_issuer = p.pwas_issuer) AND (b.sb_tag = p.pwas_tag) AND (b.sb_action = a.sa_action))))
      JOIN scope_allowed_docs d ON ((d.sad_id = b.sb_scope_id)))
   WHERE ((p.pwas_kind = 'direct'::text) OR (EXISTS ( SELECT
            FROM (scope_ceilings c
              JOIN scope_allowed_docs allowed ON ((allowed.sad_id = c.sc_scope_id)))
           WHERE ((c.sc_company = p.pwas_company) AND (c.sc_issuer = p.pwas_issuer) AND (c.sc_action = b.sb_action) AND (allowed.sad_template_id = d.sad_template_id)))));

 CREATE VIEW permission_audit_facts AS
  SELECT m.wm_legacy_workspace_key AS paf_company,
     'member'::text AS paf_kind,
     m.wm_legacy_workspace_key AS paf_issuer,
     NULL::text AS paf_tag,
     w.pwa_login AS paf_login,
     (w.account_id)::text AS paf_account_id,
     NULL::text AS paf_document_id,
     NULL::text AS paf_document_name,
     NULL::text AS paf_capability,
         CASE
             WHEN (m.wm_accepted_at IS NULL) THEN 'pending'::text
             ELSE 'active'::text
         END AS paf_value
    FROM (workspace_members m(wm_legacy_workspace_key, account_id, wm_invitation_id, wm_invited_by, wm_accepted_at, wm_can_invite, wm_workspace_id)
      JOIN perm_web_accounts w(pwa_login, pwa_salt, pwa_verifier, pwa_key_digest, account_id) USING (account_id))
 UNION ALL
  SELECT a.pcmt_company AS paf_company,
     'assignment'::text AS paf_kind,
     a.pcmt_company AS paf_issuer,
     a.pcmt_tag AS paf_tag,
     w.pwa_login AS paf_login,
     (w.account_id)::text AS paf_account_id,
     NULL::text AS paf_document_id,
     NULL::text AS paf_document_name,
     NULL::text AS paf_capability,
     'direct'::text AS paf_value
    FROM (perm_company_member_tags a(pcmt_company, account_id, pcmt_tag)
      JOIN perm_web_accounts w(pwa_login, pwa_salt, pwa_verifier, pwa_key_digest, account_id) USING (account_id))
 UNION ALL
  SELECT a.pas_customer AS paf_company,
     'assignment'::text AS paf_kind,
     a.pas_provider AS paf_issuer,
     a.pas_tag AS paf_tag,
     COALESCE(w.pwa_login, a.pas_actor) AS paf_login,
     (w.pwa_account_id)::text AS paf_account_id,
     NULL::text AS paf_document_id,
     NULL::text AS paf_document_name,
     NULL::text AS paf_capability,
     'team'::text AS paf_value
    FROM ((perm_assignments a
      LEFT JOIN perm_keys k ON (((a.pas_customer = k.pk_customer) AND (a.pas_provider = k.pk_provider) AND (a.pas_actor = k.pk_actor))))
      LEFT JOIN perm_web_accounts w ON ((w.pwa_key_digest = k.pk_digest)))
 UNION ALL
  SELECT perm_tags.pt_provider AS paf_company,
     'tag'::text AS paf_kind,
     perm_tags.pt_provider AS paf_issuer,
     perm_tags.pt_tag AS paf_tag,
     NULL::text AS paf_login,
     NULL::text AS paf_account_id,
     NULL::text AS paf_document_id,
     NULL::text AS paf_document_name,
     NULL::text AS paf_capability,
     'defined'::text AS paf_value
    FROM perm_tags
 UNION ALL
  SELECT b.sb_company AS paf_company,
     'rule'::text AS paf_kind,
     b.sb_issuer AS paf_issuer,
     b.sb_tag AS paf_tag,
     NULL::text AS paf_login,
     NULL::text AS paf_account_id,
     d.sd_template_id AS paf_document_id,
     t.tpl_name AS paf_document_name,
     b.sb_action AS paf_capability,
         CASE
             WHEN s.ss_all_docs THEN 'all'::text
             ELSE 'selected'::text
         END AS paf_value
    FROM (((scope_bindings b
      JOIN scope_sets s ON ((s.ss_id = b.sb_scope_id)))
      LEFT JOIN scope_documents d ON ((d.sd_scope_id = b.sb_scope_id)))
      LEFT JOIN templates t ON ((t.tpl_id = d.sd_template_id)))
 UNION ALL
  SELECT d.pd_customer AS paf_company,
     'delegation'::text AS paf_kind,
     d.pd_provider AS paf_issuer,
     NULL::text AS paf_tag,
     NULL::text AS paf_login,
     NULL::text AS paf_account_id,
     NULL::text AS paf_document_id,
     NULL::text AS paf_document_name,
     d.pd_action AS paf_capability,
     'permitted'::text AS paf_value
    FROM perm_delegations d
 UNION ALL
  SELECT d.pd_customer AS paf_company,
     'teamRule'::text AS paf_kind,
     a.pta_provider AS paf_issuer,
     a.pta_tag AS paf_tag,
     NULL::text AS paf_login,
     NULL::text AS paf_account_id,
     NULL::text AS paf_document_id,
     NULL::text AS paf_document_name,
     a.pta_action AS paf_capability,
     'enabled'::text AS paf_value
    FROM (perm_tag_actions a
      JOIN perm_delegations d ON (((d.pd_provider = a.pta_provider) AND (d.pd_action = a.pta_action))))
 UNION ALL
  SELECT p.sp_company AS paf_company,
     'path'::text AS paf_kind,
     p.sp_issuer AS paf_issuer,
     p.sp_tag AS paf_tag,
     w.pwa_login AS paf_login,
     (w.pwa_account_id)::text AS paf_account_id,
     p.sp_template_id AS paf_document_id,
     t.tpl_name AS paf_document_name,
     p.sp_action AS paf_capability,
     p.sp_kind AS paf_value
    FROM (((scope_paths p(key_digest, sp_company, sp_kind, sp_issuer, sp_tag, sp_action, sp_template_id)
      JOIN perm_web_accounts w(pwa_login, pwa_salt, pwa_verifier, key_digest, pwa_account_id) USING (key_digest))
      JOIN templates t ON ((t.tpl_id = p.sp_template_id)))
      JOIN perm_owners o ON (((o.po_template_id = t.tpl_id) AND (o.po_trashed_at IS NULL))))
 UNION ALL
  SELECT a.company AS paf_company,
     'create'::text AS paf_kind,
     a.company AS paf_issuer,
     a.pcmt_tag AS paf_tag,
     w.pwa_login AS paf_login,
     (w.account_id)::text AS paf_account_id,
     NULL::text AS paf_document_id,
     NULL::text AS paf_document_name,
     'create'::text AS paf_capability,
     'direct'::text AS paf_value
    FROM (((perm_company_member_tags a(company, account_id, pcmt_tag)
      JOIN workspace_members m(company, account_id, wm_invitation_id, wm_invited_by, wm_accepted_at, wm_can_invite, wm_workspace_id) USING (company, account_id))
      JOIN perm_web_accounts w(pwa_login, pwa_salt, pwa_verifier, pwa_key_digest, account_id) USING (account_id))
      JOIN scope_bindings b ON ((((b.sb_company = a.company) AND (b.sb_issuer = a.company) AND (b.sb_tag = a.pcmt_tag)) AND (b.sb_action = 'create'::text))))
   WHERE (m.wm_accepted_at IS NOT NULL)
 UNION ALL
  SELECT a.company AS paf_company,
     'creator'::text AS paf_kind,
     a.company AS paf_issuer,
     a.pcmt_tag AS paf_tag,
     w.pwa_login AS paf_login,
     (w.account_id)::text AS paf_account_id,
     t.tpl_id AS paf_document_id,
     t.tpl_name AS paf_document_name,
     'creator'::text AS paf_capability,
     'create'::text AS paf_value
    FROM ((((((perm_company_member_tags a(company, account_id, pcmt_tag)
      JOIN workspace_members m(company, account_id, wm_invitation_id, wm_invited_by, wm_accepted_at, wm_can_invite, wm_workspace_id) USING (company, account_id))
      JOIN perm_web_accounts w(pwa_login, pwa_salt, pwa_verifier, pwa_key_digest, account_id) USING (account_id))
      JOIN scope_bindings b ON ((((b.sb_company = a.company) AND (b.sb_issuer = a.company) AND (b.sb_tag = a.pcmt_tag)) AND (b.sb_action = 'create'::text))))
      JOIN authoring_templates at ON ((at.at_principal = ((('company:'::text || a.company) || ':'::text) || (w.account_id)::text))))
      JOIN templates t ON ((t.tpl_id = at.at_template_id)))
      JOIN perm_owners o ON (((o.po_template_id = t.tpl_id) AND (o.po_customer = a.company) AND (o.po_trashed_at IS NULL))))
   WHERE (m.wm_accepted_at IS NOT NULL)
 UNION ALL
  SELECT o.po_customer AS paf_company,
     'reviewPolicy'::text AS paf_kind,
     o.po_customer AS paf_issuer,
     NULL::text AS paf_tag,
     NULL::text AS paf_login,
     NULL::text AS paf_account_id,
     t.tpl_id AS paf_document_id,
     t.tpl_name AS paf_document_name,
     'review'::text AS paf_capability,
         CASE
             WHEN o.po_review_required THEN 'required'::text
             ELSE 'optional'::text
         END AS paf_value
    FROM (perm_owners o
      JOIN templates t ON ((t.tpl_id = o.po_template_id)));

 CREATE FUNCTION bind_ezysuite_key_workspace() RETURNS trigger
     LANGUAGE plpgsql
     AS $$
   DECLARE canonical uuid;
   BEGIN
     SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.ek_company;
     IF NEW.ek_workspace_id IS NOT NULL AND NEW.ek_workspace_id<>canonical THEN
       RAISE EXCEPTION 'Workspace mismatch';
     END IF;
     NEW.ek_workspace_id=canonical;
     RETURN NEW;
   END $$;

 CREATE FUNCTION bind_perm_owners_workspace() RETURNS trigger
     LANGUAGE plpgsql
     AS $$
    DECLARE canonical uuid;
    BEGIN
     IF NEW.po_customer IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
     SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.po_customer;
     IF NEW.po_workspace_id IS NOT NULL AND NEW.po_workspace_id<>canonical THEN
      RAISE EXCEPTION 'Workspace mismatch';
     END IF;
     NEW.po_workspace_id=canonical;
     RETURN NEW;
    END $$;

 CREATE FUNCTION bind_perm_tags_workspace() RETURNS trigger
     LANGUAGE plpgsql
     AS $$
    DECLARE canonical uuid;
    BEGIN
     IF NEW.pt_provider IS NULL THEN RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502'; END IF;
     SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.pt_provider;
     IF NEW.pt_workspace_id IS NOT NULL AND NEW.pt_workspace_id<>canonical THEN
      RAISE EXCEPTION 'Workspace mismatch';
     END IF;
     NEW.pt_workspace_id=canonical;
     RETURN NEW;
    END $$;

 CREATE FUNCTION bind_workspace_member_uuid() RETURNS trigger
     LANGUAGE plpgsql
     AS $$
     DECLARE canonical uuid;
     BEGIN
       IF NEW.wm_legacy_workspace_key IS NULL THEN
         IF NEW.wm_workspace_id IS NULL THEN
           RAISE EXCEPTION 'Workspace required' USING ERRCODE='23502';
         END IF;
         SELECT ws_legacy_workspace_key INTO STRICT NEW.wm_legacy_workspace_key
         FROM workspaces WHERE ws_id=NEW.wm_workspace_id;
         RETURN NEW;
       END IF;

       SELECT ws_id INTO STRICT canonical FROM workspaces WHERE ws_legacy_workspace_key=NEW.wm_legacy_workspace_key;
       IF NEW.wm_workspace_id IS NOT NULL AND NEW.wm_workspace_id<>canonical THEN
         RAISE EXCEPTION 'Workspace mismatch';
       END IF;
       NEW.wm_workspace_id=canonical;
       RETURN NEW;
     END $$;

 CREATE FUNCTION clear_trashed_workspace_api_access() RETURNS trigger
     LANGUAGE plpgsql
     SET search_path FROM CURRENT
     AS $$
  BEGIN
    NEW.po_api_regrant_required := true;
    IF to_regclass(format('%I.scope_documents',current_schema())) IS NOT NULL THEN
      DELETE FROM scope_documents
      WHERE sd_company=NEW.po_customer AND sd_template_id=NEW.po_template_id;
    END IF;
    DELETE FROM workspace_api_key_grants g
    USING workspace_api_keys k JOIN workspaces w ON w.ws_id=k.wak_workspace_id
    WHERE g.wakg_key_id=k.wak_id
      AND w.ws_legacy_workspace_key=NEW.po_customer AND g.wakg_template_id=NEW.po_template_id;
    RETURN NEW;
  END;
  $$;

 CREATE FUNCTION perm_capture_writer() RETURNS trigger
     LANGUAGE plpgsql
     AS $$
    BEGIN
     INSERT INTO perm_draft_contributors(pdc_template_id,pdc_revision,pdc_account_id)
      SELECT NEW.aa_template_id,NEW.aa_revision,perm_writer(NEW.aa_principal)
      ON CONFLICT DO NOTHING;
     RETURN NEW;
    END $$;

 CREATE FUNCTION perm_review_blocked(doc text, rev integer, actor uuid) RETURNS boolean
     LANGUAGE sql STABLE
     AS $$
         SELECT EXISTS (
           SELECT FROM perm_owners o JOIN perm_company_spaces s ON s.pcs_company=o.po_customer
           JOIN perm_draft_contributors c ON c.pdc_template_id=o.po_template_id
           WHERE o.po_template_id=doc AND s.pcs_independent_review AND c.pdc_account_id=actor AND c.pdc_revision<=rev
             AND c.pdc_revision>COALESCE((
               SELECT max(b.ppb_revision) FROM perm_publication_boundaries b
               WHERE b.ppb_template_id=doc AND b.ppb_revision<rev
             ),0)
         )
       $$;

 CREATE FUNCTION perm_writer(p text) RETURNS SETOF uuid
     LANGUAGE sql STABLE
     AS $$
         SELECT w.pwa_account_id FROM perm_web_accounts w JOIN perm_company_spaces s
           ON p IN ('company:'||s.pcs_company||':'||w.pwa_account_id::text,
                    'company:'||s.pcs_company||':'||w.pwa_key_digest)
       $$;

 CREATE FUNCTION register_company_workspace() RETURNS trigger
     LANGUAGE plpgsql
     AS $$
       BEGIN
         IF NEW.pcs_company LIKE 'personal:%' THEN RAISE EXCEPTION 'Reserved personal workspace'; END IF;
         INSERT INTO workspaces(ws_legacy_workspace_key,ws_kind,ws_display_name)
           VALUES(NEW.pcs_company,'company',NEW.pcs_company)
           ON CONFLICT(ws_legacy_workspace_key) DO NOTHING;
         RETURN NEW;
       END $$;

 CREATE FUNCTION register_personal_workspace() RETURNS trigger
     LANGUAGE plpgsql
     AS $$
       DECLARE ws text:='personal:'||NEW.pwa_account_id;
       BEGIN
         INSERT INTO workspaces(ws_legacy_workspace_key,ws_kind,ws_personal_account_id,ws_display_name)
           VALUES(ws,'personal',NEW.pwa_account_id,NEW.pwa_login);
         INSERT INTO workspace_members(wm_legacy_workspace_key,wm_account_id,wm_invited_by,wm_accepted_at)
           VALUES(ws,NEW.pwa_account_id,NEW.pwa_account_id,now());
         RETURN NEW;
       END $$;

 CREATE TRIGGER perm_capture_saved AFTER INSERT ON authoring_audit FOR EACH ROW WHEN ((new.aa_operation = 'save'::text)) EXECUTE FUNCTION perm_capture_writer();

 CREATE TRIGGER register_company BEFORE INSERT ON perm_company_spaces FOR EACH ROW EXECUTE FUNCTION register_company_workspace();

 CREATE TRIGGER register_personal AFTER INSERT ON perm_web_accounts FOR EACH ROW EXECUTE FUNCTION register_personal_workspace();

 CREATE TRIGGER revoke_trashed_workspace_api_access BEFORE UPDATE OF po_trashed_at ON perm_owners FOR EACH ROW WHEN (((old.po_trashed_at IS NULL) AND (new.po_trashed_at IS NOT NULL))) EXECUTE FUNCTION clear_trashed_workspace_api_access();

 CREATE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON ezysuite_keys FOR EACH ROW EXECUTE FUNCTION bind_ezysuite_key_workspace();

 CREATE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON perm_owners FOR EACH ROW EXECUTE FUNCTION bind_perm_owners_workspace();

 CREATE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON perm_tags FOR EACH ROW EXECUTE FUNCTION bind_perm_tags_workspace();

 CREATE TRIGGER zz_workspace_uuid BEFORE INSERT OR UPDATE ON workspace_members FOR EACH ROW EXECUTE FUNCTION bind_workspace_member_uuid();

 -- Capability names are schema data. This migration grants none of them.
 INSERT INTO perm_actions(pa_action) VALUES
   ('view'),('edit'),('review'),('publish'),('create'),('docs.read'),('schema'),('render');
 INSERT INTO scope_actions(sa_action,sa_legacy_action) VALUES
   ('list','view'),('read','view'),('review','review'),('create','create'),
   ('edit','edit'),('versions','view'),('publish','publish'),('schema','schema'),('render','render');

 -- Retain existing company ownership from the canonical UUID already assigned
 -- by migration 033. Accounts, memberships, tags, grants and keys remain empty.
 INSERT INTO perm_company_spaces(pcs_company)
 SELECT ws_legacy_workspace_key FROM workspaces WHERE ws_kind='company';
 INSERT INTO perm_owners(po_template_id,po_customer,po_workspace_id)
 SELECT t.tpl_id,w.ws_legacy_workspace_key,w.ws_id
 FROM templates t JOIN workspaces w ON w.ws_id=t.tpl_workspace_id
 WHERE w.ws_kind='company'
 ON CONFLICT (po_template_id) DO NOTHING;
END;
$workspace$;
