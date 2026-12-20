CREATE TABLE support_email_mailboxes (
  mailbox_id TEXT PRIMARY KEY NOT NULL,
  email_address TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),
  assignment_mode TEXT NOT NULL DEFAULT 'automatic' CHECK(assignment_mode IN ('automatic','manual')),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
  created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE support_email_threads (
  thread_id TEXT PRIMARY KEY NOT NULL,
  mailbox_id TEXT NOT NULL REFERENCES support_email_mailboxes(mailbox_id) ON DELETE RESTRICT,
  requester_email TEXT NOT NULL,
  requester_name TEXT,
  subject TEXT NOT NULL,
  normalized_subject TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed','archived')),
  assigned_agent_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  assigned_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  message_count INTEGER NOT NULL DEFAULT 0 CHECK(message_count >= 0),
  last_message_at TEXT NOT NULL,
  last_message_preview TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE support_email_messages (
  message_id TEXT PRIMARY KEY NOT NULL,
  thread_id TEXT NOT NULL REFERENCES support_email_threads(thread_id) ON DELETE RESTRICT,
  mailbox_id TEXT NOT NULL REFERENCES support_email_mailboxes(mailbox_id) ON DELETE RESTRICT,
  direction TEXT NOT NULL CHECK(direction IN ('inbound','outbound')),
  internet_message_id TEXT,
  client_message_id TEXT,
  in_reply_to TEXT,
  references_json TEXT NOT NULL DEFAULT '[]',
  sender_email TEXT NOT NULL,
  sender_name TEXT,
  to_json TEXT NOT NULL DEFAULT '[]',
  cc_json TEXT NOT NULL DEFAULT '[]',
  subject TEXT NOT NULL,
  text_body TEXT NOT NULL DEFAULT '',
  html_body TEXT NOT NULL DEFAULT '',
  send_status TEXT NOT NULL DEFAULT 'received' CHECK(send_status IN ('received','queued','sent','failed')),
  provider_message_id TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(mailbox_id,internet_message_id),
  UNIQUE(mailbox_id,client_message_id)
);

CREATE TABLE support_email_attachments (
  attachment_id TEXT PRIMARY KEY NOT NULL,
  message_id TEXT NOT NULL REFERENCES support_email_messages(message_id) ON DELETE RESTRICT,
  object_key TEXT NOT NULL UNIQUE,
  file_name TEXT NOT NULL,
  content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK(byte_size BETWEEN 1 AND 10485760),
  sha256_hex TEXT NOT NULL CHECK(length(sha256_hex)=64),
  scan_status TEXT NOT NULL DEFAULT 'pending' CHECK(scan_status IN ('pending','clean','rejected','error')),
  scan_attempts INTEGER NOT NULL DEFAULT 0 CHECK(scan_attempts >= 0),
  scan_next_attempt_at TEXT,
  scan_lease_token TEXT,
  scan_lease_expires_at TEXT,
  scan_last_error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE support_email_thread_reads (
  thread_id TEXT NOT NULL REFERENCES support_email_threads(thread_id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,
  last_read_at TEXT NOT NULL,
  PRIMARY KEY(thread_id,principal_id)
);

CREATE TABLE support_email_assignment_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  thread_id TEXT NOT NULL REFERENCES support_email_threads(thread_id) ON DELETE RESTRICT,
  actor_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  previous_agent_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  assigned_agent_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  assignment_type TEXT NOT NULL CHECK(assignment_type IN ('automatic','manual','claim','unassign')),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_support_email_threads_mailbox_activity
  ON support_email_threads(mailbox_id,status,last_message_at DESC,thread_id DESC);
CREATE INDEX idx_support_email_threads_assignee_activity
  ON support_email_threads(assigned_agent_principal_id,status,last_message_at DESC,thread_id DESC);
CREATE INDEX idx_support_email_messages_thread
  ON support_email_messages(thread_id,created_at,message_id);
CREATE INDEX idx_support_email_messages_internet_id
  ON support_email_messages(mailbox_id,internet_message_id);
CREATE INDEX idx_support_email_attachments_message
  ON support_email_attachments(message_id);
CREATE INDEX idx_support_email_attachment_scan
  ON support_email_attachments(scan_status,scan_next_attempt_at,scan_lease_expires_at,created_at);
CREATE INDEX idx_support_email_assignments_thread
  ON support_email_assignment_events(thread_id,created_at DESC);
