# SaaS organization foundation

Migration `0043_organizations_and_memberships` adds an additive tenant identity layer:

- Organizations have a unique URL slug, display name and lifecycle status.
- Memberships connect existing support principals to organizations with organization-scoped owner, admin, agent or customer roles.
- Organization invitations have unique token hashes, expiry, acceptance and revocation fields. Raw invitation tokens are never stored.
- Organization audit events record actor, target, event type and structured metadata.
- Foreign keys use RESTRICT to preserve audit and identity history.

## Initial provisioning API

Platform administrators can use:

- `GET /v1/admin/organizations?limit=100` to list organizations and active member counts.
- `POST /v1/admin/organizations` with `{ "name": "Acme Support", "slug": "acme-support" }` to create an organization.

Creation writes the organization, initial owner membership and audit event in one D1 batch. The authenticated platform administrator becomes the initial organization owner. Slugs are unique and validated server-side.

## Important isolation boundary

This is the organization registry and membership foundation, not a claim that all existing support records are tenant-isolated yet. Existing tickets, conversations, knowledge content and operational policies remain on their current schema and behavior. They must not be exposed as organization-scoped data until their owning organization is explicitly represented and every read/write path enforces that scope. Migration 0043 does not backfill, move or delete legacy records.

## Organization invitation workflow

Organization owners and organization admins can manage invitations through authenticated, organization-scoped endpoints:

- `GET /v1/organizations/:organizationId/invitations` lists invitation status without exposing token hashes.
- `POST /v1/organizations/:organizationId/invitations` accepts an email and one of the organization roles `admin`, `agent` or `customer`. The raw token is returned only in the one-time acceptance link.
- `DELETE /v1/organizations/:organizationId/invitations/:invitationId` revokes a pending invitation.
- `POST /v1/organization-invitations/accept` accepts an invitation for the currently authenticated principal.

Invitations expire after 72 hours. Tokens are stored as SHA-256 hashes, acceptance is claimed once inside a D1 batch, and create/accept/revoke actions write organization audit events. The invited email must match the authenticated principal's stored email. Staff roles require an existing active staff identity; customer invitations require an existing active customer identity. Organization admin membership does not grant platform administrator privileges.

The platform Organizations page includes invitation creation, listing and revocation. Acceptance links keep the token in the URL fragment so it is not sent in the HTTP request path. Invitation delivery is not yet connected to an email provider; administrators must securely send the generated link.

This remains a staged foundation. Organization membership is not yet enforced by ticket, conversation, knowledge-base, analytics or background-worker APIs, and existing support records are not tenant-isolated. The current WordPress-backed identity exchange remains supported and unchanged.


## Session organization context

Support sessions now carry an optional `active_organization_id` (migration `0044_session_active_organization`). The authenticated `GET /v1/session` response returns the principal's active organization and up to 100 active organization memberships. Clients can change or clear the active organization with `PUT /v1/session/organization` and a JSON body containing `organizationId` (an organization UUID or `null`).

The update is constrained to the authenticated session and principal, and succeeds only if that principal has an active membership in an active organization. The selection is stored server-side; a client-supplied organization identifier is never treated as proof of membership.

This is session context only, not a completed tenant authorization boundary. Existing ticket, conversation, knowledge-base, reporting, routing and background-worker queries still require explicit organization scoping before tenant data can safely be served.


## Ticket and conversation ownership schema

Migration `0045_support_domain_organization_scope` adds nullable `organization_id` foreign keys and tenant lookup indexes to support tickets and conversations. Legacy records remain unassigned (`organization_id IS NULL`); no automatic ownership inference, backfill, movement or deletion is performed. New tenant-owned tickets must reference a conversation already owned by the same organization; database triggers reject mismatched ticket/conversation ownership.

The new `src/organizations/tenant-context.ts` service resolves the selected organization from the authenticated session and rechecks active organization and membership status on every call. Missing selection returns a conflict; missing, suspended or mismatched membership is denied. Tenant record lookup helpers return not-found for IDs outside the selected organization.

**Isolation is still not complete.** Existing ticket, conversation, message, realtime, attachment, SLA, reporting and queue-worker routes have not yet all been converted to use this guard and tenant predicates. The legacy unscoped endpoints remain unchanged, and the new nullable columns do not make those endpoints tenant-safe. Do not onboard production tenants or treat the current general ticket APIs as organization-isolated until the remaining paths are migrated and cross-tenant tests cover them.


## First tenant-scoped ticket read APIs

The following read-only endpoints are now available for sessions with an active organization selection and an active membership:

- `GET /v1/organizations/:organizationId/tickets` lists only tickets owned by the selected organization. Existing customer ownership checks, staff queue permissions, filters and pagination remain in effect.
- `GET /v1/organizations/:organizationId/tickets/:ticketId` returns a ticket only when it belongs to the selected organization; a ticket in another organization is reported as not found.

The organization ID in the path must match the organization selected on the authenticated session. Membership and organization status are revalidated on each request. These are read-only entry points; legacy `/v1/tickets` and conversation/message operations are not yet tenant-isolated, and write routes, assignment, SLA, attachments, realtime and background workers remain to be migrated. Do not treat the overall support API as tenant-safe yet.


## Tenant-scoped conversation and attachment APIs

Authenticated members with the selected active organization can now use organization-specific conversation routes:

- `GET /v1/organizations/:organizationId/conversations/:conversationId/messages` reads message history only after verifying the conversation belongs to the selected organization.
- `POST /v1/organizations/:organizationId/conversations/:conversationId/messages` sends customer replies, agent replies or permitted internal notes through the existing message persistence and authorization pipeline, after tenant ownership is verified.
- `POST /v1/organizations/:organizationId/conversations/:conversationId/read` records read progress only for a conversation owned by the selected organization and an active participant.
- `POST /v1/organizations/:organizationId/conversations/:conversationId/attachments` uploads an attachment only to a human conversation in that organization.
- `GET /v1/organizations/:organizationId/attachments/:attachmentId` downloads an attached file only when its conversation belongs to the selected organization and the requester has conversation visibility.

The organization in the URL must match the authenticated session active organization. Membership and organization status are revalidated on every request. Conversation and attachment IDs belonging to another organization are not accepted through these routes.

The legacy unscoped conversation, message and attachment URLs remain supported for compatibility and are not made tenant-safe by this increment. AI conversation listing/current-conversation routes, live-chat routes, attachment scanning/background jobs, realtime token/channel authorization, SLA policy/deadline operations and other reporting/administrative paths still need explicit tenant migration. The ticket assignment dispatcher has a tenant-aware path, but that does not make the rest of the support workers tenant-safe.


## Legacy and organization route separation

The general ticket list/detail and ticket-ID mutation routes now reject tenant-owned tickets; the unscoped ticket list is limited to records with no organization assignment. Likewise, legacy conversation message, read-receipt, upload and download routes are limited to conversations with no organization assignment. Organization-specific routes require the selected active membership and match the organization owner field. An organization-scoped conversation linked to any ticket whose organization does not match is rejected. This prevents the older unscoped entry points from bypassing the new organization paths for these ticket/conversation operations.

This partition does not yet cover all support modules: organization-scoped ticket priority/tags/retention/SLA administration, knowledge base, aggregated reports, live chat, AI conversation lists, realtime channels, attachment processing and most background jobs still require tenant enforcement before production tenant data can be considered isolated.


## Organization customer ticket creation

`POST /v1/organizations/:organizationId/tickets` creates a ticket only when the authenticated customer has an active customer membership in the selected organization. The ticket and its human conversation receive the same `organization_id` in the creation batch. AI handoff is accepted only when the source AI conversation belongs to that same organization and customer. Idempotency keys are tenant-prefixed so a retry in one organization cannot collide with another organization's ticket request. Organization-created tickets initially enter the queued state. The request path kicks off the organization queue dispatcher immediately after the creation commit, with a scheduled sweep as recovery. It routes only to an available active staff member of the same active organization; the legacy global auto-router is deliberately not invoked for tenant tickets. Tenant conversation messages, ticket creation and staff ticket actions also trigger the support outbox flush path.


## Organization ticket assignment and lifecycle

The following staff-only endpoints now operate on tickets owned by the active organization. The organization ID in the URL must match the authenticated session's active organization, and the ticket must have the same `organization_id`.

- `POST /v1/organizations/:organizationId/tickets/:ticketId/assignment` assigns a ticket to an active staff member of that same organization. Only an owner or administrator can make a manual assignment.
- `POST /v1/organizations/:organizationId/tickets/:ticketId/claim` lets an available organization staff member claim an unassigned ticket using the existing capacity and availability checks.
- `POST /v1/organizations/:organizationId/tickets/:ticketId/transfer` transfers the ticket to another active staff member in the same organization. An assigned agent may transfer their own ticket; an owner or administrator may transfer any ticket or send it back to the unassigned queue by passing `agentPrincipalId: null`.
- `POST /v1/organizations/:organizationId/tickets/:ticketId/close` closes a ticket for its assigned agent or an organization owner/administrator.
- `POST /v1/organizations/:organizationId/tickets/:ticketId/reopen` reopens a closed ticket for its assigned agent, closing agent or an organization owner/administrator, following the existing lifecycle rules.
- `GET /v1/organizations/:organizationId/tickets/:ticketId/assignments` returns assignment history only for that organization-owned ticket.

- `PUT /v1/organizations/:organizationId/tickets/:ticketId/priority` changes priority only within the selected organization. The priority service scopes both its read and conditional write to the exact organization ID and records the usual audit/outbox events. Legacy priority mutations are restricted to `organization_id IS NULL` tickets.

Assignee IDs are validated against active organization membership, active staff identity and the platform staff role. Customer members cannot invoke staff lifecycle operations. The general legacy ticket-ID mutation routes continue to reject organization-owned tickets, so they cannot be used as an alternate path around the organization routes.

This increment reuses the existing transactional assignment/transfer and ticket lifecycle services with exact organization ownership predicates. Assignment transactions recheck active same-organization membership for the target. Ticket creation is the only application path that sets `organization_id`; no application route currently moves a ticket between organizations. A separate request-triggered, scheduled and capacity-release dispatcher selects only organization-owned queue tickets and only same-organization active staff. The legacy dispatcher and legacy assignment services are restricted to `organization_id IS NULL`. Agent capacity remains a global per-agent limit rather than an organization-specific quota. Ticket priority/tags/retention, SLA policy/deadline management, knowledge content, realtime authorization and most background worker enforcement remain outstanding. Do not treat all ticket or support data as fully tenant-isolated until those areas are migrated.


## Organization-scoped ticket tags

Migration `0046_organization_ticket_tags` adds a separate tag catalog and ticket/tag relation for each organization. The legacy global tag tables and their records are preserved and remain available only to tickets with `organization_id IS NULL`. Organization tag slugs and names are unique within an organization, not globally. A database trigger rejects a tag link when the ticket's organization does not match the link's organization.

Organization staff can list tags at `GET /v1/organizations/:organizationId/ticket-tags`. Organization owners and administrators can create, update and archive tags using POST on the collection, PUT or DELETE on an item. Assigned agents and organization owners/administrators can read or replace tags on `/v1/organizations/:organizationId/tickets/:ticketId/tags`; agents can manage tags only on their assigned tickets. Organization ticket list tag rendering and tag filters use the organization catalog. Legacy tag operations are restricted to unassigned legacy tickets and never resolve tenant-owned tags.

This increment isolates the ticket-tag catalog and its ticket links only. Other operational policies, knowledge base, analytics, live chat, AI lists, realtime and background jobs remain outstanding.
