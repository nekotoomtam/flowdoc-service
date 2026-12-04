-- Workspace-owned category labels and evidence used by the EzySuite catalog.
CREATE TABLE template_catalog_categories (
 tcc_workspace_id uuid NOT NULL REFERENCES workspaces(ws_id),
 tcc_id text NOT NULL CHECK (tcc_id ~ '^[a-z0-9][a-z0-9_-]{0,63}$' AND tcc_id <> 'unassigned'),
 tcc_name text NOT NULL CHECK (length(btrim(tcc_name)) BETWEEN 1 AND 120),
 PRIMARY KEY (tcc_workspace_id,tcc_id)
);

ALTER TABLE templates ADD COLUMN tpl_catalog_category_id text,
 ADD CHECK (tpl_catalog_category_id IS NULL OR tpl_workspace_id IS NOT NULL),
 ADD FOREIGN KEY (tpl_workspace_id,tpl_catalog_category_id)
 REFERENCES template_catalog_categories(tcc_workspace_id,tcc_id);

ALTER TABLE template_versions ADD COLUMN tv_source_draft_revision integer
 CHECK (tv_source_draft_revision > 0);

ALTER TABLE template_current ADD COLUMN tc_catalog_check text,
 ADD COLUMN tc_catalog_checked_revision integer,
 ADD CHECK (
   (tc_catalog_check IS NULL AND tc_catalog_checked_revision IS NULL)
   OR (tc_catalog_check IS NOT NULL AND tc_catalog_check IN ('ready','blocked')
       AND tc_catalog_checked_revision IS NOT NULL AND tc_catalog_checked_revision > 0
       AND tc_catalog_checked_revision <= tc_revision)
 );
