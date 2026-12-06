# Legacy HelpCenter/HCK to support-domain mapping

This mapping is grounded in the read-only MySQL schema inventory captured on 2026-12-06 for database `wp_hckimg` (157 tables, 1,468 columns). It defines the migration contract; it is not an importer or authorization to mutate either database.

## Primary transcript and ticket entities

| Legacy source table | New target | Required mapping behavior |
|---|---|---|
| `wp_hc_ai_conversations` | `support_conversations` | Set `conversation_type='ai'`. Preserve source conversation ID, title, status, timestamps, message count and committed sequence. Resolve authenticated customer and visitor identities separately; do not treat session hashes as principal IDs. |
| `wp_hc_ai_messages` | `support_messages` | Preserve conversation ID relationship, role, content, sources, creation time, client message ID and `conversation_sequence`. Map role to the target sender enum and preserve sources in structured metadata. Hash message content in parity manifests; never include it in manifests. |
| `wp_hc_ai_escalations` | `support_tickets` | Preserve escalation ID, status, priority, initial concern, customer/guest identity, assignment, accepted/connected/closed timestamps, SLA fields, conversation relationship and committed sequence. |
| `wp_hc_ai_escalation_messages` | `support_messages` | Preserve escalation/ticket relationship, conversation relationship, sender type/user/name, content, client message ID, read timestamps, email delivery state, attachment metadata and `ticket_sequence`. Map `internal_note` to internal visibility; verify every other sender type before mapping. |
| `wp_hck_tickets` | `support_tickets` | Preserve original ticket ID and ticket number, nullable `user_id` separately from non-null `customer_id`, ticket type, `hc_ticket_id`, source, status, priority, assignment, customer snapshots, SLA fields, merge fields and timestamps. Keep HCK-origin tickets distinguishable from HelpCenter escalations. |
| `wp_hck_ticket_messages` | `support_messages` | Preserve ticket ID, user ID, message, nullable admin/internal/system flags, creation time, sender name/type, source message ID, client message ID and edit/delete audit fields. Derive visibility and message kind from the explicit flags; never expose internal or system rows as customer messages. |

## Relationships and supporting records

- `wp_hck_hc_links` is the authoritative cross-link between HelpCenter escalation/ticket IDs, HCK ticket IDs and conversation IDs. Preserve its idempotency key and conversion actor; do not infer links from matching text or timestamps.
- `wp_hck_ticket_attachments` is a separate HCK attachment metadata table linked by ticket and message IDs. The HelpCenter escalation-message table also contains attachment metadata. Reconcile both source shapes into the target attachment model without losing the original source attachment ID or message relationship.
- `wp_hck_ticket_logs` contains ticket audit history and must be mapped to an append-only audit representation if the product requires historical ticket activity.
- `wp_hck_guest_sessions`, `wp_hck_guest_access_tokens` and `wp_hck_guest_claims` contain guest access/session state. Do not migrate raw tokens or session secrets; preserve only a secure, explicitly designed guest identity/claim representation.
- `wp_hck_customer_notes`, `wp_hc_agent_side_conversations`, `wp_hc_agent_side_messages`, `wp_hc_agent_ticket_meta` and `wp_hc_agent_workspace_notes` are separate customer/agent context and must not be silently folded into public transcript messages.
- `wp_hc_realtime_outbox`, `wp_hc_web_push_outbox`, `wp_hc_web_push_presence`, `wp_hc_web_push_subscriptions` and `wp_hc_web_push_ticket_map` are operational delivery state. Rebuild pending work only after event semantics and delivery status are reconciled; never replay delivered notifications blindly.
- WordPress `wp_users` and `wp_usermeta` are identity/role sources. Numeric WordPress IDs are external subjects, not target principal IDs.

## Ordering, visibility and identity invariants

1. Preserve AI message `conversation_sequence` and escalation message `ticket_sequence` exactly when valid. HCK ticket messages do not have the same sequence column; preserve their source IDs and deterministically derive target ordering from verified ticket/message ordering, with conflict checks.
2. Enforce unique source-to-target mappings. The source schema has no declared foreign keys for many custom tables, so explicitly check every message, attachment, escalation, HCK ticket and cross-link relationship for orphans.
3. Keep `wp_hck_tickets.user_id` nullable and `customer_id` non-null as distinct source fields. Do not collapse guest and authenticated-customer identity.
4. HCK message visibility comes from `is_internal` and `is_system`; HelpCenter escalation message semantics come from `sender_type`. Do not assume these flags are interchangeable.
5. Keep AI source transcripts and human support conversations distinct, linked through verified escalation/conversation/ticket relationships.
6. Keep internal notes, handoff summaries, agent workspace notes and system events out of customer-visible history.
7. Preserve original source IDs and timestamps. Use `support_legacy_mappings` for idempotent imports.
8. Keep MySQL authoritative until record counts, semantic transcript hashes, assignment state, unread/read state, attachment byte sizes/checksums and representative workflow parity tests pass.

## Attachment and cutover safety

Copy attachment bytes to private R2 storage first. Verify each object's byte size and SHA-256 by reading it back before setting its target inventory row to `objectVerified: true`. Keep objects private; never expose raw object keys or public URLs. Do not switch attachment references until every required object is verified.

The schema inventory resolves the exact HCK ticket-message and attachment table names, but it does not establish live row semantics, actual source counts, foreign-key integrity, content normalization, attachment byte availability or target-field equivalence. Those remain mandatory data-level reconciliation gates before an importer or migration profile can be approved.
