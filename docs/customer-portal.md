# Customer portal

The customer-facing HelpCenter portal currently has four entry points:

- `/` — request list, ticket creation, AI support and live-chat entry.
- `/customer/ticket.html?id=<ticket-id>` — customer-owned ticket conversation and public replies.
- `/customer/account.html` — read-only profile details for the authenticated customer.
- `/customer/notifications.html` — delivered customer-visible ticket notifications, read state and cursor pagination.

## Authentication and access

All portal pages load through `/assets/session-bootstrap.js`. The customer pages use the existing customer session and signed identity exchange. The server verifies the session and customer role; page-level checks are not treated as the security boundary.

The profile endpoint, `GET /v1/customer/profile`, scopes its lookup to the authenticated principal ID and `principal_type='customer'`. It returns no-store profile data. Profile mutation is intentionally unavailable while the connected WordPress identity remains the source of truth.

Ticket details and notification APIs also enforce customer ownership server-side. The notification centre reuses `GET /v1/notifications`, `POST /v1/notifications`, and `POST /v1/notifications/:eventId/read`. It does not expose internal staff notes or staff-only events.

## Notification centre behavior

- Fetches 30 records at a time and follows the opaque next cursor for older records.
- Supports marking one notification read or marking all visible customer notifications read.
- Links each notification to the corresponding customer ticket detail page.
- Escapes notification text before rendering.
- Does not request browser push permission or start realtime connections simply to view the inbox.

## Current limitations

- Customer identity is still issued by the existing WordPress-backed identity bridge; standalone SaaS registration and sign-in are separate platform work.
- Customer profile fields are read-only.
- Notification delivery preferences are not configurable from this page; this page manages the in-app notification inbox and read state.


## WordPress account access

Every authenticated WordPress account can open the customer portal through the WordPress Help Center page. On first sign-in, HelpCenter creates a customer-only principal linked to the signed WordPress user ID; no HelpCenter invitation or separate password is required. Email verification metadata is not required for customer portal access because the signed WordPress login establishes the identity. The WordPress profile must contain a usable email address. Existing staff identities keep their explicitly assigned staff roles, and ordinary WordPress users are never granted agent, supervisor or administrator permissions.
