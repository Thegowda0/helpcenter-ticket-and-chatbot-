CREATE TABLE support_team_message_pins (
  conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
  message_id TEXT NOT NULL REFERENCES support_team_messages(message_id) ON DELETE RESTRICT,
  pinned_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  pinned_at TEXT NOT NULL,
  PRIMARY KEY(conversation_id,message_id)
);

CREATE INDEX idx_support_team_message_pins_conversation
  ON support_team_message_pins(conversation_id,pinned_at DESC,message_id);

CREATE TABLE support_team_saved_conversations (
  conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
  principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  saved_at TEXT NOT NULL,
  PRIMARY KEY(conversation_id,principal_id)
);

CREATE INDEX idx_support_team_saved_conversations_principal
  ON support_team_saved_conversations(principal_id,saved_at DESC,conversation_id);
