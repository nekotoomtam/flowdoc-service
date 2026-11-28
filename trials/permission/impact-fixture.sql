CREATE TABLE impact_visibility(digest text REFERENCES perm_keys ON DELETE CASCADE,customer text,PRIMARY KEY(digest,customer));
CREATE TABLE impact_history(id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,changed_at timestamptz DEFAULT now(),provider text,actor text,tag text,action text,impact jsonb);
INSERT INTO perm_members VALUES ('P','Owner'),('P','Nid');
INSERT INTO perm_tags VALUES ('P','backup');
INSERT INTO perm_tag_actions VALUES ('P','backup','review');
INSERT INTO perm_delegations VALUES ('B','P','view'),('B','P','review');
INSERT INTO perm_assignments VALUES ('P','May','A','reviewer'),('P','May','A','backup'),('P','Nid','B','reviewer');
INSERT INTO perm_provider_tag_editor_actions VALUES ('P','Owner','review');
