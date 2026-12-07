# SaaS application structure

## Current platform boundary

The Cloudflare Worker serves the static application from \`public/\` and owns the versioned API under \`/v1/*\`. The API remains the authorization boundary; hiding a navigation item is never a substitute for server-side role checks.

## Portal areas

- Customer portal: account support landing page, ticket list, ticket detail, AI support and knowledge articles.
- Agent workspace: assigned/unassigned ticket queues, live chats, conversation timeline and customer context.
- Operations: supervisor workload, queues and SLA health.
- Administration: staff, invitations, knowledge, delivery health, retention and policy configuration.

## Frontend organization

New portal-specific assets belong under \`public/assets/<portal>/\`; new portal pages belong under \`public/<portal>/\`. Shared browser infrastructure remains under \`public/assets/\` until it is extracted into tested shared modules. Do not add another monolithic script to an unrelated portal.

## Backend organization

- \`src/routes/\`: HTTP route composition and request validation.
- \`src/auth/\`: session and authorization boundaries.
- \`src/support/\`: support-domain operations grouped by capability.
- \`migrations/\`: additive, versioned schema changes.
- \`tests/\`: domain, route, browser-bootstrap and integration regression coverage.

## Access model

Customer pages require the customer role. Agent pages require agent, supervisor or admin. Operations pages require supervisor or admin. Administrative mutation endpoints remain admin-only unless the route explicitly grants supervisor access. WordPress assertion exchange remains the current identity handoff; standalone SaaS identity provisioning is a separate foundation milestone and must not be implied by a new page.

## Page contract

Every page must have a visible loading, empty and error state; use the session bootstrap; call only documented APIs; and rely on server-side authorization. Customer ticket detail is a dedicated page and never exposes internal notes or staff-only customer metadata.
