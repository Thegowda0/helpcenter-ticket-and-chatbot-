CREATE TABLE support_team_attachments (
  attachment_id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
  message_id TEXT REFERENCES support_team_messages(message_id) ON DELETE RESTRICT,
  uploaded_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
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
  status TEXT NOT NULL DEFAULT 'staged' CHECK(status IN ('staged','attached','deleted','orphaned')),
  expires_at TEXT,
  created_at TEXT NOT NULL,
  attached_at TEXT,
  deleted_at TEXT
);

CREATE INDEX idx_support_team_attachments_message
  ON support_team_attachments(message_id,created_at);

CREATE INDEX idx_support_team_attachments_scan
  ON support_team_attachments(scan_status,scan_next_attempt_at,scan_lease_expires_at,created_at);

CREATE INDEX idx_support_team_attachments_cleanup
  ON support_team_attachments(status,expires_at,created_at);

CREATE TABLE support_team_attachment_scan_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  attachment_id TEXT NOT NULL REFERENCES support_team_attachments(attachment_id) ON DELETE RESTRICT,
  attempt_number INTEGER NOT NULL CHECK(attempt_number > 0),
  outcome TEXT NOT NULL CHECK(outcome IN ('clean','rejected','failed')),
  error_code TEXT,
  scanner_sha256 TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX idx_support_team_attachment_scan_events_attachment
  ON support_team_attachment_scan_events(attachment_id,created_at DESC);
