CREATE TABLE permission_audit_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company text NOT NULL,
  changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  actor_id text NOT NULL,
  actor_name text NOT NULL,
  action text NOT NULL,
  subject jsonb NOT NULL,
  before_rows jsonb NOT NULL,
  after_rows jsonb NOT NULL,
  member_names text[] NOT NULL,
  document_ids text[] NOT NULL
);
CREATE INDEX permission_audit_company_cursor ON permission_audit_events(company,id DESC);
CREATE INDEX permission_audit_members ON permission_audit_events USING gin(member_names);
CREATE INDEX permission_audit_documents ON permission_audit_events USING gin(document_ids);

-- Names and IDs are captured in the event by the writer, independently of later
-- renames, tag removal, document deletion or a user's membership ending.
CREATE VIEW permission_audit_facts(company,kind,issuer,tag,login,account_id,document_id,document_name,capability,value) AS
 SELECT m.company,'member'::text,m.company,NULL::text,w.login,w.account_id::text,NULL::text,NULL::text,NULL::text,
   (CASE WHEN accepted_at IS NULL THEN 'pending' ELSE 'active' END)
 FROM perm_company_access m JOIN perm_web_accounts w USING(account_id)
 UNION ALL
 SELECT a.company,'assignment',a.company,a.tag,w.login,w.account_id::text,NULL,NULL,NULL,'direct'
 FROM perm_company_member_tags a JOIN perm_web_accounts w USING(account_id)
 UNION ALL
 SELECT a.customer,'assignment',a.provider,a.tag,coalesce(w.login,a.actor),w.account_id::text,NULL,NULL,NULL,'team'
 FROM perm_assignments a LEFT JOIN perm_keys k ON (a.customer,a.provider,a.actor)=(k.customer,k.provider,k.actor)
 LEFT JOIN perm_web_accounts w ON w.key_digest=k.digest
 UNION ALL
 SELECT provider,'tag',provider,tag,NULL,NULL,NULL,NULL,NULL,'defined' FROM perm_tags
 UNION ALL
 SELECT b.company,'rule',b.issuer,b.tag,NULL,NULL,d.template_id,t.name,b.action,
   CASE WHEN s.all_docs THEN 'all' ELSE 'selected' END
 FROM scope_bindings b JOIN scope_sets s ON s.id=b.scope_id LEFT JOIN scope_documents d ON d.scope_id=b.scope_id
 LEFT JOIN templates t ON t.id=d.template_id
 UNION ALL
 SELECT d.customer,'delegation',d.provider,NULL,NULL,NULL,NULL,NULL,d.action,'permitted' FROM perm_delegations d
 UNION ALL
 SELECT d.customer,'teamRule',a.provider,a.tag,NULL,NULL,NULL,NULL,a.action,'enabled'
 FROM perm_tag_actions a JOIN perm_delegations d ON (d.provider,d.action)=(a.provider,a.action)
 UNION ALL
 SELECT p.company,'path',p.issuer,p.tag,w.login,w.account_id::text,p.template_id,t.name,p.action,p.kind
 FROM scope_paths p JOIN perm_web_accounts w USING(key_digest) JOIN templates t ON t.id=p.template_id
 JOIN perm_owners o ON o.template_id=t.id AND o.trashed_at IS NULL
 UNION ALL
 SELECT a.company,'create',a.company,a.tag,w.login,w.account_id::text,NULL,NULL,'create','direct'
 FROM perm_company_member_tags a JOIN perm_company_access m USING(company,account_id) JOIN perm_web_accounts w USING(account_id)
 JOIN scope_bindings b ON (b.company,b.issuer,b.tag)=(a.company,a.company,a.tag) AND b.action='create'
 WHERE m.accepted_at IS NOT NULL
 UNION ALL
 SELECT a.company,'creator',a.company,a.tag,w.login,w.account_id::text,t.id,t.name,'creator','create'
 FROM perm_company_member_tags a JOIN perm_company_access m USING(company,account_id) JOIN perm_web_accounts w USING(account_id)
 JOIN scope_bindings b ON (b.company,b.issuer,b.tag)=(a.company,a.company,a.tag) AND b.action='create'
 JOIN authoring_templates at ON at.principal='company:'||a.company||':'||w.account_id::text
 JOIN templates t ON t.id=at.template_id JOIN perm_owners o ON o.template_id=t.id AND o.customer=a.company AND o.trashed_at IS NULL
 WHERE m.accepted_at IS NOT NULL
 UNION ALL
 SELECT o.customer,'reviewPolicy',o.customer,NULL,NULL,NULL,t.id,t.name,'review',CASE WHEN o.review_required THEN 'required' ELSE 'optional' END
 FROM perm_owners o JOIN templates t ON t.id=o.template_id;
