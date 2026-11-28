CREATE TABLE perm_actions (action text PRIMARY KEY);
INSERT INTO perm_actions VALUES ('view'), ('edit'), ('review'), ('publish');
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
    customer text NOT NULL, provider text NOT NULL, action text NOT NULL REFERENCES perm_actions(action),
    PRIMARY KEY (customer, provider, action)
);
CREATE TABLE perm_tags (
    provider text NOT NULL, tag text NOT NULL, PRIMARY KEY (provider, tag)
);
CREATE TABLE perm_tag_actions (
    provider text NOT NULL, tag text NOT NULL, action text NOT NULL REFERENCES perm_actions(action),
    PRIMARY KEY (provider, tag, action),
    FOREIGN KEY (provider, tag) REFERENCES perm_tags ON DELETE CASCADE
);
CREATE TABLE perm_assignments (
    provider text NOT NULL, actor text NOT NULL, customer text NOT NULL, tag text NOT NULL,
    PRIMARY KEY (provider, actor, customer, tag),
    FOREIGN KEY (provider, actor) REFERENCES perm_members ON DELETE CASCADE,
    FOREIGN KEY (provider, tag) REFERENCES perm_tags ON DELETE CASCADE
);

-- Explicit opt-in per key; ordinary document keys cannot administer permissions.
CREATE TABLE perm_management_keys (
    digest text PRIMARY KEY REFERENCES perm_keys ON DELETE CASCADE,
    assign_tags boolean NOT NULL DEFAULT false,
    edit_provider_tags boolean NOT NULL DEFAULT false
);
CREATE TABLE perm_assignable_actions (
    provider text NOT NULL, actor text NOT NULL, customer text NOT NULL, action text NOT NULL,
    PRIMARY KEY (provider, actor, customer, action),
    FOREIGN KEY (provider, actor) REFERENCES perm_members ON DELETE CASCADE,
    FOREIGN KEY (customer, provider, action) REFERENCES perm_delegations ON DELETE CASCADE
);
-- Adding an action to a shared tag affects current and future assignments across customers.
CREATE TABLE perm_provider_tag_editor_actions (
    provider text NOT NULL, actor text NOT NULL, action text NOT NULL REFERENCES perm_actions,
    PRIMARY KEY (provider, actor, action),
    FOREIGN KEY (provider, actor) REFERENCES perm_members ON DELETE CASCADE
);
