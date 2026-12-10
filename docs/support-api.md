# Support API

All support endpoints require an opaque support session in the Authorization header:

`Authorization: Bearer <session-token>`

## WordPress session exchange

`POST /v1/session/exchange` is the public server-to-server identity exchange used by the WordPress bridge. It accepts only a short-lived HMAC-signed assertion; browser-supplied user IDs, roles, email verification flags and principal IDs are never trusted. A verified first-time WordPress customer is provisioned as an active customer principal and receives a one-hour opaque support session in the same D1 batch as identity linking and nonce consumption. Returning users receive a new session for their existing linked principal. Existing staff identities retain their server-assigned roles; new staff accounts must use the administrator invitation workflow and are never auto-provisioned as customers. The response is `Cache-Control: no-store`. The WordPress bridge itself and browser bootstrap/cookie transport are still separate implementation steps; this endpoint is not yet connected to the live site.

## Ticket list

`GET /v1/tickets?limit=25&status=active&q=delivery`

Customers receive only their own tickets. Support staff can view ticket history; ordinary agents may inspect public history but may only reply to tickets assigned to them. Supervisors/admins have elevated read access. The page size is 1–50. Search matches ticket number and subject. Status is an optional exact filter.

Pagination uses the pair `before` (last activity timestamp) and `beforeId` (ticket ID), ordered by last activity descending and ticket ID descending. The response includes `nextCursor` only when more rows exist. Do not use an auto-increment ID as a cursor.

## Ticket detail

`GET /v1/tickets/{ticketId}`

Returns the ticket number, subject, initial concern, status, priority, assigned-agent display snapshot, conversation references, SLA timestamps, activity timestamps and unread counters. Customers are scoped to their own ticket; staff access is role-gated. The customer's internal principal ID is never returned.

## Conversation history

`GET /v1/conversations/{conversationId}/messages?after=0&limit=50`

Returns messages in ascending committed sequence order. The `after` cursor is an integer sequence, not a message row ID or timestamp. Page size is capped at 100. Customers and ordinary participants receive public messages only. Assigned agents may read internal messages for their assigned ticket; supervisors and admins may read internal messages across conversations. Agents may inspect public history for prior human tickets.

## Send a message

`POST /v1/conversations/{conversationId}/messages`

JSON body:

```json
{
  "content": "The order has not arrived.",
  "clientMessageId": "client-generated-unique-id"
}
```

The `Idempotency-Key` header may be used instead of `clientMessageId`. The server derives sender identity from the authenticated session and derives the ticket relationship from D1; clients cannot select a sender, ticket, or visibility. Customer messages are public and restricted to the customer's own conversation. Agents may reply only to human tickets they are assigned to, unless they have supervisor/admin privileges. Staff may create an internal note by setting `messageKind` to `internal_note`; customers cannot. Message rows and their outbox events are committed atomically, and retries with the same client message ID return the original message.

## Read receipts

`POST /v1/conversations/{conversationId}/read`

JSON body: `{"throughSequence": 42}`

The caller must be an active conversation participant. The stored cursor is monotonic and cannot exceed the committed conversation sequence. Elevated supervisors/admins can inspect conversations but cannot advance a read cursor unless they are participants.

## Assignment and ticket transfer

`POST /v1/tickets/{ticketId}/assignment`

Supervisor/admin only. JSON body: `{"agentPrincipalId":"...","assignmentType":"manual"}`

Manual assignment validates that the target is an active support agent. Assignment history, conversation participation, audit and outbox event are written in the same D1 batch. Each agent has an administrator-configured maximum active-ticket capacity from 1 to 100; agents without a saved setting default to 1. Capacity counts tickets assigned to the agent whose status is not `closed`, `archived` or `converted`. Live chats use a separate concurrency limit and are not counted as tickets. Capacity is checked during manual assignment and again in the atomic ownership update.

`POST /v1/tickets/{ticketId}/claim`

An agent, supervisor or administrator may claim an unassigned ticket for themselves. The caller must be effectively available, the ticket must still be unassigned, and the caller must have remaining ticket capacity. The ownership update is conditional, so concurrent claims cannot both succeed.

`PUT /v1/admin/agents/{principalId}`

Administrator only. The existing `role` and `status` fields remain required; `maxActiveTickets` is an optional integer from 1 to 100. Saving an agent access or capacity change also attempts to dispatch eligible queued tickets in priority/creation order. When an agent turns availability on, the same queue dispatcher runs.

`GET /v1/agent/ticket-transfer-targets`

Available to agents, supervisors and administrators. Returns only other effectively available active support agents who have at least one ticket-capacity slot remaining, with open-ticket count, configured ticket limit, remaining ticket slots and live-chat workload. It does not expose customer details.

`POST /v1/tickets/{ticketId}/transfer`

The currently assigned agent, supervisor or administrator may transfer an active ticket. JSON body: `{"agentPrincipalId":"..."}`. The target must be an active support agent whose server-calculated availability is currently effective. A supervisor/administrator may send `{"agentPrincipalId":null}` to return the ticket to the unassigned queue; ordinary agents cannot unassign tickets. Closed, archived and converted tickets cannot be transferred.

The ticket row is the conditional concurrency gate. The previous assignment is ended, the new assignment and conversation membership are recorded, and the audit/outbox event is committed atomically. The target agent must have remaining configured ticket capacity; this is rechecked in the same conditional D1 update to prevent concurrent transfers from exceeding the limit. The old assigned agent loses active conversation membership; independently joined supervisors retain theirs. A ticket returned to the queue retains its original conversation and history.

## Customer HelpCenter frontend

The static customer portal is served from `public/` through the Workers Static Assets binding. It provides the responsive request list, ticket detail, chronological conversation and customer reply composer. The browser keeps the bearer token in memory only and never writes it to localStorage, sessionStorage, cookies readable by JavaScript, or URL parameters.

The frontend expects a server-rendered bootstrap object named `window.__HC_BOOTSTRAP__` containing `sessionToken` and `principalId`. This object is intentionally not fabricated by the static page. Until the signed WordPress identity exchange and secure session bootstrap are implemented, unauthenticated visitors see a clear sign-in integration notice rather than demo data. The UI consumes the authenticated ticket and message APIs; it does not bypass API authorization.

Static asset paths are `/`, `/assets/app.css`, and `/assets/app.js`. API routes under `/v1/*` are routed to the Worker before the static asset handler.


## Agent ticket queues

`GET /v1/tickets?queue=assigned|unassigned|closed_by_me&limit=50&q=refund`

Staff sessions may filter ticket lists by queue. `assigned` returns active tickets assigned to the authenticated principal; `unassigned` returns active tickets without an assignee; `closed_by_me` returns tickets whose `closed_by_principal_id` is the authenticated principal and whose status is closed or archived. `all` (the default) preserves the general staff history view. Customer sessions may only use the default queue. Queue filtering is performed in D1 before pagination, not in the browser. Staff may also add `tag=<slug>` to filter the queue by an active ticket tag. Ticket list items include a `tags` array.


## Agent workspace

The static agent ticket workspace is available at `/agent.html`. It consumes the same opaque staff support session and provides server-filtered Assigned to me, Unassigned and Closed by me queues, search, ticket detail, public replies and internal notes. It intentionally does not simulate agent presence, claim tickets, change status, or show live chats; those require separately audited APIs and live-chat routing. The page reads `window.__HC_AGENT_BOOTSTRAP__` or the shared `window.__HC_BOOTSTRAP__` for the session token.


## Agent availability

`GET /v1/agent/presence` returns the authenticated staff member's manual availability and daily schedule. `PUT /v1/agent/presence` accepts `{ isAvailable, dailyAvailableFrom?, dailyAvailableUntil?, timezone? }`. Schedule boundaries must be supplied together in 24-hour `HH:MM` format; timezone must be a valid IANA timezone. Overnight schedules are supported. Effective availability combines the manual toggle, daily schedule, cooldown and forced-logout state. Only the authenticated active staff member can update their own presence. Login/logout does not automatically toggle availability. Live-chat routing, supervisor presence overview and realtime notification delivery are implemented; browser push still requires permission and configured VAPID keys.


## Live-chat queue

- An authenticated customer creates a live chat using `POST /v1/live-chats` with optional `{ subject }`. This creates a human conversation and a waiting request, not a ticket and not an AI conversation.
- Staff read waiting requests through `GET /v1/agent/live-chats?queue=waiting`; accepted chats assigned to the current agent are available through `queue=active`. Supervisors/admins can inspect all active chats.
- An available agent accepts with `POST /v1/live-chats/{liveChatId}/accept`. D1 conditional update ensures only one agent can accept a waiting request. The accepted agent becomes a conversation participant and audit/outbox records are written.
- The assigned agent or supervisor/admin can end a chat with `POST /v1/live-chats/{liveChatId}/end`.
- Messages use the shared conversation message API. A live chat is not a ticket; conversion to a ticket must be explicit.
- New requests are automatically offered to an effectively available agent, preferring the lowest active-chat workload and then the longest time since their previous assignment. The initial concurrency cap is three active chats per agent; if no eligible agent is available or all are at capacity, the request remains waiting for manual acceptance. The assignment is conditional and writes the participant, audit event and outbox notification in the same D1 batch. Per-agent decline is supported. The customer portal provides a separate live-chat panel with waiting/connected/ended states, message history and replies, customer-side cancellation, and restoration after refresh. It polls for updates every four seconds while the page is visible and fetches messages incrementally by committed conversation sequence. Ably and Web Push delivery are implemented; queue timeouts and browser-level end-to-end verification remain subject to staging configuration and testing.


## Waiting live-chat queue recovery

- Waiting live chats are dispatched in request order when an agent becomes effectively available again, including after an expired presence lease is renewed.
- The dispatcher also runs after a live chat ends, is declined, is transferred, or is handed off, because those operations can release an agent's concurrent-chat capacity.
- A scheduled recovery sweep expires overdue waiting requests first, then retries dispatch for the remaining waiting queue. Each individual assignment still uses the conditional D1 assignment transaction and the existing three-active-chat limit.
- Dispatch batches are bounded; unassigned requests remain waiting when no eligible agent has capacity and are reconsidered by a later trigger or scheduled sweep.

## Live-chat lifecycle

POST /v1/live-chats/{liveChatId}/end ends an accepted chat for its assigned agent, or for a supervisor/admin. The operation atomically marks the live-chat request as ended, closes the human conversation (preventing further messages), marks the assigned agent's participant record as left, and records both an audit event and a live_chat.ended outbox event. Repeated end attempts are rejected with 409 live_chat_not_endable; they do not create duplicate lifecycle events.


## Declining and reassigning live chats

The assigned agent can decline an accepted live chat; supervisors/admins can release it as well. The platform records the declining agent against that specific chat, releases the assignment, removes the agent as an active participant, and writes audit/outbox events in one D1 batch. Automatic routing then selects another effectively available agent while excluding every agent who has already declined that chat. Declining does not change global availability. If no other eligible agent exists, the request returns to the waiting queue.


## Customer live-chat restoration

`GET /v1/live-chats/current` returns the authenticated customer's most recent waiting, accepted, or ended live chat, including its conversation ID and assignment metadata. It returns `data: null` when no live chat exists. The endpoint is customer-scoped by the authenticated principal; clients cannot request another customer's chat. Customers use the shared conversation message endpoints for history and replies. A waiting chat is restored as a queue state, an accepted chat as a connected conversation, and an ended chat as read-only history.


## Customer live-chat frontend behavior

The HelpCenter customer page keeps live chat separate from ticket creation and ticket replies. It restores the customer's current chat from `GET /v1/live-chats/current`, then reads public messages from the shared conversation endpoint using the last committed `conversationSequence` as the `after` cursor. The browser deduplicates by stable `messageId`, serializes refreshes to prevent overlapping polls, and polls every four seconds only while the document is visible; returning to a visible tab triggers an immediate refresh. New messages auto-scroll only when the customer was already near the bottom. Otherwise, the current reading position is preserved. This is polling-based delivery, not instant Ably delivery.


## Realtime token

`POST /v1/realtime/token` requires an authenticated support session and an active customer/agent/supervisor/admin role. The Worker requests a short-lived Ably token with the authenticated principal ID as `clientId`, ten-minute TTL, and subscribe-only capability for `support:principal:{principalId}`. The Ably API key (`name:secret`) must be configured as the Worker secret `ABLY_API_KEY`. The endpoint returns `Cache-Control: no-store`. It does not grant publish capability or access to another principal channel. Server-side outbox publishing and browser subscription/reconnect integration are separate follow-up work; this endpoint alone does not enable live delivery.


## Server-side outbox publishing

The Worker scheduled handler drains due support_outbox events and publishes opaque event envelopes to active participant channels through the server-only Ably API key. Message bodies are not included. The dispatcher reads persisted visibility and excludes customer principals for internal messages. Delivery is acknowledged only after all resolved recipients accept the event; failures are retried with bounded exponential backoff and eventually marked dead after twelve attempts. A scheduled sweep currently runs once per minute. Browser subscription, reconnect handling and immediate post-commit dispatch remain separate implementation work.


## Admin outbox operations

`GET /v1/admin/outbox` is restricted to supervisors and administrators. It returns aggregate outbox event and recipient-delivery counts, the oldest pending event timestamp, and up to 50 recent dead-letter events. Its `webPush` section reports pending/delivered/dead deliveries, active leases versus ready deliveries, total attempts, oldest pending push delivery, and active, revoked and expired subscriptions, plus subscriptions with repeated failures. It never returns message bodies, push endpoints, encryption keys or recipient secrets.

`POST /v1/admin/web-push-deliveries/{eventId}/{subscriptionId}/retry` is restricted to supervisors and administrators. It requeues one dead delivery only when its subscription remains active and has not expired. Revoked or expired subscriptions cannot be retried; the user must register that device again. The retry and its audit event are committed atomically.

`POST /v1/admin/outbox/{eventId}/replay` is restricted to supervisors and administrators. It only requeues an event currently in the dead state. Dead recipient rows are reset to pending while already-delivered recipient rows remain delivered, so replay does not intentionally resend successful recipients. The operation writes an audit event identifying the actor and event. Delivery remains at-least-once if a provider accepts a publish but the Worker fails before acknowledgement.


## Agent presence heartbeat lease

- Authenticated staff renew their presence with `POST /v1/agent/presence`; the request has an empty JSON body and does not change the manual availability toggle, schedule, cooldown or forced-logout state.
- The agent workspace sends a heartbeat immediately, every 30 seconds, and when the tab becomes visible or focused.
- The server considers an agent effectively available only when the manual toggle is on, the schedule permits work, no cooldown or forced logout applies, and `last_seen_at` is no older than 120 seconds.
- If the browser closes, loses connectivity or stops renewing the lease, the agent automatically becomes ineligible for new routing after the lease expires. Existing ticket/chat assignments are not automatically removed.
- A recovered browser renews its lease again; the scheduled ticket queue dispatcher can then allocate waiting tickets within the agent's configured capacity.
- Heartbeats are authenticated server-side and are scoped to the current staff principal. They cannot enable availability or override administrator restrictions.

## Supervisor agent presence

`GET /v1/admin/agents/presence` is restricted to supervisors and administrators. It returns up to 200 active staff principals with current manual/effective availability, configured daily schedule and timezone, last presence update, active live-chat count and open-ticket count. The response excludes email addresses and customer data. Effective availability is calculated using the server clock, schedule, cooldown and forced-logout state; this endpoint is read-only.


## Agent account administration

`GET /v1/admin/agents` and `PUT /v1/admin/agents/{principalId}` are administrator-only. Updates set one support staff role (agent, supervisor or admin) and account status (active or suspended), write an audit event and revoke existing sessions when suspending. The last active administrator and the current administrator's own account are protected from suspension. These endpoints manage already-provisioned staff identities; invitation/provisioning is a separate workflow.

## Staff invitations

- `GET /v1/admin/invitations` lists invitation metadata for administrators.
- `POST /v1/admin/invitations` accepts `email`, `displayName`, and `role` (`agent`, `supervisor`, or `admin`). The response includes a one-time raw token in an activation path; only its SHA-256 hash is stored.
- `DELETE /v1/admin/invitations/{invitationId}` revokes an unused invitation.
- Invitations expire after 72 hours. Acceptance is `POST /v1/invitations/accept` with `token` and a short-lived signed WordPress assertion. The assertion email must match the invited email. Acceptance creates the principal, verified WordPress identity, role, audit event, assertion nonce record, and first support session in one D1 batch.
- Email delivery is not configured. Administrators must share the activation link securely. The activation endpoint depends on the existing WordPress assertion bridge; no WordPress plugin or live-site integration is installed by this repository workflow.


## Browser realtime delivery

Both customer and agent portals load the shared Ably browser client and request a short-lived subscribe-only token from `POST /v1/realtime/token`. Each client subscribes only to its authenticated `support:principal:{principalId}` channel. Ably event envelopes are wake-up signals containing identifiers and sequence metadata, not message bodies. The browser then reads authoritative state through the authenticated conversation, ticket, notification, or live-chat APIs.

The browser client deduplicates event IDs, reconnects through the Ably SDK, and triggers reconciliation when the connection returns. Customer and agent pages also reconcile when a hidden tab becomes visible; agent workspace reconciliation refreshes the active queue, selected transcript, and selected ticket state. Polling remains a recovery path if Ably is unavailable. Customer live-chat state currently retains its four-second visible-page polling fallback, while the agent workspace performs a 15-second visible-page reconciliation.

Notification sound, in-page alerts and desktop push are separate from transcript delivery. Realtime events are deduplicated across open tabs; the service worker displays background push and routes notification clicks back to the customer portal or agent workspace. Push payloads use generic message text rather than transcript excerpts; message content is fetched only through the authenticated API. Browser audio requires a user gesture. Web Push requires notification permission, a registered service worker, and the `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY` and `WEB_PUSH_SUBJECT` environment settings. Subscription endpoints are restricted to recognized browser push providers (Google FCM, Mozilla, Microsoft WNS and Apple Push).

## Browser sessions and portal bootstrap

Browser sessions are issued as a host-only `__Host-hc_session` cookie with `Secure`, `HttpOnly`, `SameSite=Lax`, and `Path=/`. The opaque token is not returned in JSON or exposed to portal JavaScript. Browser API requests use same-origin credentials; non-browser clients may continue to use bearer tokens.

- `POST /v1/session/exchange` is for customer sign-in and first-time customer provisioning after a verified email assertion.
- `POST /v1/session/staff-exchange` is for an already-linked active staff identity. It never provisions a new account or grants staff roles.
- `GET /v1/session` returns only the authenticated principal ID, principal type and assigned roles for portal bootstrap.
- `POST /v1/session/logout` revokes the current session and clears the cookie.
- `POST /v1/invitations/accept` accepts a one-time invitation and sets the staff session cookie.

A pending staff invitation blocks customer auto-provisioning for the same email address. New staff must activate their invitation before using the staff portal.


## Public Knowledge Base search

- `GET /v1/public/knowledge/articles?q=<query>` returns published articles ranked by title, summary, tags, categories, metadata and body relevance. Title and summary matches rank above body-only matches.
- Search normalizes accents, supports short support terms such as `OTP`, removes common question stop words, and tolerates common one-character and adjacent-letter typing errors.
- When a likely correction is identified, the response includes an optional `data.suggestedQuery` string. The public Knowledge Base offers it as a corrected search link; the original query remains unchanged.
- Category and tag filters continue to constrain search results. Draft and archived articles are excluded from both results and suggestion vocabulary.
- The search service is also used for AI knowledge retrieval, so the same relevance ranking applies to article selection for AI responses.


## Public Knowledge Base categories and article pages

- `GET /v1/public/knowledge/categories` returns the published category hierarchy, icon class, description, published article count, parent reference and depth. Category icons are Font Awesome class strings. A single bare class such as `fa-folder` is normalized to the solid icon style in the browser.
- `GET /v1/public/knowledge/categories/:categorySlug/articles?page=<page>` returns ten published articles for the requested published category, ordered by `updated_at DESC, created_at DESC`. The response includes `items`, `total`, `page`, `perPage` and `totalPages`; each item carries its deduplicated article-view count and estimated reading time.
- Category pages show the parent breadcrumb, category icon/description, published subcategories, paginated article rows, category FAQs and the contact-support call to action.
- Administrators can choose one of the quick Font Awesome icons or enter a custom class string. The API rejects class values containing characters outside letters, numbers, underscores, hyphens and whitespace. Existing categories default to `fa-folder`.

## Public Knowledge Base FAQs

- `GET /v1/public/knowledge/faqs` returns published FAQs assigned to the Help Center home page (no category or article association).
- `GET /v1/public/knowledge/faqs?category=<category-slug>` returns published FAQs assigned to that published category.
- `GET /v1/public/knowledge/faqs?article=<article-slug>` returns published FAQs assigned to that published article.
- A single FAQ belongs to one display context only: home, category, or article. Supplying both `category` and `article` is rejected.
- FAQ answers use Markdown and are rendered as article-safe formatted content. Draft and archived FAQs are never returned publicly. A FAQ assigned to a draft or archived article is not exposed.
- Administrators choose the display context when creating or editing an FAQ. Revision snapshots preserve the selected article association.
- Migration `0050_knowledge_faq_article_context` adds the nullable article reference and index; existing FAQs remain in their existing homepage/category context.

## Administrator-managed Knowledge Base search synonyms

- `GET /v1/admin/knowledge/search-synonyms` lists canonical search terms and their alternatives.
- `POST /v1/admin/knowledge/search-synonyms` creates a rule with `canonicalTerm`, up to 10 `synonyms`, and optional `status` (`active` or `inactive`).
- `PUT /v1/admin/knowledge/search-synonyms/:synonymId` updates a rule; `DELETE` removes it.
- All routes require the administrator role. Canonical terms are unique after Unicode normalization; duplicate alternatives are collapsed.
- Active rules expand a public search phrase into its configured canonical/alternative terms for Knowledge Base and AI article retrieval. Inactive rules remain visible in administration but do not affect search.
- The dictionary stores only administrator-entered terminology, never visitor queries or search histories.


## Public HelpCenter AI assistant

The public Knowledge Base can open an anonymous AI conversation without creating a customer account, live chat or ticket.

- POST /v1/public/ai-conversations/current accepts a JSON body with visitorKey and creates or restores the visitor's single active AI conversation.
- POST /v1/public/ai-conversations/{conversationId}/messages accepts visitorKey, content and clientMessageId. The client message ID is required for safe retries.
- GET /v1/public/ai-conversations/{conversationId}/messages?visitorKey=...&after=0&limit=50 reads the public transcript. The visitor key must match the conversation owner.
- The browser generates a high-entropy visitor key and retains it locally. Only its SHA-256 digest is persisted in D1; the raw key is not stored as a database value. A different key cannot read the transcript.
- Visitor messages use the existing transactional message sequence and outbox. Migration 0063_public_knowledge_ai_assistant adds the one-active-conversation-per-visitor constraint and includes visitor messages in the existing AI response-job trigger.
- The existing AI worker includes visitor messages in its context and retrieves only published Knowledge Base content. Realtime wake-up is provided by the support queue; the public widget polls the authorized transcript as a recovery path.
- Human support remains a separate Contact Support workflow. The public AI assistant does not automatically create a ticket or live-chat request.

## Customer ticket satisfaction (CSAT)

- A customer may submit or update one satisfaction response for a ticket they own after the ticket reaches `closed` or `archived`.
- `POST /v1/tickets/{ticketId}/satisfaction` accepts `{ "rating": 1..5, "comment": "optional feedback" }`. The authenticated customer identity is taken from the session; browser-supplied customer IDs are ignored.
- The response is unique per ticket, so retries and edits update the same response rather than inflating survey totals. Ratings are integers from 1 (very dissatisfied) to 5 (very satisfied); comments are limited to 2,000 characters.
- `GET /v1/admin/ticket-satisfaction?rating=all&search=&limit=100` is restricted to supervisors and administrators. It returns aggregate response count and average rating, a five-point distribution, and a bounded list of ticket-linked feedback. Customer identity and comments are never included in public ticket APIs.
- Migration `0040_ticket_satisfaction` is additive. It does not alter ticket status, assignment, messages, attachments, or retention records. Apply it to staging before deploying the API.


## Ticket priority changes

`PUT /v1/tickets/{ticketId}/priority` accepts `{ "priority": "low|normal|high|urgent" }`. The assigned agent may update their own active ticket; supervisors and administrators may update any active ticket. Customers cannot change priority, and closed, archived or converted tickets are immutable. The operation conditionally updates the ticket, writes an audit event and emits a `ticket.priority_changed` outbox event in one D1 batch. Existing SLA deadline snapshots are intentionally not recalculated when priority changes; priority changes affect queue ordering and reporting but do not silently rewrite a ticket's promised deadlines.


## Agent canned responses

- Agents, supervisors and administrators can read active saved replies from `GET /v1/agent/canned-responses`.
- Administrators manage the library through `GET/POST /v1/admin/canned-responses`, `PUT /v1/admin/canned-responses/{responseId}`, and `DELETE /v1/admin/canned-responses/{responseId}`. Delete archives a response; it does not erase it.
- Each response has a title, category and plain-text body (maximum 4,000 characters). Agents insert the selected text into the composer and can edit it before sending. Selecting a canned response never sends a message automatically and never bypasses normal conversation authorization.
- Updates use optimistic version checks. Every create, update and archive action is audited. Migration `0041_canned_responses` is additive.


## Ticket tags

- `GET /v1/admin/ticket-tags` is available to support staff and returns active tags. Administrators may add `?includeArchived=true` to include archived tags.
- Administrators manage tags with `POST /v1/admin/ticket-tags`, `PUT /v1/admin/ticket-tags/{tagId}` and `DELETE /v1/admin/ticket-tags/{tagId}`. Names are 2–60 characters; colors are six-digit hex values. Updates use `expectedVersion`; delete archives tags and preserves historical associations.
- The assigned agent, supervisor or administrator reads tags with `GET /v1/tickets/{ticketId}/tags` and replaces the selected set with `PUT /v1/tickets/{ticketId}/tags` using `{ "tagIds": ["..."] }`. Up to 10 distinct active tags may be applied. Customers cannot manage tags. Closed, archived and converted tickets are immutable.
- Tag changes are audited and emitted through the transactional outbox as `ticket.tags_changed`. Migration `0042_ticket_tags` is additive.
