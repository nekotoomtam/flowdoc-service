BEGIN;
INSERT INTO perm_actions(action) VALUES ('schema') ON CONFLICT DO NOTHING;
INSERT INTO scope_actions(action,legacy_action) VALUES ('schema','schema') ON CONFLICT DO NOTHING;
COMMIT;
