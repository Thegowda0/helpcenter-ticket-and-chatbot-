CREATE TABLE support_team_presence (
  principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,
  client_id TEXT NOT NULL,
  conversation_id TEXT REFERENCES support_team_conversations(conversation_id) ON DELETE SET NULL,
  last_seen_at TEXT NOT NULL,
  typing_until_at TEXT,
  PRIMARY KEY (principal_id, client_id),
  CHECK (length(client_id) BETWEEN 8 AND 128),
  CHECK (typing_until_at IS NULL OR conversation_id IS NOT NULL)
);

CREATE INDEX idx_support_team_presence_principal_seen
  ON support_team_presence(principal_id, last_seen_at DESC);

CREATE INDEX idx_support_team_presence_conversation_typing
  ON support_team_presence(conversation_id, principal_id, typing_until_at);