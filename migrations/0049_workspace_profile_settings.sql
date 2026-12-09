CREATE TABLE support_workspace_settings (
  setting_id TEXT PRIMARY KEY NOT NULL CHECK (setting_id='default'),
  organization_name TEXT NOT NULL CHECK (length(organization_name) BETWEEN 2 AND 120),
  support_email TEXT NOT NULL DEFAULT '' CHECK (length(support_email) <= 254),
  support_website TEXT NOT NULL DEFAULT '' CHECK (length(support_website) <= 300),
  timezone TEXT NOT NULL DEFAULT 'UTC' CHECK (length(timezone) BETWEEN 1 AND 80),
  version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  updated_at TEXT NOT NULL
);
