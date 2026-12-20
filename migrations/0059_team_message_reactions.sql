CREATE TABLE support_team_reactions (
  message_id TEXT NOT NULL REFERENCES support_team_messages(message_id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,
  emoji TEXT NOT NULL CHECK(emoji IN ('👍','❤️','😂','👀','🎉','✅','🙏')),
  created_at TEXT NOT NULL,
  PRIMARY KEY(message_id,principal_id,emoji)
);

CREATE INDEX idx_support_team_reactions_message
  ON support_team_reactions(message_id,emoji);
