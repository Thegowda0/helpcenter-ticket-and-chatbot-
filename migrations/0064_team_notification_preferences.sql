CREATE TABLE support_team_notification_preferences (
  conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
  principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  muted_until_at TEXT,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (conversation_id,principal_id)
);

CREATE INDEX idx_support_team_notification_preferences_principal
  ON support_team_notification_preferences(principal_id,muted_until_at,conversation_id);
