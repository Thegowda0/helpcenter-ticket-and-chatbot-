# HelpCenter — Independent Support Platform

This repository is the new, isolated implementation of HelpCenter and HCK for Cloudflare Workers.

**Status:** foundation scaffold only. Not connected to Cloudflare, WordPress, production databases, Ably, R2, Queues, or AI providers. No production deployment is configured.

## Architecture boundaries

- WordPress/WooCommerce remain the identity and commerce authority during the migration.
- The support platform owns conversations, escalations, agents, tickets, support permissions, attachments metadata, and delivery state.
- WordPress identity integration will use short-lived signed server-to-server assertions. No WordPress secret may be exposed to browser code.
- D1 is a candidate transactional store; it must pass concurrency and workload tests before production approval.
- R2 stores private attachment objects.
- Queues run retryable background work.
- Ably transports realtime events; the database and transactional outbox remain authoritative.
- Durable Objects and Vectorize are intentionally excluded from the architecture.

## Repository layout

- `src/`: Worker application and HTTP boundaries.
- `migrations/`: ordered D1/SQLite migrations. Never apply to production without review and backup.
- `tests/`: automated tests.
- `docs/`: architecture, security, migration and operational decisions.
- `.github/workflows/ci.yml`: checks pull requests and pushes. It does not deploy.

## Local development

Requirements: Node.js 22 or later.

```sh
npm ci
npm test
npm run typecheck
npm run check
```

## Current API

- `GET /health`: liveness response only; does not claim D1, R2, Queue, Ably or AI connectivity.
- All other routes currently return a structured 404/501 response. Business APIs will be implemented only after their contracts and authorization rules are approved.

## Deployment

There is deliberately no Cloudflare deployment workflow yet. First complete the application, staging configuration, secrets, resource inventory, migration review, and integration tests. Cloudflare resources must not be created or overwritten by this scaffold.

## Security rules

- Never commit credentials, tokens, private keys, production exports, or customer data.
- Validate authentication and authorization on every protected API operation.
- Do not trust user IDs, roles, ticket ownership, or agent assignment supplied by the browser.
- Keep internal notes and handoff summaries separate from customer-visible messages.
- Use idempotency keys and server-issued message IDs.
- Commit message rows and outbox events atomically.
