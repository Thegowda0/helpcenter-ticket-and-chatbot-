import type { Migration } from "./migrations";

/** Versioned D1 schema. Legacy source mappings are retained for a safe staged migration. */
export const migrations: readonly Migration[] = [
  {
    id: "0001_identity_core",
    statements: [
      `CREATE TABLE support_principals (
        principal_id TEXT PRIMARY KEY NOT NULL,
        principal_type TEXT NOT NULL CHECK (principal_type IN ('customer', 'agent', 'admin', 'service')),
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'suspended', 'closed')),
        display_name TEXT,
        email_normalized TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_support_principals_type_status ON support_principals (principal_type, status)`,
      `CREATE TABLE external_identities (
        identity_id TEXT PRIMARY KEY NOT NULL,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        provider TEXT NOT NULL CHECK (provider = 'wordpress'),
        external_subject TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (provider, external_subject),
        UNIQUE (provider, principal_id)
      )`,
      `CREATE INDEX idx_external_identities_principal ON external_identities (principal_id)`,
      `CREATE TABLE principal_roles (
        assignment_id TEXT PRIMARY KEY NOT NULL,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        role TEXT NOT NULL CHECK (role IN ('customer', 'agent', 'supervisor', 'admin')),
        granted_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        granted_at TEXT NOT NULL,
        revoked_at TEXT
      )`,
      `CREATE UNIQUE INDEX idx_principal_roles_active_unique
        ON principal_roles (principal_id, role) WHERE revoked_at IS NULL`,
      `CREATE INDEX idx_principal_roles_principal_active ON principal_roles (principal_id, revoked_at)`,
    ],
  },
  {
    id: "0002_auth_sessions",
    statements: [
      `CREATE TABLE wp_assertion_nonces (
        issuer TEXT NOT NULL,
        nonce TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER NOT NULL,
        PRIMARY KEY (issuer, nonce)
      )`,
      `CREATE INDEX idx_wp_assertion_nonces_expiry ON wp_assertion_nonces (expires_at)`,
      `CREATE TABLE support_sessions (
        session_id TEXT PRIMARY KEY NOT NULL,
        token_hash TEXT NOT NULL UNIQUE,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        issued_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        revoked_at INTEGER,
        last_seen_at INTEGER NOT NULL
      )`,
      `CREATE INDEX idx_support_sessions_principal_active
        ON support_sessions (principal_id, expires_at, revoked_at)`,
      `CREATE INDEX idx_support_sessions_expiry ON support_sessions (expires_at)`,
    ],
  },
  {
    id: "0003_support_domain",
    statements: [
      `CREATE TABLE support_conversations (
        conversation_id TEXT PRIMARY KEY NOT NULL,
        principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        conversation_type TEXT NOT NULL CHECK (conversation_type IN ('ai', 'human')),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'closed', 'converted', 'archived')),
        title TEXT NOT NULL DEFAULT 'New conversation',
        visitor_key_hash TEXT,
        origin_ticket_id TEXT,
        last_committed_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_committed_sequence >= 0),
        message_count INTEGER NOT NULL DEFAULT 0 CHECK (message_count >= 0),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_support_conversations_principal_updated ON support_conversations (principal_id, updated_at DESC)`,
      `CREATE INDEX idx_support_conversations_visitor_updated ON support_conversations (visitor_key_hash, updated_at DESC)`,
      `CREATE INDEX idx_support_conversations_status_updated ON support_conversations (status, updated_at DESC)`,
      `CREATE TABLE support_tickets (
        ticket_id TEXT PRIMARY KEY NOT NULL,
        ticket_number TEXT NOT NULL UNIQUE,
        customer_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        guest_key_hash TEXT,
        origin_ai_conversation_id TEXT REFERENCES support_conversations(conversation_id) ON DELETE RESTRICT,
        human_conversation_id TEXT REFERENCES support_conversations(conversation_id) ON DELETE RESTRICT,
        subject TEXT NOT NULL,
        initial_concern TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'pending_email', 'active', 'waiting_agent', 'waiting_customer', 'closed', 'archived', 'converted')),
        priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
        assigned_agent_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        assigned_agent_name_snapshot TEXT,
        accepted_at TEXT,
        agent_connected_at TEXT,
        first_response_at TEXT,
        resolved_at TEXT,
        closed_at TEXT,
        closed_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        first_response_due_at TEXT,
        resolution_due_at TEXT,
        last_activity_at TEXT NOT NULL,
        last_committed_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_committed_sequence >= 0),
        unread_customer_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_customer_count >= 0),
        unread_agent_count INTEGER NOT NULL DEFAULT 0 CHECK (unread_agent_count >= 0),
        legacy_ticket_id TEXT,
        legacy_source TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_support_tickets_status_activity ON support_tickets (status, last_activity_at DESC)`,
      `CREATE INDEX idx_support_tickets_assignee_status ON support_tickets (assigned_agent_principal_id, status, last_activity_at DESC)`,
      `CREATE INDEX idx_support_tickets_customer_activity ON support_tickets (customer_principal_id, last_activity_at DESC)`,
      `CREATE INDEX idx_support_tickets_guest_activity ON support_tickets (guest_key_hash, last_activity_at DESC)`,
      `CREATE INDEX idx_support_tickets_origin_ai ON support_tickets (origin_ai_conversation_id)`,
      `CREATE TABLE support_messages (
        message_id TEXT PRIMARY KEY NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES support_conversations(conversation_id) ON DELETE RESTRICT,
        ticket_id TEXT REFERENCES support_tickets(ticket_id) ON DELETE RESTRICT,
        conversation_sequence INTEGER NOT NULL CHECK (conversation_sequence > 0),
        ticket_sequence INTEGER CHECK (ticket_sequence IS NULL OR ticket_sequence > 0),
        sender_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        sender_type TEXT NOT NULL CHECK (sender_type IN ('customer', 'visitor', 'agent', 'assistant', 'system')),
        message_kind TEXT NOT NULL DEFAULT 'message' CHECK (message_kind IN ('message', 'system_event', 'internal_note', 'handoff_summary')),
        visibility TEXT NOT NULL DEFAULT 'public' CHECK (visibility IN ('public', 'internal')),
        content TEXT NOT NULL DEFAULT '',
        metadata_json TEXT,
        client_message_id TEXT,
        created_at TEXT NOT NULL,
        edited_at TEXT,
        deleted_at TEXT,
        UNIQUE (conversation_id, conversation_sequence),
        UNIQUE (ticket_id, ticket_sequence)
      )`,
      `CREATE UNIQUE INDEX idx_support_messages_client_dedupe
        ON support_messages (conversation_id, client_message_id)
        WHERE client_message_id IS NOT NULL`,
      `CREATE INDEX idx_support_messages_ticket_sequence ON support_messages (ticket_id, ticket_sequence)`,
      `CREATE INDEX idx_support_messages_conversation_created ON support_messages (conversation_id, created_at)`,
      `CREATE INDEX idx_support_messages_visibility ON support_messages (conversation_id, visibility, conversation_sequence)`,
      `CREATE TABLE support_ticket_assignments (
        assignment_id TEXT PRIMARY KEY NOT NULL,
        ticket_id TEXT NOT NULL REFERENCES support_tickets(ticket_id) ON DELETE RESTRICT,
        agent_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        assigned_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        assignment_type TEXT NOT NULL CHECK (assignment_type IN ('manual', 'automatic', 'claim', 'transfer', 'restore')),
        assigned_at TEXT NOT NULL,
        ended_at TEXT
      )`,
      `CREATE UNIQUE INDEX idx_support_ticket_assignment_active
        ON support_ticket_assignments (ticket_id) WHERE ended_at IS NULL`,
      `CREATE INDEX idx_support_ticket_assignments_agent_active ON support_ticket_assignments (agent_principal_id, ended_at)`,
      `CREATE TABLE support_conversation_participants (
        conversation_id TEXT NOT NULL REFERENCES support_conversations(conversation_id) ON DELETE RESTRICT,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        participant_role TEXT NOT NULL CHECK (participant_role IN ('customer', 'agent', 'supervisor')),
        joined_at TEXT NOT NULL,
        left_at TEXT,
        PRIMARY KEY (conversation_id, principal_id)
      )`,
      `CREATE TABLE support_read_cursors (
        conversation_id TEXT NOT NULL REFERENCES support_conversations(conversation_id) ON DELETE RESTRICT,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        last_read_sequence INTEGER NOT NULL DEFAULT 0 CHECK (last_read_sequence >= 0),
        updated_at TEXT NOT NULL,
        PRIMARY KEY (conversation_id, principal_id)
      )`,
      `CREATE TABLE support_idempotency_keys (
        scope TEXT NOT NULL,
        idempotency_key TEXT NOT NULL,
        request_hash TEXT NOT NULL,
        resource_id TEXT,
        response_json TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        PRIMARY KEY (scope, idempotency_key)
      )`,
      `CREATE INDEX idx_support_idempotency_expiry ON support_idempotency_keys (expires_at)`,
      `CREATE TABLE support_outbox (
        event_id TEXT PRIMARY KEY NOT NULL,
        aggregate_type TEXT NOT NULL CHECK (aggregate_type IN ('ticket', 'conversation', 'principal')),
        aggregate_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        event_key TEXT NOT NULL UNIQUE,
        payload_json TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'delivered', 'dead')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        available_at TEXT NOT NULL,
        lease_owner TEXT,
        lease_expires_at TEXT,
        delivered_at TEXT,
        last_error TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_support_outbox_dispatch ON support_outbox (status, available_at, lease_expires_at)`,
      `CREATE INDEX idx_support_outbox_aggregate ON support_outbox (aggregate_type, aggregate_id, created_at)`,
      `CREATE TABLE support_attachments (
        attachment_id TEXT PRIMARY KEY NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES support_conversations(conversation_id) ON DELETE RESTRICT,
        message_id TEXT REFERENCES support_messages(message_id) ON DELETE RESTRICT,
        ticket_id TEXT REFERENCES support_tickets(ticket_id) ON DELETE RESTRICT,
        uploaded_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        storage_provider TEXT NOT NULL CHECK (storage_provider IN ('r2', 'local_migration')),
        object_key TEXT NOT NULL UNIQUE,
        original_filename TEXT NOT NULL,
        content_type TEXT NOT NULL,
        byte_size INTEGER NOT NULL CHECK (byte_size >= 0),
        sha256_hex TEXT,
        scan_status TEXT NOT NULL DEFAULT 'pending' CHECK (scan_status IN ('pending', 'clean', 'rejected', 'error')),
        status TEXT NOT NULL DEFAULT 'staged' CHECK (status IN ('staged', 'attached', 'deleted', 'orphaned')),
        expires_at TEXT,
        created_at TEXT NOT NULL,
        attached_at TEXT,
        deleted_at TEXT
      )`,
      `CREATE INDEX idx_support_attachments_message ON support_attachments (message_id)`,
      `CREATE INDEX idx_support_attachments_ticket ON support_attachments (ticket_id, created_at)`,
      `CREATE INDEX idx_support_attachments_cleanup ON support_attachments (status, expires_at)`,
      `CREATE TABLE support_audit_events (
        audit_event_id TEXT PRIMARY KEY NOT NULL,
        actor_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        target_type TEXT NOT NULL,
        target_id TEXT NOT NULL,
        action TEXT NOT NULL,
        details_json TEXT,
        request_id TEXT,
        created_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_support_audit_target_created ON support_audit_events (target_type, target_id, created_at)`,
      `CREATE INDEX idx_support_audit_actor_created ON support_audit_events (actor_principal_id, created_at)`,
      `CREATE TABLE support_legacy_mappings (
        source_system TEXT NOT NULL,
        source_entity_type TEXT NOT NULL,
        source_entity_id TEXT NOT NULL,
        target_entity_type TEXT NOT NULL,
        target_entity_id TEXT NOT NULL,
        source_updated_at TEXT,
        imported_at TEXT NOT NULL,
        source_checksum TEXT,
        PRIMARY KEY (source_system, source_entity_type, source_entity_id),
        UNIQUE (target_entity_type, target_entity_id)
      )`,
      `CREATE INDEX idx_support_legacy_target ON support_legacy_mappings (target_entity_type, target_entity_id)`,
      `CREATE TABLE support_agent_presence (
        principal_id TEXT PRIMARY KEY NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        is_available INTEGER NOT NULL DEFAULT 0 CHECK (is_available IN (0, 1)),
        last_seen_at TEXT NOT NULL,
        cooldown_until TEXT,
        force_logged_out INTEGER NOT NULL DEFAULT 0 CHECK (force_logged_out IN (0, 1)),
        daily_available_from TEXT,
        daily_available_until TEXT,
        updated_at TEXT NOT NULL
      )`,
      `CREATE INDEX idx_support_agent_presence_available ON support_agent_presence (is_available, last_seen_at)`,
      `CREATE TABLE support_ticket_counters (
        ticket_year INTEGER PRIMARY KEY NOT NULL,
        last_sequence INTEGER NOT NULL CHECK (last_sequence >= 0)
      )`,

      `CREATE TRIGGER trg_support_messages_validate BEFORE INSERT ON support_messages
      BEGIN
        SELECT CASE WHEN NOT EXISTS (
          SELECT 1 FROM support_conversations c
          WHERE c.conversation_id = NEW.conversation_id
            AND c.status IN ('active', 'paused')
            AND NEW.conversation_sequence = c.last_committed_sequence + 1
        ) THEN RAISE(ABORT, 'conversation_sequence_or_status_conflict') END;
        SELECT CASE WHEN NEW.ticket_id IS NOT NULL AND NOT EXISTS (
          SELECT 1 FROM support_tickets t
          WHERE t.ticket_id = NEW.ticket_id
            AND t.human_conversation_id = NEW.conversation_id
            AND t.status NOT IN ('closed', 'archived', 'converted')
            AND NEW.ticket_sequence = t.last_committed_sequence + 1
        ) THEN RAISE(ABORT, 'ticket_sequence_or_status_conflict') END;
      END`,
      `CREATE TRIGGER trg_support_messages_commit AFTER INSERT ON support_messages
      BEGIN
        UPDATE support_conversations
           SET last_committed_sequence = NEW.conversation_sequence,
               message_count = message_count + 1,
               updated_at = NEW.created_at
         WHERE conversation_id = NEW.conversation_id;
        UPDATE support_tickets
           SET last_committed_sequence = NEW.ticket_sequence,
               last_activity_at = NEW.created_at,
               unread_agent_count = unread_agent_count + CASE
                 WHEN NEW.visibility = 'public' AND NEW.sender_type IN ('customer', 'visitor') THEN 1 ELSE 0 END,
               unread_customer_count = unread_customer_count + CASE
                 WHEN NEW.visibility = 'public' AND NEW.sender_type = 'agent' THEN 1 ELSE 0 END,
               updated_at = NEW.created_at
         WHERE ticket_id = NEW.ticket_id;
        INSERT INTO support_outbox (
          event_id, aggregate_type, aggregate_id, event_type, event_key,
          payload_json, status, attempts, available_at, created_at
        ) VALUES (
          lower(hex(randomblob(16))),
          CASE WHEN NEW.ticket_id IS NULL THEN 'conversation' ELSE 'ticket' END,
          COALESCE(NEW.ticket_id, NEW.conversation_id),
          'message.created',
          'message:' || NEW.message_id,
          json_object(
            'message_id', NEW.message_id,
            'conversation_id', NEW.conversation_id,
            'ticket_id', NEW.ticket_id,
            'conversation_sequence', NEW.conversation_sequence,
            'ticket_sequence', NEW.ticket_sequence
          ),
          'pending', 0, NEW.created_at, NEW.created_at
        );
      END`,
    ],
  },
  {
    id: "0004_agent_presence_timezone",
    statements: [
      "ALTER TABLE support_agent_presence ADD COLUMN timezone TEXT NOT NULL DEFAULT 'UTC'",
    ],
  },
  {
    id: "0005_live_chat_queue",
    statements: [
      `CREATE TABLE support_live_chat_requests (
        live_chat_id TEXT PRIMARY KEY NOT NULL,
        conversation_id TEXT NOT NULL UNIQUE REFERENCES support_conversations(conversation_id) ON DELETE RESTRICT,
        customer_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'waiting' CHECK (status IN ('waiting', 'accepted', 'ended', 'expired')),
        assigned_agent_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        requested_at TEXT NOT NULL,
        accepted_at TEXT,
        ended_at TEXT,
        updated_at TEXT NOT NULL,
        CHECK ((status = 'waiting' AND assigned_agent_principal_id IS NULL AND accepted_at IS NULL)
          OR (status IN ('accepted', 'ended') AND assigned_agent_principal_id IS NOT NULL AND accepted_at IS NOT NULL)
          OR status = 'expired')
      )`,
      `CREATE INDEX idx_live_chat_queue ON support_live_chat_requests (status, requested_at)`,
      `CREATE INDEX idx_live_chat_agent_active ON support_live_chat_requests (assigned_agent_principal_id, status, updated_at)`,
    ],
  },
  {
    id: "0006_live_chat_declines",
    statements: [
      "CREATE TABLE support_live_chat_declines (live_chat_id TEXT NOT NULL REFERENCES support_live_chat_requests(live_chat_id) ON DELETE RESTRICT, agent_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT, declined_at TEXT NOT NULL, PRIMARY KEY (live_chat_id, agent_principal_id))",
      "CREATE INDEX idx_live_chat_declines_agent ON support_live_chat_declines (agent_principal_id, declined_at)",
    ],
  },
  {
    id: "0007_outbox_recipient_delivery",
    statements: [
      `CREATE TABLE support_outbox_deliveries (
        event_id TEXT NOT NULL REFERENCES support_outbox(event_id) ON DELETE RESTRICT,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'dead')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        available_at TEXT NOT NULL,
        delivered_at TEXT,
        last_error TEXT,
        PRIMARY KEY (event_id, principal_id)
      )`,
      `CREATE INDEX idx_support_outbox_deliveries_due
        ON support_outbox_deliveries (status, available_at, event_id)`,
      `CREATE INDEX idx_support_outbox_deliveries_principal
        ON support_outbox_deliveries (principal_id, status, available_at)`,
    ],
  },
  {
    id: "0008_staff_invitations",
    statements: [
      `CREATE TABLE support_staff_invitations (
        invitation_id TEXT PRIMARY KEY NOT NULL,
        email_normalized TEXT NOT NULL,
        display_name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('agent', 'supervisor', 'admin')),
        token_hash TEXT NOT NULL UNIQUE,
        created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        expires_at INTEGER NOT NULL,
        accepted_at INTEGER,
        revoked_at INTEGER,
        claim_id TEXT
      )`,
      `CREATE INDEX idx_staff_invitations_email_created
        ON support_staff_invitations (email_normalized, created_at DESC)`,
      `CREATE UNIQUE INDEX idx_staff_invitations_one_pending_email
        ON support_staff_invitations (email_normalized) WHERE accepted_at IS NULL AND revoked_at IS NULL`,
      `CREATE INDEX idx_staff_invitations_expiry
        ON support_staff_invitations (expires_at, accepted_at, revoked_at)`,
    ],
  },

  {
    id: "0009_live_chat_assignment_history",
    statements: [
      `CREATE TABLE support_live_chat_assignments (
        assignment_id TEXT PRIMARY KEY NOT NULL,
        live_chat_id TEXT NOT NULL REFERENCES support_live_chat_requests(live_chat_id) ON DELETE RESTRICT,
        agent_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        assigned_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        assignment_type TEXT NOT NULL CHECK (assignment_type IN ('automatic', 'manual', 'transfer', 'restore')),
        assigned_at TEXT NOT NULL,
        ended_at TEXT
      )`,
      `CREATE UNIQUE INDEX idx_live_chat_assignment_active
        ON support_live_chat_assignments (live_chat_id) WHERE ended_at IS NULL`,
      `CREATE INDEX idx_live_chat_assignments_agent
        ON support_live_chat_assignments (agent_principal_id, ended_at, assigned_at DESC)`,
      `INSERT INTO support_live_chat_assignments
        (assignment_id, live_chat_id, agent_principal_id, assigned_by_principal_id, assignment_type, assigned_at, ended_at)
       SELECT 'legacy-' || live_chat_id, live_chat_id, assigned_agent_principal_id, NULL, 'restore',
              COALESCE(accepted_at, requested_at), CASE WHEN status = 'ended' THEN ended_at ELSE NULL END
         FROM support_live_chat_requests
        WHERE assigned_agent_principal_id IS NOT NULL AND status IN ('accepted', 'ended')`,
    ],
  },
  {
    id: "0010_active_ai_conversation",
    statements: [
      `UPDATE support_conversations AS older SET status = 'paused'
        WHERE older.conversation_type = 'ai' AND older.status = 'active' AND older.principal_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM support_conversations AS newer
            WHERE newer.principal_id = older.principal_id AND newer.conversation_type = 'ai'
              AND newer.status = 'active'
              AND (newer.updated_at > older.updated_at OR
                (newer.updated_at = older.updated_at AND newer.conversation_id > older.conversation_id)))`,
      `CREATE UNIQUE INDEX idx_support_ai_one_active_per_customer ON support_conversations (principal_id)
        WHERE conversation_type = 'ai' AND status = 'active' AND principal_id IS NOT NULL`,
    ],
  },
  {
    id: "0011_ai_response_jobs",
    statements: [
      `CREATE TABLE support_ai_response_jobs (
        job_id TEXT PRIMARY KEY NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES support_conversations(conversation_id) ON DELETE RESTRICT,
        trigger_message_id TEXT NOT NULL UNIQUE REFERENCES support_messages(message_id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'completed', 'failed', 'blocked')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        available_at TEXT NOT NULL,
        lease_token TEXT,
        lease_expires_at TEXT,
        response_message_id TEXT UNIQUE REFERENCES support_messages(message_id) ON DELETE RESTRICT,
        last_error_code TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        CHECK ((status = 'processing' AND lease_token IS NOT NULL AND lease_expires_at IS NOT NULL)
          OR (status <> 'processing' AND lease_token IS NULL AND lease_expires_at IS NULL))
      )`,
      `CREATE INDEX idx_ai_response_jobs_due ON support_ai_response_jobs (status, available_at, created_at)`,
      `CREATE INDEX idx_ai_response_jobs_lease ON support_ai_response_jobs (status, lease_expires_at)`,
      `CREATE TRIGGER trg_support_ai_response_job_enqueue AFTER INSERT ON support_messages
        WHEN NEW.sender_type = 'customer' AND NEW.visibility = 'public' AND NEW.message_kind = 'message'
          AND EXISTS (SELECT 1 FROM support_conversations c
            WHERE c.conversation_id = NEW.conversation_id AND c.conversation_type = 'ai')
        BEGIN
          INSERT OR IGNORE INTO support_ai_response_jobs
            (job_id, conversation_id, trigger_message_id, status, attempts, available_at, created_at, updated_at)
          VALUES (lower(hex(randomblob(16))), NEW.conversation_id, NEW.message_id,
            'pending', 0, NEW.created_at, NEW.created_at, NEW.created_at);
        END`,
    ],
  },
  {
    id: "0012_one_ticket_per_ai_handoff",
    statements: [
      `CREATE UNIQUE INDEX idx_support_ticket_one_handoff_per_ai_conversation
        ON support_tickets (origin_ai_conversation_id)
        WHERE origin_ai_conversation_id IS NOT NULL`,
    ],
  },
  {
    id: "0013_ai_live_chat_escalation",
    statements: [
      "ALTER TABLE support_live_chat_requests ADD COLUMN origin_ai_conversation_id TEXT REFERENCES support_conversations(conversation_id) ON DELETE RESTRICT",
      "CREATE UNIQUE INDEX idx_live_chat_one_per_ai_conversation ON support_live_chat_requests (origin_ai_conversation_id) WHERE origin_ai_conversation_id IS NOT NULL",
    ],
  },
  {
    id: "0014_ticket_retention_hold",
    statements: [
      "ALTER TABLE support_tickets ADD COLUMN retention_hold_at TEXT",
      "ALTER TABLE support_tickets ADD COLUMN retention_hold_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT",
      "ALTER TABLE support_tickets ADD COLUMN retention_hold_reason TEXT",
      "CREATE INDEX idx_support_tickets_retention_hold ON support_tickets (retention_hold_at) WHERE retention_hold_at IS NOT NULL",
    ],
  },
  {
    id: "0015_ticket_retention_policy",
    statements: [
      `CREATE TABLE support_retention_policy (
        singleton_id INTEGER PRIMARY KEY NOT NULL CHECK (singleton_id=1),
        retention_days INTEGER NOT NULL CHECK (retention_days BETWEEN 30 AND 3650),
        updated_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      "INSERT INTO support_retention_policy (singleton_id,retention_days,created_at,updated_at) VALUES (1,365,'2026-01-01T00:00:00.000Z','2026-01-01T00:00:00.000Z')",
    ],
  },
  {
    id: "0016_ticket_quality_reviews",
    statements: [
      `CREATE TABLE support_ticket_quality_reviews (
        review_id TEXT PRIMARY KEY NOT NULL,
        ticket_id TEXT NOT NULL UNIQUE REFERENCES support_tickets(ticket_id) ON DELETE RESTRICT,
        reviewer_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','in_review','completed')),
        score INTEGER CHECK (score IS NULL OR score BETWEEN 1 AND 5),
        outcome TEXT CHECK (outcome IS NULL OR outcome IN ('pass','coaching','escalate')),
        notes TEXT,
        created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        completed_at TEXT,
        CHECK ((status='completed' AND score IS NOT NULL AND outcome IS NOT NULL AND completed_at IS NOT NULL)
          OR (status<>'completed' AND completed_at IS NULL))
      )`,
      "CREATE INDEX idx_ticket_quality_reviews_status_updated ON support_ticket_quality_reviews (status, updated_at DESC)",
      "CREATE INDEX idx_ticket_quality_reviews_reviewer_status ON support_ticket_quality_reviews (reviewer_principal_id, status, updated_at DESC)",
    ],
  },
  {
    id: "0017_ticket_sla_breaches",
    statements: [
      `CREATE TABLE support_ticket_sla_breaches (
        breach_id TEXT PRIMARY KEY NOT NULL,
        ticket_id TEXT NOT NULL REFERENCES support_tickets(ticket_id) ON DELETE RESTRICT,
        metric TEXT NOT NULL CHECK (metric IN ('first_response','resolution')),
        due_at TEXT NOT NULL,
        breached_at TEXT NOT NULL,
        assigned_agent_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        UNIQUE(ticket_id,metric)
      )`,
      "CREATE INDEX idx_ticket_sla_breaches_time ON support_ticket_sla_breaches (breached_at DESC)",
      "CREATE INDEX idx_ticket_sla_breaches_metric_time ON support_ticket_sla_breaches (metric, breached_at DESC)",
    ],
  },
  {
    id: "0018_ticket_sla_policy",
    statements: [
      `CREATE TABLE support_ticket_sla_policy (
        priority TEXT PRIMARY KEY NOT NULL CHECK (priority IN ('low','normal','high','urgent')),
        first_response_minutes INTEGER NOT NULL CHECK (first_response_minutes BETWEEN 1 AND 10080),
        resolution_minutes INTEGER NOT NULL CHECK (resolution_minutes BETWEEN 1 AND 43200),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        updated_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        updated_at TEXT NOT NULL
      )`,
      "INSERT INTO support_ticket_sla_policy (priority,first_response_minutes,resolution_minutes,version,updated_at) VALUES ('low',480,4320,1,'2026-12-05T00:00:00.000Z'),('normal',240,1440,1,'2026-12-05T00:00:00.000Z'),('high',60,480,1,'2026-12-05T00:00:00.000Z'),('urgent',15,240,1,'2026-12-05T00:00:00.000Z')",
      "ALTER TABLE support_tickets ADD COLUMN sla_policy_version INTEGER NOT NULL DEFAULT 1 CHECK (sla_policy_version >= 1)",
      `UPDATE support_tickets SET
        first_response_due_at = COALESCE(first_response_due_at, strftime('%Y-%m-%dT%H:%M:%fZ', julianday(created_at) + (SELECT first_response_minutes / 1440.0 FROM support_ticket_sla_policy WHERE priority=support_tickets.priority))),
        resolution_due_at = COALESCE(resolution_due_at, strftime('%Y-%m-%dT%H:%M:%fZ', julianday(created_at) + (SELECT resolution_minutes / 1440.0 FROM support_ticket_sla_policy WHERE priority=support_tickets.priority)))
        WHERE status NOT IN ('closed','archived','converted')`,
      `CREATE TRIGGER trg_support_ticket_first_response_sla AFTER INSERT ON support_messages
        WHEN NEW.ticket_id IS NOT NULL AND NEW.sender_type='agent'
          AND NEW.visibility='public' AND NEW.message_kind='message'
        BEGIN
          UPDATE support_tickets SET first_response_at=COALESCE(first_response_at,NEW.created_at)
            WHERE ticket_id=NEW.ticket_id;
        END`,
    ],
  },
  {
    id: "0019_ticket_sla_pause",
    statements: [
      "ALTER TABLE support_tickets ADD COLUMN sla_paused_at TEXT",
      "ALTER TABLE support_tickets ADD COLUMN sla_paused_total_seconds INTEGER NOT NULL DEFAULT 0 CHECK (sla_paused_total_seconds >= 0)",
      "CREATE INDEX idx_support_tickets_sla_paused ON support_tickets (sla_paused_at) WHERE sla_paused_at IS NOT NULL",
    ],
  },
  {
    id: "0020_sla_business_hours",
    statements: [
      `CREATE TABLE support_sla_business_hours (
        singleton_id INTEGER PRIMARY KEY NOT NULL CHECK (singleton_id=1),
        enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0,1)),
        timezone TEXT NOT NULL DEFAULT 'UTC',
        weekdays_json TEXT NOT NULL DEFAULT '[1,2,3,4,5]',
        start_time TEXT NOT NULL DEFAULT '09:00',
        end_time TEXT NOT NULL DEFAULT '17:00',
        holidays_json TEXT NOT NULL DEFAULT '[]',
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        updated_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      "INSERT INTO support_sla_business_hours (singleton_id,enabled,timezone,weekdays_json,start_time,end_time,holidays_json,version,created_at,updated_at) VALUES (1,0,'UTC','[1,2,3,4,5]','09:00','17:00','[]',1,'2026-12-05T00:00:00.000Z','2026-12-05T00:00:00.000Z')",
    ],
  },
  {
    id: "0021_ticket_sla_escalations",
    statements: [
      `CREATE TABLE support_ticket_sla_escalation_policy (singleton_id INTEGER PRIMARY KEY NOT NULL CHECK (singleton_id=1),enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),warning_minutes INTEGER NOT NULL DEFAULT 30 CHECK (warning_minutes BETWEEN 1 AND 10080),notify_on_breach INTEGER NOT NULL DEFAULT 1 CHECK (notify_on_breach IN (0,1)),version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),updated_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)`,
      "INSERT INTO support_ticket_sla_escalation_policy (singleton_id,enabled,warning_minutes,notify_on_breach,version,created_at,updated_at) VALUES (1,1,30,1,1,'2026-12-05T00:00:00.000Z','2026-12-05T00:00:00.000Z')",
      `CREATE TABLE support_ticket_sla_escalations (escalation_id TEXT PRIMARY KEY NOT NULL,ticket_id TEXT NOT NULL REFERENCES support_tickets(ticket_id) ON DELETE RESTRICT,metric TEXT NOT NULL CHECK (metric IN ('first_response','resolution')),stage TEXT NOT NULL CHECK (stage IN ('due_soon','breached')),due_at TEXT NOT NULL,triggered_at TEXT NOT NULL,assigned_agent_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,outbox_event_id TEXT NOT NULL UNIQUE REFERENCES support_outbox(event_id) ON DELETE RESTRICT,created_at TEXT NOT NULL,UNIQUE(ticket_id,metric,stage))`,
      "CREATE INDEX idx_ticket_sla_escalations_time ON support_ticket_sla_escalations (triggered_at DESC)",
      "CREATE INDEX idx_ticket_sla_escalations_ticket ON support_ticket_sla_escalations (ticket_id,triggered_at DESC)"
    ]
  },
  {
    id: "0022_ticket_sla_escalation_levels",
    statements: [
      `ALTER TABLE support_ticket_sla_escalation_policy ADD COLUMN levels_json TEXT NOT NULL DEFAULT '[{"afterMinutes":60,"roles":["admin"]},{"afterMinutes":240,"roles":["supervisor","admin"]}]'`,
      `CREATE TABLE support_ticket_sla_escalation_deliveries (delivery_id TEXT PRIMARY KEY NOT NULL,escalation_id TEXT NOT NULL REFERENCES support_ticket_sla_escalations(escalation_id) ON DELETE RESTRICT,level INTEGER NOT NULL CHECK (level BETWEEN 1 AND 5),due_at TEXT NOT NULL,outbox_event_id TEXT NOT NULL UNIQUE REFERENCES support_outbox(event_id) ON DELETE RESTRICT,created_at TEXT NOT NULL,UNIQUE(escalation_id,level))`,
      "CREATE INDEX idx_ticket_sla_escalation_deliveries_due ON support_ticket_sla_escalation_deliveries (due_at,delivery_id)"
    ]
  },
  {
    id: "0023_customer_notification_reads",
    statements: [
      `CREATE TABLE support_notification_reads (event_id TEXT NOT NULL REFERENCES support_outbox(event_id) ON DELETE RESTRICT, principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT, read_at TEXT NOT NULL, PRIMARY KEY(event_id,principal_id))`,
      "CREATE INDEX idx_support_notification_reads_principal ON support_notification_reads (principal_id,read_at DESC)"
    ]
  },
  {
    id: "0024_web_push_subscriptions",
    statements: [
      `CREATE TABLE support_push_subscriptions (
        subscription_id TEXT PRIMARY KEY NOT NULL,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth_secret TEXT NOT NULL,
        expiration_time INTEGER,
        user_agent TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_success_at TEXT,
        failure_count INTEGER NOT NULL DEFAULT 0 CHECK (failure_count >= 0),
        revoked_at TEXT
      )`,
      "CREATE INDEX idx_support_push_subscriptions_principal_active ON support_push_subscriptions (principal_id, revoked_at, updated_at DESC)",
      `CREATE TABLE support_web_push_deliveries (
        event_id TEXT NOT NULL REFERENCES support_outbox(event_id) ON DELETE RESTRICT,
        subscription_id TEXT NOT NULL REFERENCES support_push_subscriptions(subscription_id) ON DELETE RESTRICT,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','delivered','dead')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
        available_at TEXT NOT NULL,
        delivered_at TEXT,
        last_error TEXT,
        PRIMARY KEY (event_id, subscription_id)
      )`,
      "CREATE INDEX idx_support_web_push_due ON support_web_push_deliveries (status, available_at, event_id)"
    ],
  },
  {
    id: "0025_web_push_delivery_leases",
    statements: [
      "ALTER TABLE support_web_push_deliveries ADD COLUMN lease_owner TEXT",
      "ALTER TABLE support_web_push_deliveries ADD COLUMN lease_expires_at TEXT",
      "CREATE INDEX idx_support_web_push_lease ON support_web_push_deliveries (status,available_at,lease_expires_at)"
    ],
  },
  {
    id: "0026_notification_inbox_indexes",
    statements: [
      "CREATE INDEX idx_support_outbox_deliveries_principal_event ON support_outbox_deliveries (principal_id,event_id,status)",
      "CREATE INDEX idx_support_outbox_notification_feed ON support_outbox (event_type,created_at DESC,event_id DESC)"
    ]
  }
  ,
  {
    id: "0027_attachment_scan_leases",
    statements: [
      `CREATE TABLE support_attachment_scan_leases (
        attachment_id TEXT PRIMARY KEY NOT NULL REFERENCES support_attachments(attachment_id) ON DELETE RESTRICT,
        lease_token TEXT NOT NULL,
        lease_expires_at TEXT NOT NULL,
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_attachment_scan_lease_expiry ON support_attachment_scan_leases (lease_expires_at)"
    ]
  },
  {
    id: "0028_attachment_scan_retry_control",
    statements: [
      "ALTER TABLE support_attachments ADD COLUMN scan_attempts INTEGER NOT NULL DEFAULT 0 CHECK (scan_attempts >= 0)",
      "ALTER TABLE support_attachments ADD COLUMN scan_next_attempt_at TEXT",
      "ALTER TABLE support_attachments ADD COLUMN scan_last_error TEXT",
      "CREATE INDEX idx_support_attachments_scan_due ON support_attachments (scan_status, scan_next_attempt_at, created_at)"
    ]
  },
  {
    id: "0029_attachment_scan_events",
    statements: [
      `CREATE TABLE support_attachment_scan_events (
        event_id TEXT PRIMARY KEY NOT NULL,
        attachment_id TEXT NOT NULL REFERENCES support_attachments(attachment_id) ON DELETE RESTRICT,
        attempt_number INTEGER NOT NULL CHECK (attempt_number >= 1),
        outcome TEXT NOT NULL CHECK (outcome IN ('clean','rejected','failed')),
        error_code TEXT,
        scanner_sha256 TEXT,
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_attachment_scan_events_attachment ON support_attachment_scan_events (attachment_id,created_at DESC)",
      "CREATE INDEX idx_support_attachment_scan_events_time ON support_attachment_scan_events (created_at DESC)"
    ]
  }
,
  {
    id: "0030_allow_multiple_historical_handoffs",
    statements: [
      "DROP INDEX idx_support_ticket_one_handoff_per_ai_conversation"
    ]
  },
  {
    id: "0031_ai_knowledge_base",
    statements: [
      `CREATE TABLE support_knowledge_articles (
        article_id TEXT PRIMARY KEY NOT NULL,
        slug TEXT NOT NULL UNIQUE,
        title TEXT NOT NULL CHECK (length(title) BETWEEN 3 AND 160),
        summary TEXT NOT NULL DEFAULT '' CHECK (length(summary) <= 500),
        body_markdown TEXT NOT NULL CHECK (length(body_markdown) BETWEEN 20 AND 20000),
        category TEXT NOT NULL DEFAULT 'General' CHECK (length(category) BETWEEN 1 AND 80),
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
        created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        updated_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        published_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_knowledge_status_updated ON support_knowledge_articles (status, updated_at DESC)",
      "CREATE INDEX idx_support_knowledge_category_status ON support_knowledge_articles (category, status, title)"
    ]
  },
  {
    id: "0032_knowledge_article_editor",
    statements: [
      "ALTER TABLE support_knowledge_articles ADD COLUMN meta_title TEXT NOT NULL DEFAULT '' CHECK (length(meta_title) <= 160)",
      "ALTER TABLE support_knowledge_articles ADD COLUMN meta_description TEXT NOT NULL DEFAULT '' CHECK (length(meta_description) <= 320)",
      "ALTER TABLE support_knowledge_articles ADD COLUMN meta_keywords TEXT NOT NULL DEFAULT '' CHECK (length(meta_keywords) <= 500)",
      "ALTER TABLE support_knowledge_articles ADD COLUMN schema_type TEXT NOT NULL DEFAULT 'inherit' CHECK (schema_type IN ('inherit','Article','TechArticle','HowTo','FAQPage','none'))",
      "ALTER TABLE support_knowledge_articles ADD COLUMN robots_meta TEXT NOT NULL DEFAULT 'inherit' CHECK (robots_meta IN ('inherit','index,follow','noindex,follow','noindex,nofollow','noindex,nofollow,noarchive'))",
      "ALTER TABLE support_knowledge_articles ADD COLUMN sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100000)",
      "ALTER TABLE support_knowledge_articles ADD COLUMN version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1)",
      `CREATE TABLE support_knowledge_article_revisions (
        revision_id TEXT PRIMARY KEY NOT NULL,
        article_id TEXT NOT NULL REFERENCES support_knowledge_articles(article_id) ON DELETE RESTRICT,
        article_version INTEGER NOT NULL CHECK (article_version >= 1),
        snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
        actor_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        UNIQUE(article_id, article_version)
      )`,
      "CREATE INDEX idx_support_knowledge_revisions_history ON support_knowledge_article_revisions (article_id, created_at DESC, article_version DESC)",
      `INSERT INTO support_knowledge_article_revisions
        (revision_id,article_id,article_version,snapshot_json,actor_principal_id,created_at)
        SELECT lower(hex(randomblob(16))),article_id,1,
          json_object(
            'slug',slug,'title',title,'summary',summary,'bodyMarkdown',body_markdown,
            'category',category,'status',status,'publishedAt',published_at,
            'metaTitle',meta_title,'metaDescription',meta_description,'metaKeywords',meta_keywords,
            'schemaType',schema_type,'robotsMeta',robots_meta,'sortOrder',sort_order,'version',version
          ),
          updated_by_principal_id,updated_at
        FROM support_knowledge_articles`
    ]
  },
  {
    id: "0033_knowledge_categories",
    statements: [
      `CREATE TABLE support_knowledge_categories (
        category_id TEXT PRIMARY KEY NOT NULL,
        slug TEXT NOT NULL CHECK (length(slug) BETWEEN 1 AND 140),
        name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100),
        description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 500),
        parent_category_id TEXT REFERENCES support_knowledge_categories(category_id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('draft','published','archived')),
        sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100000),
        created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        updated_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        CHECK (parent_category_id IS NULL OR parent_category_id <> category_id)
      )`,
      "CREATE INDEX idx_support_knowledge_categories_parent_order ON support_knowledge_categories (parent_category_id, sort_order, name)",
      "CREATE INDEX idx_support_knowledge_categories_status_order ON support_knowledge_categories (status, sort_order, name)",
      `CREATE TABLE support_knowledge_article_categories (
        article_id TEXT NOT NULL REFERENCES support_knowledge_articles(article_id) ON DELETE RESTRICT,
        category_id TEXT NOT NULL REFERENCES support_knowledge_categories(category_id) ON DELETE RESTRICT,
        assigned_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 20),
        created_at TEXT NOT NULL,
        PRIMARY KEY (article_id, category_id)
      )`,
      "CREATE INDEX idx_support_knowledge_article_categories_category ON support_knowledge_article_categories (category_id, article_id)",
      `INSERT INTO support_knowledge_categories
        (category_id,slug,name,description,parent_category_id,status,sort_order,created_by_principal_id,updated_by_principal_id,created_at,updated_at)
        SELECT lower(hex(randomblob(16))),
          CASE WHEN length(trim(replace(replace(replace(lower(category),' ','-'),'/','-'),'&','and')))>0
            THEN substr(trim(replace(replace(replace(lower(category),' ','-'),'/','-'),'&','and')),1,140)
            ELSE 'legacy-'||lower(hex(randomblob(6))) END,
          trim(category),'',NULL,'published',0,MIN(created_by_principal_id),MIN(updated_by_principal_id),MIN(created_at),MAX(updated_at)
        FROM support_knowledge_articles
        GROUP BY lower(trim(category))`,
      `INSERT OR IGNORE INTO support_knowledge_article_categories
        (article_id,category_id,assigned_by_principal_id,sort_order,created_at)
        SELECT a.article_id,c.category_id,a.updated_by_principal_id,0,a.updated_at
        FROM support_knowledge_articles a
        JOIN support_knowledge_categories c ON lower(trim(c.name))=lower(trim(a.category))`
    ]
  },
  {
    id: "0034_knowledge_article_tags",
    statements: [
      `CREATE TABLE support_knowledge_tags (
        tag_id TEXT PRIMARY KEY NOT NULL,
        slug TEXT NOT NULL UNIQUE CHECK (length(slug) BETWEEN 1 AND 80),
        name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 1 AND 60),
        created_at TEXT NOT NULL
      )`,
      `CREATE TABLE support_knowledge_article_tags (
        article_id TEXT NOT NULL REFERENCES support_knowledge_articles(article_id) ON DELETE RESTRICT,
        tag_id TEXT NOT NULL REFERENCES support_knowledge_tags(tag_id) ON DELETE RESTRICT,
        assigned_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 20),
        created_at TEXT NOT NULL,
        PRIMARY KEY (article_id, tag_id)
      )`,
      "CREATE INDEX idx_support_knowledge_article_tags_tag_article ON support_knowledge_article_tags (tag_id, article_id)"
    ]
  },
  {
    id: "0035_knowledge_faqs",
    statements: [
      `CREATE TABLE support_knowledge_faqs (
        faq_id TEXT PRIMARY KEY NOT NULL,
        question TEXT NOT NULL CHECK (length(question) BETWEEN 5 AND 240),
        answer_markdown TEXT NOT NULL CHECK (length(answer_markdown) BETWEEN 10 AND 12000),
        category_id TEXT REFERENCES support_knowledge_categories(category_id) ON DELETE RESTRICT,
        status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
        sort_order INTEGER NOT NULL DEFAULT 0 CHECK (sort_order BETWEEN 0 AND 100000),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        updated_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_knowledge_faq_status_order ON support_knowledge_faqs (status, sort_order, updated_at DESC)",
      "CREATE INDEX idx_support_knowledge_faq_category_status ON support_knowledge_faqs (category_id, status, sort_order)",
      `CREATE TABLE support_knowledge_faq_revisions (
        revision_id TEXT PRIMARY KEY NOT NULL,
        faq_id TEXT NOT NULL REFERENCES support_knowledge_faqs(faq_id) ON DELETE RESTRICT,
        faq_version INTEGER NOT NULL CHECK (faq_version >= 1),
        snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
        actor_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        UNIQUE(faq_id, faq_version)
      )`,
      "CREATE INDEX idx_support_knowledge_faq_revisions_history ON support_knowledge_faq_revisions (faq_id, faq_version DESC, created_at DESC)"
    ]
  },
  {
    id: "0036_knowledge_article_feedback",
    statements: [
      `CREATE TABLE support_knowledge_article_feedback (
        feedback_id TEXT PRIMARY KEY NOT NULL,
        article_id TEXT NOT NULL REFERENCES support_knowledge_articles(article_id) ON DELETE RESTRICT,
        visitor_key_hash TEXT NOT NULL CHECK (length(visitor_key_hash)=64),
        helpful INTEGER NOT NULL CHECK (helpful IN (0,1)),
        comment TEXT NOT NULL DEFAULT '' CHECK (length(comment)<=1000),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(article_id,visitor_key_hash)
      )`,
      "CREATE INDEX idx_support_knowledge_feedback_article_updated ON support_knowledge_article_feedback (article_id, updated_at DESC)",
      "CREATE INDEX idx_support_knowledge_feedback_updated ON support_knowledge_article_feedback (updated_at DESC)"
    ]
  },
  {
    id: "0037_knowledge_usage_analytics",
    statements: [
      `CREATE TABLE support_knowledge_article_views (
        view_id TEXT PRIMARY KEY NOT NULL,
        article_id TEXT NOT NULL REFERENCES support_knowledge_articles(article_id) ON DELETE RESTRICT,
        visitor_key_hash TEXT NOT NULL CHECK (length(visitor_key_hash)=64),
        view_date TEXT NOT NULL CHECK (length(view_date)=10),
        created_at TEXT NOT NULL,
        UNIQUE(article_id,visitor_key_hash,view_date)
      )`,
      "CREATE INDEX idx_support_knowledge_views_date_article ON support_knowledge_article_views (view_date, article_id)",
      `CREATE TABLE support_knowledge_search_activity (
        activity_id TEXT PRIMARY KEY NOT NULL,
        visitor_key_hash TEXT NOT NULL CHECK (length(visitor_key_hash)=64),
        bucket_start TEXT NOT NULL,
        event_date TEXT NOT NULL CHECK (length(event_date)=10),
        had_results INTEGER NOT NULL CHECK (had_results IN (0,1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(visitor_key_hash,bucket_start)
      )`,
      "CREATE INDEX idx_support_knowledge_search_date_results ON support_knowledge_search_activity (event_date, had_results)"
    ]
  },
  {
    id: "0038_knowledge_search_synonyms",
    statements: [
      `CREATE TABLE support_knowledge_search_synonyms (
        synonym_id TEXT PRIMARY KEY NOT NULL,
        canonical_term TEXT NOT NULL CHECK (length(canonical_term) BETWEEN 2 AND 80),
        normalized_term TEXT NOT NULL UNIQUE CHECK (length(normalized_term) BETWEEN 2 AND 80),
        synonyms_json TEXT NOT NULL CHECK (json_valid(synonyms_json)),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','inactive')),
        created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        updated_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_knowledge_search_synonyms_status ON support_knowledge_search_synonyms (status, normalized_term)"
    ]
  },
  {
    id: "0039_agent_ticket_capacity",
    statements: [
      `CREATE TABLE support_agent_ticket_settings (
        principal_id TEXT PRIMARY KEY NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        max_active_tickets INTEGER NOT NULL DEFAULT 1 CHECK (max_active_tickets BETWEEN 1 AND 100),
        updated_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        updated_at TEXT NOT NULL
      )`
    ]
  },
  {
    id: "0040_ticket_satisfaction",
    statements: [
      `CREATE TABLE support_ticket_satisfaction (
        satisfaction_id TEXT PRIMARY KEY NOT NULL,
        ticket_id TEXT NOT NULL UNIQUE REFERENCES support_tickets(ticket_id) ON DELETE RESTRICT,
        customer_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
        comment TEXT NOT NULL DEFAULT '' CHECK (length(comment) <= 2000),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_ticket_satisfaction_rating_updated ON support_ticket_satisfaction (rating, updated_at DESC)",
      "CREATE INDEX idx_support_ticket_satisfaction_customer ON support_ticket_satisfaction (customer_principal_id, updated_at DESC)"
    ]
  },
  {
    id: "0041_canned_responses",
    statements: [
      `CREATE TABLE support_canned_responses (
        response_id TEXT PRIMARY KEY NOT NULL,
        title TEXT NOT NULL CHECK (length(title) BETWEEN 3 AND 100),
        category TEXT NOT NULL DEFAULT 'General' CHECK (length(category) BETWEEN 1 AND 60),
        body TEXT NOT NULL CHECK (length(body) BETWEEN 1 AND 4000),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        updated_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_canned_responses_status_category ON support_canned_responses (status, category, title)"
    ]
  }
,
  {
    id: "0042_ticket_tags",
    statements: [
      `CREATE TABLE support_ticket_tags (
        tag_id TEXT PRIMARY KEY NOT NULL,
        slug TEXT NOT NULL UNIQUE CHECK (length(slug) BETWEEN 1 AND 80),
        name TEXT NOT NULL UNIQUE CHECK (length(name) BETWEEN 2 AND 60),
        color TEXT NOT NULL DEFAULT '#64748b' CHECK (length(color)=7),
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','archived')),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        updated_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE support_ticket_tag_links (
        ticket_id TEXT NOT NULL REFERENCES support_tickets(ticket_id) ON DELETE RESTRICT,
        tag_id TEXT NOT NULL REFERENCES support_ticket_tags(tag_id) ON DELETE RESTRICT,
        assigned_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        PRIMARY KEY (ticket_id,tag_id)
      )`,
      "CREATE INDEX idx_support_ticket_tag_links_tag_ticket ON support_ticket_tag_links (tag_id,ticket_id)",
      "CREATE INDEX idx_support_ticket_tags_status_name ON support_ticket_tags (status,name)"
    ]
  },
  {
    id: "0047_staff_password_auth",
    statements: [
      `CREATE TABLE support_staff_credentials (
        principal_id TEXT PRIMARY KEY NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        password_salt TEXT NOT NULL CHECK (length(password_salt) BETWEEN 20 AND 64),
        password_hash TEXT NOT NULL CHECK (length(password_hash) BETWEEN 40 AND 64),
        password_iterations INTEGER NOT NULL CHECK (password_iterations BETWEEN 100000 AND 600000),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE support_staff_login_throttles (
        throttle_key TEXT PRIMARY KEY NOT NULL CHECK (length(throttle_key)=64),
        window_started_at INTEGER NOT NULL,
        attempts INTEGER NOT NULL CHECK (attempts BETWEEN 1 AND 1000),
        updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_staff_credentials_updated ON support_staff_credentials (updated_at)"
    ]
  },
  {
    id: "0048_customer_sso_identity_link",
    statements: [
      `ALTER TABLE external_identities RENAME TO external_identities_legacy`,
      `CREATE TABLE external_identities (
        identity_id TEXT PRIMARY KEY NOT NULL,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        provider TEXT NOT NULL CHECK (provider IN ('wordpress', 'wordpress_customer')),
        external_subject TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (provider, external_subject),
        UNIQUE (provider, principal_id)
      )`,
      `INSERT INTO external_identities (identity_id,principal_id,provider,external_subject,created_at)
        SELECT identity_id,principal_id,provider,external_subject,created_at FROM external_identities_legacy`,
      `DROP TABLE external_identities_legacy`,
      `CREATE INDEX idx_external_identities_principal ON external_identities (principal_id)`,
    ],
  },
  {
    id: "0049_workspace_profile_settings",
    statements: [
      `CREATE TABLE support_workspace_settings (
        setting_id TEXT PRIMARY KEY NOT NULL CHECK (setting_id='default'),
        organization_name TEXT NOT NULL CHECK (length(organization_name) BETWEEN 2 AND 120),
        support_email TEXT NOT NULL DEFAULT '' CHECK (length(support_email) <= 254),
        support_website TEXT NOT NULL DEFAULT '' CHECK (length(support_website) <= 300),
        timezone TEXT NOT NULL DEFAULT 'UTC' CHECK (length(timezone) BETWEEN 1 AND 80),
        version INTEGER NOT NULL DEFAULT 1 CHECK (version >= 1),
        updated_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        updated_at TEXT NOT NULL
      )`
    ]
  },
  {
    id: "0050_reference_ai_widget_guest_sessions",
    statements: [
      "ALTER TABLE support_conversations ADD COLUMN visitor_session_hash TEXT",
      "CREATE UNIQUE INDEX idx_support_ai_one_active_per_visitor_session ON support_conversations (visitor_session_hash) WHERE conversation_type='ai' AND status='active' AND visitor_session_hash IS NOT NULL",
      "CREATE INDEX idx_support_ai_visitor_history ON support_conversations (visitor_key_hash, updated_at DESC) WHERE conversation_type='ai' AND principal_id IS NULL",
      "DROP TRIGGER trg_support_ai_response_job_enqueue",
      "CREATE TRIGGER trg_support_ai_response_job_enqueue AFTER INSERT ON support_messages WHEN NEW.sender_type IN ('customer','visitor') AND NEW.visibility='public' AND NEW.message_kind='message' AND EXISTS (SELECT 1 FROM support_conversations c WHERE c.conversation_id=NEW.conversation_id AND c.conversation_type='ai') BEGIN INSERT OR IGNORE INTO support_ai_response_jobs (job_id,conversation_id,trigger_message_id,status,attempts,available_at,created_at,updated_at) VALUES (lower(hex(randomblob(16))),NEW.conversation_id,NEW.message_id,'pending',0,NEW.created_at,NEW.created_at,NEW.created_at); END"
    ]
  },
  {
    id: "0051_public_ai_answer_feedback",
    statements: [
      "CREATE TABLE support_ai_answer_feedback (feedback_id TEXT PRIMARY KEY NOT NULL,conversation_id TEXT NOT NULL REFERENCES support_conversations(conversation_id) ON DELETE CASCADE,message_id TEXT NOT NULL REFERENCES support_messages(message_id) ON DELETE CASCADE,visitor_key_hash TEXT NOT NULL CHECK(length(visitor_key_hash)=64),helpful INTEGER NOT NULL CHECK(helpful IN (0,1)),comment TEXT NOT NULL DEFAULT '' CHECK(length(comment)<=1000),created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(message_id,visitor_key_hash))",
      "CREATE INDEX idx_support_ai_answer_feedback_conversation ON support_ai_answer_feedback (conversation_id,created_at DESC)",
      "CREATE INDEX idx_support_ai_answer_feedback_vote ON support_ai_answer_feedback (message_id,helpful)"
    ]
  },
  {
    id: "0052_guest_ai_ticket_contact",
    statements: [
      "ALTER TABLE support_tickets ADD COLUMN guest_name TEXT NOT NULL DEFAULT '' CHECK(length(guest_name)<=120)",
      "ALTER TABLE support_tickets ADD COLUMN guest_email TEXT NOT NULL DEFAULT '' CHECK(length(guest_email)<=254)"
    ]
  }
,
  {
    id: "0053_guest_live_chat_identities",
    statements: [
      "CREATE TABLE support_guest_identities (visitor_session_hash TEXT PRIMARY KEY NOT NULL CHECK(length(visitor_session_hash)=64),visitor_key_hash TEXT NOT NULL CHECK(length(visitor_key_hash)=64),principal_id TEXT NOT NULL UNIQUE REFERENCES support_principals(principal_id) ON DELETE RESTRICT,guest_name TEXT NOT NULL CHECK(length(guest_name) BETWEEN 2 AND 120),guest_email TEXT NOT NULL CHECK(length(guest_email) BETWEEN 3 AND 254),email_verified_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL)",
      "CREATE INDEX idx_support_guest_identities_visitor ON support_guest_identities (visitor_key_hash,updated_at DESC)",
      "CREATE INDEX idx_support_guest_identities_email ON support_guest_identities (guest_email,updated_at DESC)"
    ]
  },
  {
    id: "0054_guest_ticket_email_otp",
    statements: [
      "ALTER TABLE support_guest_identities ADD COLUMN otp_hash TEXT",
      "ALTER TABLE support_guest_identities ADD COLUMN otp_expires_at TEXT",
      "ALTER TABLE support_guest_identities ADD COLUMN otp_sent_at TEXT",
      "ALTER TABLE support_guest_identities ADD COLUMN otp_attempts INTEGER NOT NULL DEFAULT 0 CHECK(otp_attempts BETWEEN 0 AND 5)",
      "ALTER TABLE support_guest_identities ADD COLUMN otp_send_count INTEGER NOT NULL DEFAULT 0 CHECK(otp_send_count BETWEEN 0 AND 10)",
      "ALTER TABLE support_guest_identities ADD COLUMN otp_window_started_at TEXT"
    ]
  },
  {
    id: "0055_guest_ticket_access_per_ticket",
    statements: [
      "CREATE TABLE support_guest_ticket_access (ticket_id TEXT PRIMARY KEY NOT NULL REFERENCES support_tickets(ticket_id) ON DELETE CASCADE,guest_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,visitor_key_hash TEXT NOT NULL CHECK(length(visitor_key_hash)=64),visitor_session_hash TEXT NOT NULL CHECK(length(visitor_session_hash)=64),guest_email TEXT NOT NULL CHECK(length(guest_email)<=254),email_verified_at TEXT,otp_hash TEXT,otp_expires_at TEXT,otp_sent_at TEXT,otp_attempts INTEGER NOT NULL DEFAULT 0 CHECK(otp_attempts BETWEEN 0 AND 5),otp_send_count INTEGER NOT NULL DEFAULT 0 CHECK(otp_send_count BETWEEN 0 AND 5),otp_window_started_at TEXT,created_at TEXT NOT NULL,updated_at TEXT NOT NULL,UNIQUE(ticket_id,visitor_session_hash))",
      "CREATE INDEX idx_support_guest_ticket_access_owner ON support_guest_ticket_access (visitor_key_hash,visitor_session_hash,ticket_id)",
      "CREATE INDEX idx_support_guest_ticket_access_email ON support_guest_ticket_access (guest_email,created_at DESC)"
    ]
  },
  {
    id: "0056_live_chat_typing_presence",
    statements: [
      "CREATE TABLE support_conversation_typing (conversation_id TEXT NOT NULL REFERENCES support_conversations(conversation_id) ON DELETE CASCADE,principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,actor_type TEXT NOT NULL CHECK(actor_type IN ('visitor','agent')),is_typing INTEGER NOT NULL DEFAULT 0 CHECK(is_typing IN (0,1)),updated_at TEXT NOT NULL,expires_at TEXT NOT NULL,PRIMARY KEY(conversation_id,principal_id))",
      "CREATE INDEX idx_support_conversation_typing_active ON support_conversation_typing (conversation_id,actor_type,is_typing,expires_at)"
    ]
  },
  {
    id: "0057_shared_email_inbox",
    statements: [
      `CREATE TABLE support_email_mailboxes (
        mailbox_id TEXT PRIMARY KEY NOT NULL,
        email_address TEXT NOT NULL UNIQUE COLLATE NOCASE,
        display_name TEXT NOT NULL CHECK(length(display_name) BETWEEN 1 AND 120),
        assignment_mode TEXT NOT NULL DEFAULT 'automatic' CHECK(assignment_mode IN ('automatic','manual')),
        is_active INTEGER NOT NULL DEFAULT 1 CHECK(is_active IN (0,1)),
        created_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      )`,
      `CREATE TABLE support_email_threads (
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
      )`,
      `CREATE TABLE support_email_messages (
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
      )`,
      `CREATE TABLE support_email_attachments (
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
      )`,
      `CREATE TABLE support_email_thread_reads (
        thread_id TEXT NOT NULL REFERENCES support_email_threads(thread_id) ON DELETE CASCADE,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,
        last_read_at TEXT NOT NULL,
        PRIMARY KEY(thread_id,principal_id)
      )`,
      `CREATE TABLE support_email_assignment_events (
        event_id TEXT PRIMARY KEY NOT NULL,
        thread_id TEXT NOT NULL REFERENCES support_email_threads(thread_id) ON DELETE RESTRICT,
        actor_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        previous_agent_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        assigned_agent_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        assignment_type TEXT NOT NULL CHECK(assignment_type IN ('automatic','manual','claim','unassign')),
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_email_threads_mailbox_activity ON support_email_threads(mailbox_id,status,last_message_at DESC,thread_id DESC)",
      "CREATE INDEX idx_support_email_threads_assignee_activity ON support_email_threads(assigned_agent_principal_id,status,last_message_at DESC,thread_id DESC)",
      "CREATE INDEX idx_support_email_messages_thread ON support_email_messages(thread_id,created_at,message_id)",
      "CREATE INDEX idx_support_email_messages_internet_id ON support_email_messages(mailbox_id,internet_message_id)",
      "CREATE INDEX idx_support_email_attachments_message ON support_email_attachments(message_id)",
      "CREATE INDEX idx_support_email_attachment_scan ON support_email_attachments(scan_status,scan_next_attempt_at,scan_lease_expires_at,created_at)",
      "CREATE INDEX idx_support_email_assignments_thread ON support_email_assignment_events(thread_id,created_at DESC)"
    ]
  },
  {
    id: "0058_internal_team_messaging",
    statements: [
      `CREATE TABLE support_team_conversations (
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
      )`,
      "CREATE UNIQUE INDEX idx_support_team_direct_key ON support_team_conversations(direct_key) WHERE direct_key IS NOT NULL",
      "CREATE INDEX idx_support_team_conversations_activity ON support_team_conversations(status,last_message_at DESC,conversation_id DESC)",
      `CREATE TABLE support_team_members (
        conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        member_role TEXT NOT NULL DEFAULT 'member' CHECK(member_role IN ('owner','moderator','member')),
        added_by_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        joined_at TEXT NOT NULL,
        left_at TEXT,
        last_read_sequence INTEGER NOT NULL DEFAULT 0 CHECK(last_read_sequence >= 0),
        PRIMARY KEY(conversation_id,principal_id)
      )`,
      "CREATE UNIQUE INDEX idx_support_team_active_owner_unique ON support_team_members(conversation_id) WHERE member_role='owner' AND left_at IS NULL",
      "CREATE INDEX idx_support_team_members_principal ON support_team_members(principal_id,left_at,conversation_id)",
      "CREATE INDEX idx_support_team_members_conversation ON support_team_members(conversation_id,left_at,joined_at)",
      `CREATE TABLE support_team_messages (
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
      )`,
      "CREATE INDEX idx_support_team_messages_conversation ON support_team_messages(conversation_id,sequence DESC)",
      "CREATE INDEX idx_support_team_messages_sender ON support_team_messages(sender_principal_id,created_at DESC)",
      `CREATE TABLE support_team_mentions (
        message_id TEXT NOT NULL REFERENCES support_team_messages(message_id) ON DELETE CASCADE,
        conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE CASCADE,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        PRIMARY KEY(message_id,principal_id)
      )`,
      "CREATE INDEX idx_support_team_mentions_principal ON support_team_mentions(principal_id,created_at DESC)",
      `CREATE TABLE support_team_member_events (
        event_id TEXT PRIMARY KEY NOT NULL,
        conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
        actor_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        target_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        event_type TEXT NOT NULL CHECK(event_type IN ('added','removed','left','role_changed')),
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_team_member_events_conversation ON support_team_member_events(conversation_id,created_at DESC)"
    ]
  },
  {
    id: "0059_team_message_reactions",
    statements: [
      `CREATE TABLE support_team_reactions (
        message_id TEXT NOT NULL REFERENCES support_team_messages(message_id) ON DELETE CASCADE,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,
        emoji TEXT NOT NULL CHECK(emoji IN ('👍','❤️','😂','👀','🎉','✅','🙏')),
        created_at TEXT NOT NULL,
        PRIMARY KEY(message_id,principal_id,emoji)
      )`,
      "CREATE INDEX idx_support_team_reactions_message ON support_team_reactions(message_id,emoji)"
    ]
  },
  {
    id: "0060_team_file_attachments",
    statements: [
      `CREATE TABLE support_team_attachments (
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
      )`,
      "CREATE INDEX idx_support_team_attachments_message ON support_team_attachments(message_id,created_at)",
      "CREATE INDEX idx_support_team_attachments_scan ON support_team_attachments(scan_status,scan_next_attempt_at,scan_lease_expires_at,created_at)",
      "CREATE INDEX idx_support_team_attachments_cleanup ON support_team_attachments(status,expires_at,created_at)",
      `CREATE TABLE support_team_attachment_scan_events (
        event_id TEXT PRIMARY KEY NOT NULL,
        attachment_id TEXT NOT NULL REFERENCES support_team_attachments(attachment_id) ON DELETE RESTRICT,
        attempt_number INTEGER NOT NULL CHECK(attempt_number > 0),
        outcome TEXT NOT NULL CHECK(outcome IN ('clean','rejected','failed')),
        error_code TEXT,
        scanner_sha256 TEXT,
        created_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_team_attachment_scan_events_attachment ON support_team_attachment_scan_events(attachment_id,created_at DESC)"
    ]
  },
  {
    id: "0061_team_message_search_index",
    statements: [
      "CREATE INDEX idx_support_team_messages_created ON support_team_messages(created_at DESC,message_id DESC)"
    ]
  },
  {
    id: "0062_team_pins_and_saved_conversations",
    statements: [
      `CREATE TABLE support_team_message_pins (
        conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
        message_id TEXT NOT NULL REFERENCES support_team_messages(message_id) ON DELETE RESTRICT,
        pinned_by_principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        pinned_at TEXT NOT NULL,
        PRIMARY KEY(conversation_id,message_id)
      )`,
      "CREATE INDEX idx_support_team_message_pins_conversation ON support_team_message_pins(conversation_id,pinned_at DESC,message_id)",
      `CREATE TABLE support_team_saved_conversations (
        conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        saved_at TEXT NOT NULL,
        PRIMARY KEY(conversation_id,principal_id)
      )`,
      "CREATE INDEX idx_support_team_saved_conversations_principal ON support_team_saved_conversations(principal_id,saved_at DESC,conversation_id)"
    ]
  },
  {
    id: "0063_team_presence_and_typing",
    statements: [
      `CREATE TABLE support_team_presence (
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,
        client_id TEXT NOT NULL,
        conversation_id TEXT REFERENCES support_team_conversations(conversation_id) ON DELETE SET NULL,
        last_seen_at TEXT NOT NULL,
        typing_until_at TEXT,
        PRIMARY KEY(principal_id,client_id),
        CHECK (length(client_id) BETWEEN 8 AND 128),
        CHECK (typing_until_at IS NULL OR conversation_id IS NOT NULL)
      )`,
      "CREATE INDEX idx_support_team_presence_principal_seen ON support_team_presence(principal_id,last_seen_at DESC)",
      "CREATE INDEX idx_support_team_presence_conversation_typing ON support_team_presence(conversation_id,principal_id,typing_until_at)"
    ]
  },
  {
    id: "0064_team_notification_preferences",
    statements: [
      `CREATE TABLE support_team_notification_preferences (
        conversation_id TEXT NOT NULL REFERENCES support_team_conversations(conversation_id) ON DELETE RESTRICT,
        principal_id TEXT NOT NULL REFERENCES support_principals(principal_id) ON DELETE RESTRICT,
        muted_until_at TEXT,
        updated_at TEXT NOT NULL,
        PRIMARY KEY(conversation_id,principal_id)
      )`,
      "CREATE INDEX idx_support_team_notification_preferences_principal ON support_team_notification_preferences(principal_id,muted_until_at,conversation_id)"
    ]
  },
  {
    id: "0065_team_notification_settings",
    statements: [
      `CREATE TABLE support_team_notification_settings (
        principal_id TEXT PRIMARY KEY NOT NULL REFERENCES support_principals(principal_id) ON DELETE CASCADE,
        notify_mode TEXT NOT NULL DEFAULT 'all' CHECK (notify_mode IN ('all','mentions','off')),
        desktop_alerts_enabled INTEGER NOT NULL DEFAULT 1 CHECK (desktop_alerts_enabled IN (0,1)),
        sound_alerts_enabled INTEGER NOT NULL DEFAULT 1 CHECK (sound_alerts_enabled IN (0,1)),
        updated_at TEXT NOT NULL
      )`,
      "CREATE INDEX idx_support_team_notification_settings_mode ON support_team_notification_settings(notify_mode,desktop_alerts_enabled,principal_id)"
    ]
  },
  {
    id: "0066_email_outbound_compose_sender_tracking",
    statements: [
      "ALTER TABLE support_email_messages ADD COLUMN sender_principal_id TEXT REFERENCES support_principals(principal_id) ON DELETE SET NULL",
      "UPDATE support_email_messages SET sender_principal_id=(SELECT assigned_agent_principal_id FROM support_email_threads WHERE support_email_threads.thread_id=support_email_messages.thread_id) WHERE direction='outbound' AND sender_principal_id IS NULL",
      "CREATE INDEX idx_support_email_messages_sender_sent ON support_email_messages(sender_principal_id,send_status,created_at DESC,thread_id)"
    ]
  }
];
