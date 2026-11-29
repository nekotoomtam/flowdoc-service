-- Opt-in permission lab. An absent binding or ceiling grants no document access.
CREATE UNIQUE INDEX scope_owner_pair ON perm_owners(customer,template_id);
CREATE TABLE scope_sets (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 company text NOT NULL REFERENCES perm_company_spaces(company),
 all_docs boolean NOT NULL, UNIQUE(id,company)
);
CREATE TABLE scope_documents (
 scope_id bigint NOT NULL, company text NOT NULL, template_id text NOT NULL,
 PRIMARY KEY(scope_id,template_id),
 FOREIGN KEY(scope_id,company) REFERENCES scope_sets(id,company),
 FOREIGN KEY(company,template_id) REFERENCES perm_owners(customer,template_id)
);
CREATE TABLE scope_actions (
 action text PRIMARY KEY, legacy_action text NOT NULL REFERENCES perm_actions(action)
);
INSERT INTO scope_actions VALUES ('list','view'),('read','view'),('review','review');
CREATE TABLE scope_bindings (
 company text NOT NULL, issuer text NOT NULL, tag text NOT NULL, action text NOT NULL REFERENCES scope_actions,
 scope_id bigint NOT NULL, PRIMARY KEY(company,issuer,tag,action),
 FOREIGN KEY(scope_id,company) REFERENCES scope_sets(id,company),
 FOREIGN KEY(issuer,tag) REFERENCES perm_tags(provider,tag)
);
CREATE TABLE scope_ceilings (
 company text NOT NULL, issuer text NOT NULL, action text NOT NULL REFERENCES scope_actions,
 scope_id bigint NOT NULL, PRIMARY KEY(company,issuer,action),
 FOREIGN KEY(scope_id,company) REFERENCES scope_sets(id,company)
);
CREATE VIEW scope_allowed_docs AS
 SELECT s.id,s.company,o.template_id FROM scope_sets s JOIN perm_owners o ON o.customer=s.company
 WHERE s.all_docs OR EXISTS(SELECT FROM scope_documents d WHERE d.scope_id=s.id AND d.template_id=o.template_id);
CREATE VIEW scope_paths AS
 SELECT p.key_digest,p.company,p.kind,p.issuer,p.tag,b.action,d.template_id
 FROM perm_workspace_action_sources p
 JOIN scope_actions a ON a.legacy_action=p.action
 JOIN scope_bindings b ON (b.company,b.issuer,b.tag,b.action)=(p.company,p.issuer,p.tag,a.action)
 JOIN scope_allowed_docs d ON d.id=b.scope_id
 WHERE p.kind='direct' OR EXISTS (SELECT FROM scope_ceilings c JOIN scope_allowed_docs allowed ON allowed.id=c.scope_id
 WHERE (c.company,c.issuer,c.action,allowed.template_id)=(p.company,p.issuer,b.action,d.template_id));
