ALTER TABLE support_email_messages
  ADD COLUMN sender_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE SET NULL;

UPDATE support_email_messages
   SET sender_principal_id=(
     SELECT assigned_agent_principal_id FROM support_email_threads
      WHERE support_email_threads.thread_id=support_email_messages.thread_id
   )
 WHERE direction='outbound' AND sender_principal_id IS NULL;

CREATE INDEX idx_support_email_messages_sender_sent
  ON support_email_messages(sender_principal_id,send_status,created_at DESC,thread_id);
