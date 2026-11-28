CREATE TABLE perm_members (
    provider text NOT NULL, actor text NOT NULL, PRIMARY KEY (provider, actor)
);
CREATE TABLE perm_keys (
    digest text PRIMARY KEY, actor text NOT NULL, provider text NOT NULL, customer text NOT NULL,
    allow_edit boolean NOT NULL DEFAULT false,
    FOREIGN KEY (provider, actor) REFERENCES perm_members ON DELETE CASCADE
);
CREATE TABLE perm_owners (
    template_id text PRIMARY KEY REFERENCES templates(id), customer text NOT NULL
);
CREATE TABLE perm_delegations (
    customer text NOT NULL, provider text NOT NULL, action text NOT NULL CHECK (action IN ('view','edit')),
    PRIMARY KEY (customer, provider, action)
);
CREATE TABLE perm_tags (
    provider text NOT NULL, tag text NOT NULL, PRIMARY KEY (provider, tag)
);
CREATE TABLE perm_tag_actions (
    provider text NOT NULL, tag text NOT NULL, action text NOT NULL CHECK (action IN ('view','edit')),
    PRIMARY KEY (provider, tag, action),
    FOREIGN KEY (provider, tag) REFERENCES perm_tags ON DELETE CASCADE
);
CREATE TABLE perm_assignments (
    provider text NOT NULL, actor text NOT NULL, customer text NOT NULL, tag text NOT NULL,
    PRIMARY KEY (provider, actor, customer, tag),
    FOREIGN KEY (provider, actor) REFERENCES perm_members ON DELETE CASCADE,
    FOREIGN KEY (provider, tag) REFERENCES perm_tags ON DELETE CASCADE
);
