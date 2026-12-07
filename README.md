# HelpCenter — Independent Support Platform

This repository is the new, isolated implementation of HelpCenter and HCK for Cloudflare Workers.

**Status:** active application implementation on feature branches. The repository contains support identity/session APIs, tickets, conversations, assignment and routing, live chat, agent presence, SLA workflows, retention controls, knowledge base, notifications, attachments, canned responses, satisfaction reporting and operational outbox tooling. External production integrations and deployment remain separately gated.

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
- Authenticated `/v1/*` routes are implemented across the support domains documented in `docs/support-api.md`. This is not a statement of production readiness; each integration and deployment target still requires environment-specific configuration and approval.

## Deployment

There is deliberately no Cloudflare deployment workflow yet. First complete the application, staging configuration, secrets, resource inventory, migration review, and integration tests. Cloudflare resources must not be created or overwritten by this scaffold.

## Security rules

- Never commit credentials, tokens, private keys, production exports, or customer data.
- Validate authentication and authorization on every protected API operation.
- Do not trust user IDs, roles, ticket ownership, or agent assignment supplied by the browser.
- Keep internal notes and handoff summaries separate from customer-visible messages.
- Use idempotency keys and server-issued message IDs.
- Commit message rows and outbox events atomically.


## Cloudflare staging deployment

The `cloudflare-staging` branch targets only the isolated staging resources:
- Worker: `helpcenter-support-api-staging`
- D1: `helpcenter-staging`
- R2: `helpcenter-staging-attachments`
- Queue producer: `helpcenter-staging-jobs`

The staging deployment workflow is gated until repository configuration is complete. In GitHub Actions repository settings, add the `CLOUDFLARE_API_TOKEN` secret using a Cloudflare API token with the minimum Workers deployment and binding-read permissions required by Wrangler, then set the repository variable `CLOUDFLARE_STAGING_DEPLOY_ENABLED=true`. The workflow runs the full check suite and a Wrangler dry-run before deployment. It does not target production or legacy HCK resources.

The staging Worker also requires the server-only secret `WP_ASSERTION_HMAC_SECRET`. Add it to the staging Worker with Wrangler after the first deployment; do not place it in GitHub source or plain-text variables. The WordPress bridge must use the matching issuer `wordpress:hckimg.site` and audience `helpcenter-support-api`.


Staging deployment workflow is now registered on the default branch and is triggered by updates to this branch.
