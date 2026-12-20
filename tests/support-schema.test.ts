import { describe, expect, it } from "vitest";
import { migrations } from "../src/db/registry";

const support = migrations.find((migration) => migration.id === "0003_support_domain");
const sql = support?.statements.join("\n") ?? "";

describe("support domain migration", () => {
  it("is a new additive migration after identity and sessions", () => {
    expect(migrations.map((migration) => migration.id)).toEqual([
      "0001_identity_core",
      "0002_auth_sessions",
      "0003_support_domain",
      "0004_agent_presence_timezone",
      "0005_live_chat_queue",
      "0006_live_chat_declines",
      "0007_outbox_recipient_delivery",
      "0008_staff_invitations",
      "0009_live_chat_assignment_history",
      "0010_active_ai_conversation",
      "0011_ai_response_jobs",
      "0012_one_ticket_per_ai_handoff",
      "0013_ai_live_chat_escalation",
      "0014_ticket_retention_hold",
      "0015_ticket_retention_policy",
      "0016_ticket_quality_reviews",
      "0017_ticket_sla_breaches",
      "0018_ticket_sla_policy",
      "0019_ticket_sla_pause",
      "0020_sla_business_hours",
      "0021_ticket_sla_escalations",
      "0022_ticket_sla_escalation_levels",
      "0023_customer_notification_reads",
      "0024_web_push_subscriptions",
      "0025_web_push_delivery_leases",
      "0026_notification_inbox_indexes",
      "0027_attachment_scan_leases",
      "0028_attachment_scan_retry_control",
      "0029_attachment_scan_events",
      "0030_allow_multiple_historical_handoffs",
      "0031_ai_knowledge_base",
      "0032_knowledge_article_editor",
      "0033_knowledge_categories",
      "0034_knowledge_article_tags",
      "0035_knowledge_faqs",
      "0036_knowledge_article_feedback",
      "0037_knowledge_usage_analytics",
      "0038_knowledge_search_synonyms",
      "0039_agent_ticket_capacity",
      "0040_ticket_satisfaction",
      "0041_canned_responses",
      "0042_ticket_tags",
      "0047_staff_password_auth",
      "0048_customer_sso_identity_link",
      "0049_workspace_profile_settings",
      "0050_reference_ai_widget_guest_sessions",
      "0051_public_ai_answer_feedback",
      "0052_guest_ai_ticket_contact",
      "0053_guest_live_chat_identities",
      "0054_guest_ticket_email_otp",
      "0055_guest_ticket_access_per_ticket",
      "0056_live_chat_typing_presence",
      "0057_shared_email_inbox",
      "0058_internal_team_messaging",
      "0059_team_message_reactions",
      "0060_team_file_attachments",
      "0061_team_message_search_index",
      "0062_team_pins_and_saved_conversations",
      "0063_team_presence_and_typing",
      "0064_team_notification_preferences",
      "0065_team_notification_settings",
      "0066_email_outbound_compose_sender_tracking",
    ]);
    expect(support).toBeDefined();
  });

  it("adds private Team conversation, membership, message and mention tables", () => {
    const migration = migrations.find(item => item.id === "0058_internal_team_messaging");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    for (const table of [
      "support_team_conversations",
      "support_team_members",
      "support_team_messages",
      "support_team_mentions",
      "support_team_member_events",
    ]) expect(migrationSql).toContain("CREATE TABLE " + table);
    expect(migrationSql).toContain("UNIQUE(conversation_id,sender_principal_id,client_message_id)");
    expect(migrationSql).toContain("member_role IN ('owner','moderator','member')");
    expect(migrationSql).toContain("idx_support_team_active_owner_unique");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

  it("adds member-scoped Team message reactions with a fixed emoji allow-list", () => {
    const migration = migrations.find(item => item.id === "0059_team_message_reactions");
    const sql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_team_reactions");
    expect(sql).toContain("PRIMARY KEY(message_id,principal_id,emoji)");
    expect(sql).toContain("idx_support_team_reactions_message");
    expect(sql).toContain("emoji IN ('👍','❤️','😂','👀','🎉','✅','🙏')");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

  it("adds private Team file metadata, scanner leases and scan history", () => {
    const migration = migrations.find(item => item.id === "0060_team_file_attachments");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    for (const table of ["support_team_attachments","support_team_attachment_scan_events"]) {
      expect(migrationSql).toContain("CREATE TABLE " + table);
    }
    expect(migrationSql).toContain("REFERENCES support_team_conversations");
    expect(migrationSql).toContain("REFERENCES support_team_messages");
    expect(migrationSql).toContain("sha256_hex TEXT NOT NULL CHECK(length(sha256_hex)=64)");
    expect(migrationSql).toContain("scan_status IN ('pending','clean','rejected','error')");
    expect(migrationSql).toContain("scan_lease_token");
    expect(migrationSql).toContain("idx_support_team_attachments_cleanup");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

  it("adds the chronological Team message search index without modifying message records", () => {
    const migration = migrations.find(item => item.id === "0061_team_message_search_index");
    const sql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("idx_support_team_messages_created");
    expect(sql).toContain("ON support_team_messages(created_at DESC,message_id DESC)");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM|UPDATE support_team_messages/i);
  });

  it("adds member-scoped Team pins and per-staff saved conversation records", () => {
    const migration = migrations.find(item => item.id === "0062_team_pins_and_saved_conversations");
    const sql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_team_message_pins");
    expect(sql).toContain("PRIMARY KEY(conversation_id,message_id)");
    expect(sql).toContain("CREATE TABLE support_team_saved_conversations");
    expect(sql).toContain("PRIMARY KEY(conversation_id,principal_id)");
    expect(sql).toContain("idx_support_team_saved_conversations_principal");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

  it("adds private, member-specific Team notification mute preferences", () => {
    const migration = migrations.find(item => item.id === "0064_team_notification_preferences");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(migrationSql).toContain("CREATE TABLE support_team_notification_preferences");
    expect(migrationSql).toContain("PRIMARY KEY(conversation_id,principal_id)");
    expect(migrationSql).toContain("muted_until_at TEXT");
    expect(migrationSql).toContain("idx_support_team_notification_preferences_principal");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM|UPDATE support_team_messages/i);
  });

  it("adds per-staff Team alert mode and channel preferences", () => {
    const migration = migrations.find(item => item.id === "0065_team_notification_settings");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(migrationSql).toContain("CREATE TABLE support_team_notification_settings");
    expect(migrationSql).toContain("notify_mode TEXT NOT NULL DEFAULT 'all'");
    expect(migrationSql).toContain("notify_mode IN ('all','mentions','off')");
    expect(migrationSql).toContain("desktop_alerts_enabled INTEGER NOT NULL DEFAULT 1");
    expect(migrationSql).toContain("sound_alerts_enabled INTEGER NOT NULL DEFAULT 1");
    expect(migrationSql).toContain("principal_id TEXT PRIMARY KEY NOT NULL");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

  it("adds outbound email sender tracking and a Sent-folder index", () => {
    const migration=migrations.find(item=>item.id==="0066_email_outbound_compose_sender_tracking");
    const sql=migration?.statements.join("\\n")??"";
    expect(migration).toBeDefined();
    expect(sql).toContain("ALTER TABLE support_email_messages ADD COLUMN sender_principal_id TEXT REFERENCES support_principals");
    expect(sql).toContain("WHERE direction='outbound' AND sender_principal_id IS NULL");
    expect(sql).toContain("idx_support_email_messages_sender_sent");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

  it("preserves legacy WordPress links while allowing a separate customer identity for staff-linked users", () => {
    const migration = migrations.find(item => item.id === "0048_customer_sso_identity_link");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(migrationSql).toContain("wordpress_customer");
    expect(migrationSql).toContain("provider IN ('wordpress', 'wordpress_customer')");
    expect(migrationSql).toContain("INSERT INTO external_identities");
    expect(migrationSql).toContain("FROM external_identities_legacy");
    expect(migrationSql).toContain("UNIQUE (provider, external_subject)");
    expect(migrationSql).toContain("UNIQUE (provider, principal_id)");
    expect(migrationSql).toContain("CREATE INDEX idx_external_identities_principal");
  });

  it("adds an administrator-owned search synonym dictionary without changing article content", () => {
    const migration = migrations.find(item => item.id === "0038_knowledge_search_synonyms");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(migrationSql).toContain("support_knowledge_search_synonyms");
    expect(migrationSql).toContain("normalized_term TEXT NOT NULL UNIQUE");
    expect(migrationSql).toContain("synonyms_json TEXT NOT NULL CHECK (json_valid(synonyms_json))");
    expect(migrationSql).toContain("created_by_principal_id");
    expect(migrationSql).toContain("updated_by_principal_id");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM|UPDATE support_knowledge_articles/i);
  });

  it("adds privacy-conscious Knowledge Base analytics tables without storing search text or identity", () => {
    const migration = migrations.find(item => item.id === "0037_knowledge_usage_analytics");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(migrationSql).toContain("support_knowledge_article_views");
    expect(migrationSql).toContain("UNIQUE(article_id,visitor_key_hash,view_date)");
    expect(migrationSql).toContain("support_knowledge_search_activity");
    expect(migrationSql).toContain("UNIQUE(visitor_key_hash,bucket_start)");
    expect(migrationSql).not.toMatch(/search_query|ip_address|customer_principal_id/i);
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

  it("adds a bounded, non-destructive retention policy default", () => {
    const migration=migrations.find(item=>item.id==="0015_ticket_retention_policy");
    const migrationSql=migration?.statements.join("\\n")??"";
    expect(migration).toBeDefined();
    expect(migrationSql).toContain("retention_days BETWEEN 30 AND 3650");
    expect(migrationSql).toContain("VALUES (1,365");
    expect(migrationSql).not.toMatch(/\\b(DROP TABLE|DELETE FROM)\\b/i);
  });

  it("adds notification inbox indexes without changing notification records", () => {
    const migration = migrations.find((item) => item.id === "0026_notification_inbox_indexes");
    const migrationSql = migration?.statements.join("\n") ?? "";
    expect(migrationSql).toContain("idx_support_outbox_deliveries_principal_event");
    expect(migrationSql).toContain("idx_support_outbox_notification_feed");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

  it("adds an idempotent per-recipient outbox delivery ledger", () => {
    const delivery = migrations.find((migration) => migration.id === "0007_outbox_recipient_delivery");
    const deliverySql = delivery?.statements.join("\n") ?? "";
    expect(delivery).toBeDefined();
    expect(deliverySql).toContain("PRIMARY KEY (event_id, principal_id)");
    expect(deliverySql).toContain("status IN ('pending', 'delivered', 'dead')");
    expect(deliverySql).toContain("available_at TEXT NOT NULL");
    expect(deliverySql).toContain("delivered_at TEXT");
    expect(deliverySql).toContain("last_error TEXT");
    expect(deliverySql).not.toMatch(/\b(DROP TABLE|DELETE FROM)\b/i);
  });

  it("records live-chat assignment history additively and preserves one active assignment", () => {
    const migration = migrations.find((item) => item.id === "0009_live_chat_assignment_history");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(migrationSql).toContain("CREATE TABLE support_live_chat_assignments");
    expect(migrationSql).toContain("assignment_type IN ('automatic', 'manual', 'transfer', 'restore')");
    expect(migrationSql).toContain("WHERE ended_at IS NULL");
    expect(migrationSql).toContain("INSERT INTO support_live_chat_assignments");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

  it("enforces one ticket per source AI conversation", () => {
    const migration = migrations.find((item) => item.id === "0012_one_ticket_per_ai_handoff");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migrationSql).toContain("CREATE UNIQUE INDEX idx_support_ticket_one_handoff_per_ai_conversation");
    expect(migrationSql).toContain("WHERE origin_ai_conversation_id IS NOT NULL");
  });

  it("allows multiple historical tickets to retain the same AI conversation origin", () => {
    const migration = migrations.find((item) => item.id === "0030_allow_multiple_historical_handoffs");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(migrationSql).toContain("DROP INDEX idx_support_ticket_one_handoff_per_ai_conversation");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM|UPDATE support_tickets/i);
  });

  it("links an AI source to at most one live-agent chat", () => {
    const migration = migrations.find((item) => item.id === "0013_ai_live_chat_escalation");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migrationSql).toContain("origin_ai_conversation_id");
    expect(migrationSql).toContain("CREATE UNIQUE INDEX idx_live_chat_one_per_ai_conversation");
  });

  it("adds retention-hold metadata without destructive deletion statements", () => {
    const migration = migrations.find((item) => item.id === "0014_ticket_retention_hold");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migrationSql).toContain("retention_hold_at TEXT");
    expect(migrationSql).toContain("retention_hold_by_principal_id TEXT");
    expect(migrationSql).toContain("retention_hold_reason TEXT");
    expect(migrationSql).toContain("idx_support_tickets_retention_hold");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

  it("creates the complete first-pass support domain", () => {
    for (const table of [
      "support_conversations", "support_tickets", "support_messages",
      "support_ticket_assignments", "support_conversation_participants",
      "support_read_cursors", "support_idempotency_keys", "support_outbox",
      "support_attachments", "support_audit_events", "support_legacy_mappings",
      "support_agent_presence",
    ]) {
      expect(sql).toContain(`CREATE TABLE ${table}`);
    }
  });

  it("keeps AI and human conversations distinct and preserves the source AI conversation", () => {
    expect(sql).toContain("conversation_type IN ('ai', 'human')");
    expect(sql).toContain("origin_ai_conversation_id TEXT REFERENCES support_conversations");
    expect(sql).toContain("human_conversation_id TEXT REFERENCES support_conversations");
  });

  it("models explicit visibility and internal handoff artefacts", () => {
    expect(sql).toContain("message_kind IN ('message', 'system_event', 'internal_note', 'handoff_summary')");
    expect(sql).toContain("visibility IN ('public', 'internal')");
  });

  it("uses committed sequence fields and idempotency rather than auto-increment cursors", () => {
    expect(sql).toContain("last_committed_sequence INTEGER NOT NULL DEFAULT 0");
    expect(sql).toContain("UNIQUE (conversation_id, conversation_sequence)");
    expect(sql).toContain("UNIQUE (ticket_id, ticket_sequence)");
    expect(sql).toContain("PRIMARY KEY (scope, idempotency_key)");
    expect(sql).toContain("event_key TEXT NOT NULL UNIQUE");
  });

  it("includes leases and retry state for durable outbox delivery", () => {
    expect(sql).toContain("status IN ('pending', 'processing', 'delivered', 'dead')");
    expect(sql).toContain("lease_owner TEXT");
    expect(sql).toContain("lease_expires_at TEXT");
    expect(sql).toContain("attempts INTEGER NOT NULL DEFAULT 0");
  });

  it("preserves legacy source IDs without destructive migration statements", () => {
    expect(sql).toContain("source_entity_id TEXT NOT NULL");
    expect(sql).toContain("target_entity_id TEXT NOT NULL");
    expect(sql).not.toMatch(/\b(DROP TABLE|DELETE FROM|ALTER TABLE)\b/i);
  });

  it("enforces ticket status and priority vocabularies", () => {
    expect(sql).toContain("status IN ('queued', 'pending_email', 'active', 'waiting_agent', 'waiting_customer', 'closed', 'archived', 'converted')");
    expect(sql).toContain("priority IN ('low', 'normal', 'high', 'urgent')");
  });
});


describe("reference AI widget guest-session migration", () => {
  it("binds each public AI session to a visitor hash and queues visitor messages", () => {
    const migration = migrations.find((item) => item.id === "0050_reference_ai_widget_guest_sessions");
    const migrationSql = migration?.statements.join("\n") ?? "";
    expect(migration).toBeDefined();
    expect(migrationSql).toContain("ALTER TABLE support_conversations ADD COLUMN visitor_session_hash TEXT");
    expect(migrationSql).toContain("idx_support_ai_one_active_per_visitor_session");
    expect(migrationSql).toContain("idx_support_ai_visitor_history");
    expect(migrationSql).toContain("DROP TRIGGER trg_support_ai_response_job_enqueue");
    expect(migrationSql).toContain("NEW.sender_type IN ('customer','visitor')");
    expect(migrationSql).toContain("support_ai_response_jobs");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM|UPDATE support_tickets/i);
  });
});


describe("public AI answer feedback migration", () => {
  it("stores one visitor-scoped rating per saved assistant answer", () => {
    const migration = migrations.find((item) => item.id === "0051_public_ai_answer_feedback");
    const sql = migration?.statements.join("\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_ai_answer_feedback");
    expect(sql).toContain("message_id TEXT NOT NULL REFERENCES support_messages");
    expect(sql).toContain("visitor_key_hash TEXT NOT NULL");
    expect(sql).toContain("helpful INTEGER NOT NULL CHECK(helpful IN (0,1))");
    expect(sql).toContain("UNIQUE(message_id,visitor_key_hash)");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM|UPDATE support_tickets/i);
  });
});


describe("guest AI ticket contact migration", () => {
  it("adds bounded guest contact fields without changing existing ticket records", () => {
    const migration = migrations.find((item) => item.id === "0052_guest_ai_ticket_contact");
    const sql = migration?.statements.join("\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("ALTER TABLE support_tickets ADD COLUMN guest_name");
    expect(sql).toContain("ALTER TABLE support_tickets ADD COLUMN guest_email");
    expect(sql).toContain("DEFAULT ''");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM|UPDATE support_tickets/i);
  });
});


describe("guest live chat identity migration", () => {
  it("stores hashed browser/session ownership and a non-authenticating customer principal", () => {
    const migration = migrations.find((item) => item.id === "0053_guest_live_chat_identities");
    const sql = migration?.statements.join("\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_guest_identities");
    expect(sql).toContain("visitor_session_hash TEXT PRIMARY KEY");
    expect(sql).toContain("visitor_key_hash TEXT NOT NULL");
    expect(sql).toContain("principal_id TEXT NOT NULL UNIQUE REFERENCES support_principals");
    expect(sql).toContain("email_verified_at TEXT");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});


describe("guest ticket email OTP migration", () => {
  it("adds bounded single-use code state to hashed guest identities", () => {
    const migration = migrations.find((item) => item.id === "0054_guest_ticket_email_otp");
    const sql = migration?.statements.join("\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("ADD COLUMN otp_hash TEXT");
    expect(sql).toContain("ADD COLUMN otp_expires_at TEXT");
    expect(sql).toContain("ADD COLUMN otp_attempts INTEGER NOT NULL DEFAULT 0");
    expect(sql).toContain("ADD COLUMN otp_send_count INTEGER NOT NULL DEFAULT 0");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});


describe("per-ticket guest access migration", () => {
  it("isolates OTP hashes and verification state to one guest ticket", () => {
    const migration = migrations.find((item) => item.id === "0055_guest_ticket_access_per_ticket");
    const sql = migration?.statements.join("\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_guest_ticket_access");
    expect(sql).toContain("ticket_id TEXT PRIMARY KEY");
    expect(sql).toContain("visitor_session_hash TEXT NOT NULL");
    expect(sql).toContain("otp_hash TEXT");
    expect(sql).toContain("email_verified_at TEXT");
    expect(sql).toContain("UNIQUE(ticket_id,visitor_session_hash)");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});

describe("staff invitation migration", () => {
  it("stores only token hashes and models one-time invitation lifecycle", () => {
    const migration = migrations.find((item) => item.id === "0008_staff_invitations");
    const sql = migration?.statements.join("\n") ?? "";
    expect(sql).toContain("token_hash TEXT NOT NULL UNIQUE");
    expect(sql).toContain("email_normalized TEXT NOT NULL");
    expect(sql).toContain("role IN ('agent', 'supervisor', 'admin')");
    expect(sql).toContain("expires_at INTEGER NOT NULL");
    expect(sql).toContain("accepted_at INTEGER");
    expect(sql).toContain("revoked_at INTEGER");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});

describe("attachment scan lease migration", () => {
  it("adds a unique per-attachment lease with expiry for cross-isolate scan claims", () => {
    const migration = migrations.find((item) => item.id === "0027_attachment_scan_leases");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migrationSql).toContain("attachment_id TEXT PRIMARY KEY");
    expect(migrationSql).toContain("lease_token TEXT NOT NULL");
    expect(migrationSql).toContain("lease_expires_at TEXT NOT NULL");
    expect(migrationSql).toContain("idx_support_attachment_scan_lease_expiry");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});

describe("attachment scan retry migration", () => {
  it("adds indexed retry scheduling and bounded diagnostic fields without dropping quarantined files", () => {
    const migration = migrations.find((item) => item.id === "0028_attachment_scan_retry_control");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migrationSql).toContain("scan_attempts INTEGER NOT NULL DEFAULT 0");
    expect(migrationSql).toContain("scan_next_attempt_at TEXT");
    expect(migrationSql).toContain("scan_last_error TEXT");
    expect(migrationSql).toContain("idx_support_attachments_scan_due");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});

describe("attachment scan event migration", () => {
  it("stores immutable per-attempt outcomes without file bytes or object keys", () => {
    const migration = migrations.find((item) => item.id === "0029_attachment_scan_events");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migrationSql).toContain("CREATE TABLE support_attachment_scan_events");
    expect(migrationSql).toContain("attempt_number INTEGER NOT NULL");
    expect(migrationSql).toContain("outcome IN ('clean','rejected','failed')");
    expect(migrationSql).toContain("error_code TEXT");
    expect(migrationSql).toContain("scanner_sha256 TEXT");
    expect(migrationSql).toContain("idx_support_attachment_scan_events_attachment");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
  it("adds a published/draft knowledge base without destructive changes", () => {
    const migration = migrations.find((item) => item.id === "0031_ai_knowledge_base");
    const migrationSql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(migrationSql).toContain("CREATE TABLE support_knowledge_articles");
    expect(migrationSql).toContain("status IN ('draft','published','archived')");
    expect(migrationSql).toContain("body_markdown");
    expect(migrationSql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });

});

describe("knowledge article editor migration", () => {
  it("adds editable SEO metadata, ordering, versioning and immutable revisions", () => {
    const migration = migrations.find((item) => item.id === "0032_knowledge_article_editor");
    const sql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("meta_title TEXT NOT NULL DEFAULT ''");
    expect(sql).toContain("meta_description TEXT NOT NULL DEFAULT ''");
    expect(sql).toContain("meta_keywords TEXT NOT NULL DEFAULT ''");
    expect(sql).toContain("schema_type TEXT NOT NULL DEFAULT 'inherit'");
    expect(sql).toContain("robots_meta TEXT NOT NULL DEFAULT 'inherit'");
    expect(sql).toContain("sort_order INTEGER NOT NULL DEFAULT 0");
    expect(sql).toContain("version INTEGER NOT NULL DEFAULT 1");
    expect(sql).toContain("CREATE TABLE support_knowledge_article_revisions");
    expect(sql).toContain("UNIQUE(article_id, article_version)");
    expect(sql).toContain("json_object(");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});

describe("knowledge categories migration", () => {
  it("adds a hierarchical taxonomy and multi-category article relation without destructive operations", () => {
    const migration = migrations.find(item => item.id === "0033_knowledge_categories");
    const sql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_knowledge_categories");
    expect(sql).toContain("parent_category_id TEXT REFERENCES support_knowledge_categories");
    expect(sql).toContain("CREATE TABLE support_knowledge_article_categories");
    expect(sql).toContain("PRIMARY KEY (article_id, category_id)");
    expect(sql).toContain("INSERT INTO support_knowledge_categories");
    expect(sql).toContain("INSERT OR IGNORE INTO support_knowledge_article_categories");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});


describe("knowledge article tags migration", () => {
  it("adds normalized tags and article relations without destructive operations", () => {
    const migration = migrations.find(item => item.id === "0034_knowledge_article_tags");
    const sql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_knowledge_tags");
    expect(sql).toContain("slug TEXT NOT NULL UNIQUE");
    expect(sql).toContain("CREATE TABLE support_knowledge_article_tags");
    expect(sql).toContain("PRIMARY KEY (article_id, tag_id)");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});

describe("knowledge FAQ migration", () => {
  it("adds searchable FAQs and immutable revision history without destructive changes", () => {
    const migration = migrations.find(item => item.id === "0035_knowledge_faqs");
    const sql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_knowledge_faqs");
    expect(sql).toContain("question TEXT NOT NULL");
    expect(sql).toContain("answer_markdown TEXT NOT NULL");
    expect(sql).toContain("CREATE TABLE support_knowledge_faq_revisions");
    expect(sql).toContain("UNIQUE(faq_id, faq_version)");
    expect(sql).toContain("idx_support_knowledge_faq_status_order");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});


describe("knowledge article feedback migration", () => {
  it("stores anonymous hashed votes and optional comments without destructive changes", () => {
    const migration = migrations.find(item => item.id === "0036_knowledge_article_feedback");
    const sql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_knowledge_article_feedback");
    expect(sql).toContain("visitor_key_hash TEXT NOT NULL");
    expect(sql).toContain("helpful INTEGER NOT NULL CHECK (helpful IN (0,1))");
    expect(sql).toContain("comment TEXT NOT NULL DEFAULT ''");
    expect(sql).toContain("UNIQUE(article_id,visitor_key_hash)");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});


describe("staff password authentication migration", () => {
  it("adds isolated credential and login-throttle storage without changing identity rows", () => {
    const migration = migrations.find(item => item.id === "0047_staff_password_auth");
    const sql = migration?.statements.join("\\n") ?? "";
    expect(migration).toBeDefined();
    expect(sql).toContain("CREATE TABLE support_staff_credentials");
    expect(sql).toContain("password_salt TEXT NOT NULL");
    expect(sql).toContain("password_hash TEXT NOT NULL");
    expect(sql).toContain("password_iterations INTEGER NOT NULL");
    expect(sql).toContain("CREATE TABLE support_staff_login_throttles");
    expect(sql).toContain("throttle_key TEXT PRIMARY KEY");
    expect(sql).not.toMatch(/DROP TABLE|DELETE FROM/i);
  });
});
