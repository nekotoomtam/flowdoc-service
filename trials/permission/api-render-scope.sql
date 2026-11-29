BEGIN;
INSERT INTO perm_actions(action) VALUES ('render') ON CONFLICT DO NOTHING;
INSERT INTO scope_actions(action,legacy_action) VALUES ('render','render') ON CONFLICT DO NOTHING;
COMMIT;
