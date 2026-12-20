CREATE TABLE support_team_conversations (
  conversation_id TEXT PRIMARY KEY NOT NULL,
  conversation_type TEXT NOT NULL CHECK(conversation_type IN ('direct','group')),
  name TEXT,
  direct_key TEXT,
  status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','archived')),
  created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  last_message_sequence INTEGER NOT NULL DEFAULT 0 CHECK(last_message_sequence >= 0),
  message_count INTEGER NOT NULL DEFAULT 0 CHECK(message_count >= 0),
  last_message_at TEXT NOT NULL,
  last_message_preview TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(
    (conversation_type='direct' AND name IS NULL AND direct_key IS NOT NULL)
    OR
    (conversation_type='group' AND name IS NOT NULL AND length(name) BETWEEN 1 AND 100 AND direct_key IS NULL)
  )
);

CREATE UNIQUE INDEX idx_support_team_direct_key
  ON support_team_conversations(direct_key)
  WHERE direct_key IS NOT NULL;
CREATE INDEX idx_support_team_conversations_activity
  ON support_team_conversations(status,last_message_at DESC,conversation_id DESC);

CREATE UNIQUE INDEX idx_support_team_active_owner_unique
  ON support_team_members(conversation_id) WHERE member_role='owner' AND left_at IS NULL;

CREATE TABLE support_team_members (
  conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
  principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  member_role TEXT NOT NULL DEFAULT 'member' CHECK(member_role IN ('owner','moderator','member')),
  added_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  joined_at TEXT NOT NULL,
  left_at TEXT,
  last_read_sequence INTEGER NOT NULL DEFAULT 0 CHECK(last_read_sequence >= 0),
  PRIMARY KEY(conversation_id,principal_id)
);

CREATE INDEX idx_support_team_members_principal
  ON support_team_members(principal_id,left_at,conversation_id);
CREATE INDEX idx_support_team_members_conversation
  ON support_team_members(conversation_id,left_at,joined_at);

CREATE TABLE support_team_messages (
  message_id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
  sequence INTEGER NOT NULL CHECK(sequence > 0),
  sender_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  client_message_id TEXT NOT NULL,
  body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 8000),
  reply_to_message_id TEXT REFERENCES support_team_messages(message_id) ON DELETE SET NULL,
  created_at TEXT NOT NULL,
  edited_at TEXT,
  deleted_at TEXT,
  UNIQUE(conversation_id,sequence),
  UNIQUE(conversation_id,sender_principal_id,client_message_id)
);

CREATE INDEX idx_support_team_messages_conversation
  ON support_team_messages(conversation_id,sequence DESC);
CREATE INDEX idx_support_team_messages_sender
  ON support_team_messages(sender_principal_id,created_at DESC);

CREATE TABLE support_team_mentions (
  message_id TEXT NOT NULL REFERENCES support_team_messages(message_id) ON DELETE CASCADE,
  conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE CASCADE,
  principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,
  created_at TEXT NOT NULL,
  PRIMARY KEY(message_id,principal_id)
);

CREATE INDEX idx_support_team_mentions_principal
  ON support_team_mentions(principal_id,created_at DESC);

CREATE TABLE support_team_member_events (
  event_id TEXT PRIMARY KEY NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
  actor_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  target_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
  event_type TEXT NOT NULL CHECK(event_type IN ('added','removed','left','role_changed')),
  created_at TEXT NOT NULL
);

CREATE INDEX idx_support_team_member_events_conversation
  ON support_team_member_events(conversation_id,created_at DESC);
