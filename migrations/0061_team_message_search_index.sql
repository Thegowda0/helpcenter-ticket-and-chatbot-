CREATE INDEX idx_support_team_messages_created
  ON support_team_messages(created_at DESC,message_id DESC);
