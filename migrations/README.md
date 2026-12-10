# Database migrations

The repository includes an operator-invoked D1 migration runner at `src/db/migrations.ts` and a checked-in registry at `src/db/registry.ts`.

Registered migrations create:
- **0001**: principals, external identities and role assignments.
- **0002**: WordPress assertion nonce replay protection and support sessions.
- **0003**: core support domain — AI/human conversations, tickets, messages, assignments, participants, read cursors, idempotency keys, transactional outbox, attachments, audit events, legacy mappings and agent presence.
- **0004**: agent presence timezone.
- **0005**: live-chat request queue.
- **0006**: per-agent live-chat declines.
- **0007**: per-recipient realtime outbox delivery ledger.

Migration 0007 is additive. It records delivery state independently for each event/principal pair, so a transient failure for one recipient does not require replaying successful deliveries to other recipients. Delivery remains at-least-once across the narrow failure window where Ably accepts a publish but the Worker cannot persist its acknowledgement; clients deduplicate using the stable event ID.

## Operating constraints

- The runner is not exposed through an HTTP endpoint and is not part of deployment automation.
- Run exactly one migration process per D1 database at a time. This initial runner does not implement a distributed migration lock.
- Migration IDs are ordered and immutable after release.
- Each migration's statements and ledger insert execute in one D1 batch.
- Test every migration against a fresh local D1-compatible database and an upgrade from the immediately previous schema.
- Apply migration 0007 to a staging D1 database before deploying code that expects `support_outbox_deliveries`.
- Keep staging and production databases separate.
- Back up and validate before any production migration.
- Never run destructive schema changes as an automatic deployment side effect.

## Authentication bridge gate

- Configure WP_ASSERTION_HMAC_SECRET as a Worker secret, not a checked-in variable.
- Use the exact same high-entropy key only on the WordPress server; never emit it to browser JavaScript or logs.
- Issuer and audience must be fixed deployment configuration, not client-controlled values.
- The WordPress server must generate a fresh unpredictable nonce for every assertion and use a lifetime no longer than 90 seconds.
- The session repository only issues sessions for an already-linked active principal. Identity provisioning and browser cookie transport are separate steps not yet enabled.

## Source reconciliation gate

The old WordPress/MySQL schema contains runtime-added columns and indexes. Draft SQL must not be promoted until table definitions, indexes, defaults, data types and live row invariants have been reconciled. MySQL remains authoritative until parity, concurrency and load gates pass.


### 0008_staff_invitations

Adds administrator-issued staff invitations with SHA-256 token hashes, 72-hour expiry, single-use acceptance, revocation, and a one-pending-invitation-per-email uniqueness constraint. Acceptance requires a short-lived signed WordPress assertion carrying an explicit `email_verified: true` claim. The activation batch creates the staff principal, external identity, role, nonce consumption, session and audit event atomically. This migration is registered in code and must be applied to a staging D1 database before runtime testing; it has not been applied to production.


### 0014_ticket_retention_hold

Adds nullable retention-hold timestamp, actor, and reason fields to tickets, plus a partial index for held tickets. This is an additive preservation marker; it does not delete or modify messages, attachments, conversations, or audit events. Apply to staging before deploying code that reads these fields. No automated purge is provided.


### 0015_ticket_retention_policy
Adds a singleton retention policy (default 365 days; configurable from 30 to 3650 days) used only for supervisor/admin eligibility previews. The preview excludes tickets with active preservation holds. This migration does not enable deletion or a purge worker.


### 0017_ticket_sla_breaches
Adds a durable, idempotent ledger of first-response and resolution SLA breaches. The scheduled worker records overdue active tickets once per metric; supervisor/admin reporting is read-only. This migration does not modify ticket deadlines or statuses.

The 0018 migration backfills deadline snapshots for existing non-terminal tickets and adds a database trigger that stamps the first public agent reply atomically with message insertion. Policy changes never recalculate existing ticket deadlines.


### 0019_ticket_sla_pause
Adds pause timestamp and cumulative paused seconds to support tickets. A ticket can enter `waiting_customer` only after its first public agent response; resuming shifts the resolution deadline by the exact paused duration. Pause and resume actions are audited. The breach scanner ignores currently paused tickets. Customer replies automatically resume a paused ticket. First-response deadlines are never paused or rewritten.


### 0021_ticket_sla_escalations
Adds configurable warning/breach escalation policy and a durable escalation ledger with unique ticket/metric/stage protection. Scheduled processing creates supervisor/admin notification outbox events; it does not change ticket status or assignment.

### 0022_ticket_sla_escalation_levels
Adds up to five delayed follow-up levels with role-based recipients (agent, supervisor, admin), plus an idempotent delivery ledger and due-time index. Follow-ups are measured from each initial escalation record and delivered through the existing outbox. No ticket reassignment or status changes are performed.


## 0023_customer_notification_reads
Adds per-customer read state for notification items derived from delivered support outbox events. The event/outbox remains the source of truth; this migration stores only read timestamps and does not duplicate message content.


### 0024_web_push_subscriptions
Adds per-principal browser push subscriptions and a durable per-event/per-device Web Push delivery ledger. Subscription endpoints and encryption keys are private data. VAPID keys are Worker secrets/configuration; no public endpoint or client-supplied principal association is trusted.


### 0025_web_push_delivery_leases
Adds expiring worker leases to the Web Push delivery ledger. Concurrent request-triggered and scheduled dispatchers claim separate deliveries atomically; expired leases can be retried after a worker interruption.


### 0026_notification_inbox_indexes
Adds principal/event lookup and event-type/time feed indexes for notification inbox reads. Customer and staff unread totals count distinct outbox events, and customer ticket resolution uses a deterministic single-ticket match when a conversation-level event has multiple ticket associations.


### 0027_attachment_scan_leases

Adds a unique, expiring D1 lease for each attachment scan. A Worker isolate must atomically claim the attachment before reading R2 or calling the scanner, and only the holder of the current unexpired token may persist a verdict. Failed attempts release their own lease; crashed attempts become claimable after the two-minute lease expires. This migration does not change attachment content, scan verdicts, or download permissions. Apply it to staging before deploying the lease-aware scanner Worker code.


## Read-only source parity preflight

Before any cutover rehearsal, generate consistent source/target manifests and run `node scripts/migration-parity.mjs source-manifest.json target-manifest.json`. The checker compares stable legacy source IDs, canonical semantic hashes, attachment byte sizes and checksums, R2 read-back verification, integrity counters, snapshot windows, and the exact D1 migration ledger. It is a read-only gate only; it is not an importer and does not authorize production migration or traffic cutover. See `docs/migration-parity.md` for the manifest contract and remaining HCK source-schema prerequisite.


### 0030_allow_multiple_historical_handoffs

Drops the early unique index that allowed only one ticket per AI conversation. Historical data shows that one AI conversation can legitimately produce multiple separate escalations over time. Each escalation remains a distinct ticket; request-scoped idempotency keys continue to prevent duplicate creation of the same handoff. This is additive to ticket history and does not delete or rewrite tickets or messages. Apply to staging before deploying code that expects multiple historical tickets to share an AI origin.


### 0031_ai_knowledge_base

Adds an administrator-managed support knowledge base with draft, published and archived article states. Only published articles are returned by customer/staff search and AI retrieval. Article content is retained when archived. The migration is additive and does not modify existing tickets, conversations, messages, attachments or notification records. Apply migration `0031_ai_knowledge_base` to staging and verify article CRUD/search before applying it to production; deployment automation never runs D1 migrations.

### 0032_knowledge_article_editor

Extends the support knowledge base with editable slugs, SEO title/description/keywords, structured-data schema selection, robots directives, manual sort order and an optimistic version number. Adds an immutable revision ledger containing the complete article snapshot after creation, each meaningful update, and archiving. Existing articles are backfilled as version 1 revisions. This migration is additive; it preserves every existing article and does not alter tickets, conversations, messages or attachments.

Only administrators may read article revision history or change article content. Updates use a version check so a stale editor cannot silently overwrite a more recent save. Draft and archived articles remain excluded from customer/AI search.


### 0033_knowledge_categories

Adds a hierarchical knowledge taxonomy and a many-to-many article/category relation. Existing article category text is backfilled into published top-level categories and linked to each source article; the legacy text column remains unchanged for compatibility. Categories support draft, published and archived states, parent assignment, ordering and descriptions. Article/category links are retained when a category is archived; new assignments cannot target archived categories. No article, ticket, conversation, message or attachment content is deleted or rewritten. Apply to staging first, verify the category backfill and article filters, then apply to production. D1 migrations remain operator-controlled and are not run by deployment automation.

### 0034_knowledge_article_tags

Adds normalized article tags and a many-to-many article/tag relation. Tags are created and reused automatically when an administrator saves an article; public listings and AI retrieval can filter by published article tags. Existing articles and category assignments are untouched. Tag links are preserved when articles are archived. Apply to staging first and verify tag assignment, filtering and public visibility before production. D1 migrations remain operator-controlled.


### 0035_knowledge_faqs

Adds a standalone administrator-managed FAQ collection linked optionally to the existing Knowledge Base categories. FAQs support draft, published and archived states, manual ordering, bounded question/answer content, optimistic version checks and immutable revision snapshots. Public listing returns only published FAQs and suppresses FAQs assigned to draft or archived categories. Archiving retains FAQ content and revision history. Apply to staging first and verify administration, public category/search filtering and archival behavior before production. D1 migrations remain operator-controlled and are not run by deployment automation.


### 0036_knowledge_article_feedback

Adds anonymous customer helpfulness feedback for published Knowledge Base articles. Each browser stores a random feedback key; the API stores only its SHA-256 hash and permits one updatable response per article/key. Responses contain a helpful/not-helpful vote and an optional comment (maximum 1,000 characters). Public readers receive aggregate totals only. The administrator-only report exposes response comments and aggregate helpfulness counts; it does not expose visitor keys, IP addresses, or customer identity.

The migration is additive and preserves article content. Apply to staging first, deploy and verify public voting plus the admin report, then apply to production and deploy. D1 migrations remain operator-applied and are not run by CI or deployment workflows.


### 0037_knowledge_usage_analytics

Adds anonymous Knowledge Base usage analytics. Article views are counted once per article, per browser-day; search activity is deduplicated per browser in 15-minute windows. Browser identifiers are day-scoped on the client and stored only as SHA-256 hashes. Search terms, IP addresses and customer identities are not stored. The administrator report provides period totals, daily trends and the most-viewed published-article records. The migration is additive and does not change existing article, feedback, ticket or conversation records. Apply to staging first, verify article view/search event collection and admin reporting, then apply to production. D1 migrations remain operator-applied and are not run by CI or deployment workflows.


### 0038_knowledge_search_synonyms

Creates the administrator-managed Knowledge Base search synonym dictionary. Apply to staging first, verify the migration ledger and table/index, then apply to production before deploying the feature. No existing article content is changed.


### 0040_ticket_satisfaction

Adds one customer satisfaction response per ticket, with a 1–5 score and optional bounded comment. Customers can submit feedback only for their own closed or archived tickets; supervisors and administrators receive aggregate and searchable reporting. The migration is additive and does not change ticket lifecycle or existing customer data. Apply to staging before deploying the API.


### 0041_canned_responses

Adds administrator-managed reusable agent replies with title, category, plain-text body, active/archived lifecycle, optimistic version checks and audit events. Agents can read active responses and insert the text into the composer; insertion never sends a message automatically. Archiving preserves the saved response record and history. The migration is additive and does not alter existing tickets or conversations.


### 0042_ticket_tags

Adds administrator-managed ticket tags and ticket/tag associations. Tag archival preserves existing ticket labels and historical associations. Active tickets can have up to ten active tags. Changes are recorded in the audit log and transactional outbox. The migration is additive and does not rewrite existing tickets.


## Staff password authentication (`0047_staff_password_auth`)

Adds separate staff credential and login-throttle tables. Password hashes are salted PBKDF2-HMAC-SHA-256 values; the migration does not populate passwords or alter existing WordPress identities. Existing SSO sessions remain valid. The migration is additive and must be applied through the normal migration runner before enabling password login.

### 0050_knowledge_faq_article_context

Adds a nullable article association to administrator-managed Knowledge Base FAQs. An FAQ is scoped to exactly one display context: Help Center home (no category or article reference), a category, or an article. Public endpoints only return published FAQs belonging to the requested context and hide FAQs assigned to draft or archived content. Existing home and category FAQ records are preserved. The migration is additive and does not alter article, ticket, conversation, or customer data.

### 0051_knowledge_category_icons

Adds a non-empty Font Awesome class string to Knowledge Base categories, defaulting existing and new records to `fa-folder`. Category create/update validates the class string; public category reads expose it so the customer Knowledge Base can reproduce category and subcategory iconography. The migration is additive and does not alter category hierarchy, article assignments, ticket or conversation records.


### 0052_contact_inquiries

Adds the public Contact Support inquiry ledger. Submissions use a unique idempotency key, a request hash, a generated reference code, bounded fields, and per-email hourly rate limiting. Administrators can search inquiries and move them through new, in-progress, resolved, and spam states using optimistic version checks. No email is sent by this migration; outbound email requires a separately configured provider. The migration is additive and does not modify ticket or conversation history.

### 0053_knowledge_faq_page_placement

Adds an explicit Help Center home or Contact page placement to standalone FAQs. Existing FAQs default to Help Center home. Contact page FAQs cannot also be assigned to a category or article. Public reads return only published FAQs from the selected page placement. The migration is additive and preserves existing FAQ content and revision history.


### 0054_contact_channel_settings

Adds the workspace profile controls used by the reference Contact page: optional support phone, configurable Live Chat URL, ticket-card visibility and Contact FAQ visibility. Existing workspaces default to ticket and Live Chat cards hidden until configured, Contact FAQs enabled, and the phone field empty. The migration is additive and does not alter ticket, conversation or inquiry records.


### 0060_contact_form_attachments

Adds short-lived, hashed guest upload sessions and a separate Contact attachment ledger. One optional JPG/JPEG, PNG or PDF file up to 5 MB is permitted per inquiry. The API checks file signatures and requires an explicit scanner verdict bound to the uploaded SHA-256 before storing the object in private R2. Only clean files can be linked to an inquiry; administrator downloads are served through an authenticated Worker route. Unsubmitted staged uploads expire after one hour and are removed by the scheduled cleanup. The migration does not reuse or alter authenticated chat attachment rows.


### 0061_curated_knowledge_popular_articles

Creates an explicit ordered selection of published Knowledge Base articles for the homepage Popular section. The public Popular feed returns curated entries first in administrator-selected order and fills remaining positions with published articles ranked by deduplicated views. Removing a curated entry does not change article publication status or exclude that article from automatic ranking. The Knowledge Base admin workspace provides published-article search, add/remove, drag ordering and save controls.


### 0062_knowledge_display_settings

Adds a singleton Knowledge Base presentation policy for article breadcrumbs, FAQs, related articles, table of contents, helpfulness feedback, reading time, view count, sharing and print controls. Category FAQ placement is configurable above or below the category article list; article FAQ visibility retains the source template's bottom-only display behavior when the position is bottom. Search result page size is configurable from 5 to 1,000 (default 12), with an effective public limit of 100. Category pages remain fixed at 10 articles per page. The migration is additive and stores no article content. Administrators update the policy with optimistic version checks; public readers receive only the display settings needed to render the published Knowledge Base. Apply this migration before deploying the matching Worker and admin UI; migrations remain operator-controlled and are not applied by deployment automation.

### 0063_public_knowledge_ai_assistant

Adds the anonymous visitor conversation path for the public Knowledge Base assistant. A unique filtered index allows at most one active AI conversation per hashed visitor key. The AI response-job enqueue trigger is extended to include public visitor messages, and the existing AI worker uses those messages as user context with published Knowledge Base retrieval. The raw browser visitor key is not stored in D1. This migration does not create customer principals, tickets or live-chat requests. Apply it before deploying the public assistant Worker and frontend.
