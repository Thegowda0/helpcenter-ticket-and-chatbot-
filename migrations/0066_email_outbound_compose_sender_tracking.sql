ALTER TABLE support_email_messages
  ADD COLUMN sender_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE SET NULL;


CREATE INDEX idx_support_email_messages_sender_sent
  ON support_email_messages(sender_principal_id,send_status,created_at DESC,thread_id);
