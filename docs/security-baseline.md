# Security baseline

- Server-side authorization is mandatory for every customer and agent operation.
- Browser-supplied user IDs, roles, ticket IDs, assignment claims and ownership are untrusted.
- WordPress-to-support identity uses a signed, short-lived assertion with audience, issuer, expiry, nonce/jti and replay protection.
- Secrets belong in Cloudflare secret bindings or GitHub environment secrets, never in source files.
- Internal notes, side conversations, proxy audit and handoff summaries require strict agent-only authorization.
- Attachments are private by default and served through short-lived authorized URLs.
- Rate limits, abuse controls, input validation, CSRF/origin strategy and audit logging must be designed before public endpoints are enabled.
- Do not log passwords, OTPs, bearer tokens, push auth secrets or full private attachment URLs.
