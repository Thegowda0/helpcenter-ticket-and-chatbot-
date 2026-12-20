CREATE TABLE support_team_notification_settings (
  principal_id TEXT PRIMARY KEY NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,
  notify_mode TEXT NOT NULL DEFAULT 'all' CHECK (notify_mode IN ('all','mentions','off')),
  desktop_alerts_enabled INTEGER NOT NULL DEFAULT 1 CHECK (desktop_alerts_enabled IN (0,1)),
  sound_alerts_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sound_alerts_enabled IN (0,1)),
  updated_at TEXT NOT NULL
);

CREATE INDEX idx_support_team_notification_settings_mode
  ON support_team_notification_settings(notify_mode,desktop_alerts_enabled,principal_id);
