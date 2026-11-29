-- Company-level capability. Only direct company assignments can grant creation.
INSERT INTO perm_actions(action) VALUES ('create') ON CONFLICT DO NOTHING;
INSERT INTO scope_actions(action,legacy_action) VALUES ('create','create') ON CONFLICT DO NOTHING;
