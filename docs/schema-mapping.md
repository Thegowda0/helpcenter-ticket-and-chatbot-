# Legacy HelpCenter/HCK to support-domain mapping

This is the initial source-to-target mapping contract, based on the stored HelpCenter source files available in the project Library. It is a mapping guide, not an instruction to import or mutate a live database.

| Legacy source | New target | Mapping notes |
|---|---|---|
| `hc_ai_conversations` | `support_conversations` | `conversation_type='ai'`; preserve legacy conversation ID, session/visitor identity mapping and title/status/timestamps. |
| `hc_ai_messages` | `support_messages` | Sender role maps to customer/assistant/system; preserve original message content, sources and created time in metadata; map `conversation_sequence` to committed sequence. |
| `hc_ai_escalations` | `support_tickets` | Preserve ticket status, priority, customer/guest identity, assignment, accepted/connected/closed timestamps, SLA deadlines and source AI conversation. |
| `hc_ai_escalation_messages` | `support_messages` | Preserve `ticket_sequence`, sender identity/name, client message ID, read timestamps and email delivery metadata; internal notes remain internal. |
| HCK `wp_hck_tickets` | `support_tickets` | Preserve HCK ticket number and ID in `legacy_ticket_id` and `support_legacy_mappings`; HCK origin must remain distinguishable from HelpCenter-native tickets. |
| HCK ticket message table | `support_messages` | Preserve sender, timestamps, attachment metadata, internal/public visibility and read state. Exact HCK message table definition must be reconciled from the deployed HCK plugin before writing its importer. |
| HelpCenter private attachment paths / R2 references | `support_attachments` | Copy bytes first, verify SHA-256 and size, then record object key. Never expose raw object keys or public URLs. |
| Realtime and notification outbox rows | `support_outbox` | Rebuild pending delivery work from source only after source outbox state and event semantics are reconciled. Do not replay already-delivered events blindly. |
| Agent presence rows | `support_agent_presence` | Preserve explicit manual availability, last-seen, forced logout and cooldown. Daily availability window is represented separately. |

## Import safety

1. Do not assume WordPress numeric user IDs equal internal principal IDs. Resolve through verified identity mappings.
2. Guest tickets must retain a hashed guest access identity; never import raw session secrets.
3. Preserve original source IDs and timestamps. Use `support_legacy_mappings` for idempotent imports.
4. Keep AI source transcript and human ticket transcript as distinct conversations linked by ticket origin.
5. Preserve internal notes and handoff summaries as internal visibility; do not expose them in customer history.
6. Preserve ticket and conversation sequence values where verified. If sequence data is missing or inconsistent, perform a deterministic backfill while the source is quiesced and verify uniqueness before cutover.
7. Do not switch attachment references until every object has been copied and checksum-verified.
8. Keep MySQL authoritative until record counts, transcript hashes, assignment state, unread/read state, attachments and representative workflow parity tests pass.
