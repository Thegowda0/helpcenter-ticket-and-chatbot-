# Legacy data reconciliation planner

The metadata-only planner in `scripts/legacy-reconciliation.mjs` converts a verified source-row extract into a deterministic import plan. It does not connect to MySQL or D1 and performs no writes. It deliberately excludes message bodies, email addresses, guest tokens, session secrets and attachment paths.

## Input contract

The JSON input must contain these arrays:

- `conversations`: `id`
- `aiMessages`: `id`, `conversation_id`, `conversation_sequence`, `created_at`
- `escalations`: `id`, `conversation_id`, `status`
- `escalationMessages`: `id`, `ticket_id`, `conversation_id`, `ticket_sequence`, `created_at`, `sender_type`
- `hckTickets`: `id`, `hc_ticket_id`, `status`
- `hckMessages`: `id`, `ticket_id`, `created_at`, `sender_type`, `is_admin`, `is_internal`, `is_system`
- `links`: `hc_ticket_id`, `hck_ticket_id`, `conversation_id`

Use string or numeric source IDs. Do not include transcript content or personal information. Export only the listed fields and only after a separately reviewed, SELECT-only extraction.

## Canonical mapping rules

1. Every escalation is one canonical HelpCenter ticket, keyed `ticket:hc:<escalation_id>`.
2. A verified row in `wp_hck_hc_links` attaches its HCK ticket to that same canonical ticket. The HCK row is retained as a second source record, not a second target ticket.
3. An unlinked HCK ticket is a separate canonical ticket, keyed `ticket:hck:<hck_ticket_id>`.
4. Each AI conversation remains a separate `ai` conversation. Each canonical ticket gets one distinct `human` conversation. Original escalation conversation references remain in the plan as origin references and per-message audit fields.
5. AI message sequences are preserved exactly after validation. Human ticket messages from both source message tables are merged by `created_at`, then source type and source ID as deterministic tie-breakers. The planner assigns one-based target conversation and ticket sequences while retaining each original escalation `ticket_sequence` as `legacySequence`.
6. No transcript rows are deduplicated by matching content, timestamp, or sender. Source IDs and source types remain distinct.
7. HCK system messages map to internal system events before other flags are considered. HCK internal notes remain internal. For blank public sender types, `is_admin=1` maps to `agent` and `is_admin=0` maps to `customer`, matching the legacy reply insert path. A blank internal sender without an admin flag remains blocked for review. Escalation internal notes and system events also remain internal.
8. Multiple historical escalations may reference the same AI conversation. Each escalation remains its own canonical ticket; request idempotency, not a unique AI-origin constraint, prevents duplicate creation of the same handoff.
9. Any orphan, duplicate link, invalid parent, invalid timestamp, or invalid AI sequence fails plan generation instead of silently dropping data.

## Findings from the 2026-12-06 read-only source profile

- 47 AI conversations; 482 AI messages.
- 54 escalations; 1,284 escalation messages.
- 29 HCK tickets; 578 HCK ticket messages.
- 20 verified HC/HCK links. All linked rows matched the escalation conversation ID and HCK back-reference.
- Expected canonical ticket count after link consolidation: 54 + 29 - 20 = 63.
- Expected human conversation count: 63; AI conversation count: 47.
- Expected source message total before any later explicitly approved exclusions: 482 + 1,284 + 578 = 2,344.
- An escalation message's `ticket_id` is authoritative for its canonical human ticket. A nonzero per-message `conversation_id` that differs from the parent is never rewritten: the original value and parent value remain in the plan, with a non-blocking reconciliation note distinguishing an existing non-parent conversation from an orphan reference. This preserves the 25 messages on escalation 3 that reference conversation 8 and the four messages on escalation 48 that reference missing conversation 59. A zero/missing conversation reference on a non-system message remains a blocker. A legacy `conversation_id=0` is normalized only for a system event when the parent conversation is known; the raw zero remains in the plan.
- Escalation tickets 20 and 49 have legacy ticket sequences starting at zero. The planner retains each original sequence and assigns deterministic one-based target order by timestamp, source type and source ID. Zero is recorded as a non-blocking resequencing note; missing, non-integer or negative sequences remain blockers.
- 58 HCK messages have blank `sender_type`. Public rows are classified from the verified `is_admin` write semantics; system rows remain internal system events. Blank internal rows without a proven author role remain blocked.
- All 578 HCK messages have timestamps. Duplicate timestamps are resolved deterministically by source ID after source type.
- 20 HCK messages are internal and 43 are system messages. No HCK message was soft-deleted or edited in the profile.
- 22 HCK attachments and 14 escalation-message attachments have complete metadata, but metadata completeness does not prove source file readability or R2 read-back integrity.

## Run

First export the exact metadata-only source snapshot using the existing MySQL connection environment:

```bash
npm run export:migration-plan-input -- --output ./legacy-reconciliation-input.json
```

The exporter uses a consistent, read-only InnoDB snapshot and selects only the fields listed in the input contract. It never selects transcript content, email addresses, guest tokens, attachment paths or file bytes.

Then build the deterministic reconciliation plan:

```bash
npm run plan:migration -- ./legacy-reconciliation-input.json ./legacy-reconciliation-plan.json
```

The output file is created with owner-only permissions. A plan with any `blockingIssues` is not ready for import. This planner is not an importer, does not establish customer/agent principal mappings, does not verify attachment bytes, and does not change source or target state.

## Required next gates

- Review the planner's non-blocking `reconciliationNotes` for preserved non-parent and orphan conversation references; do not rewrite source references during import.
- Review any remaining ambiguous blank internal HCK sender types and confirm sender/visibility semantics.
- Map WordPress customer and agent identities to target principals without treating numeric IDs or guest hashes as principal IDs.
- Reconcile ticket statuses and closed-ticket history with the target message-insert triggers.
- Verify every attachment's bytes and SHA-256; require R2 read-back before target attachment activation.
- Add target-specific invariant queries and compare exact row counts, semantic digests, legacy mappings and workflow state before cutover.
