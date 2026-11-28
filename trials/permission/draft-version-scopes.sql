INSERT INTO scope_actions(action,legacy_action) VALUES ('edit','edit'),('versions','view') ON CONFLICT DO NOTHING;
