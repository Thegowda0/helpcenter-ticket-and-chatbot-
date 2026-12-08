# Staff authentication

HelpCenter uses one staff sign-in method: the main-site WordPress single-sign-on bridge.

- Agent workspace: https://hckimg.site/support-agent/
- Administration: https://hckimg.site/support-administration/

WordPress authenticates the user and sends a short-lived, signed identity assertion to the Worker. The Worker verifies the signature, issuer, audience, expiry and one-time nonce, then creates an HttpOnly support session. The browser never sends a WordPress password to HelpCenter.

## Roles and provisioning

A WordPress login does not grant staff access by itself. Customers are provisioned automatically as customer-only principals on first sign-in. Agent, supervisor and administrator access remains invitation- and role-controlled.

Administrators create a single-use staff invitation from the HelpCenter administration page. The invitation link opens the Worker activation page, which directs the invited person through the existing WordPress staff portal. The WordPress bridge converts the invitation token into a nonce-protected activation handoff and returns a signed assertion. The Worker verifies that assertion and atomically links the WordPress user ID to the invited staff principal and assigned role.

The WordPress profile must contain a usable email address. Staff invitation acceptance retains the verified-email requirement. Ordinary WordPress users are never automatically granted staff permissions.

## Session behavior

Every portal navigation silently validates the existing HttpOnly support session against the Worker. This check remains necessary so revoked, expired or suspended sessions cannot continue accessing protected APIs. The portal does not show a repeated sign-in/checking screen while a valid session is being verified. A WordPress sign-in handoff is only needed when no valid HelpCenter session exists or a staff invitation is being accepted.

Session tokens are random bearer values, stored hashed at rest and delivered in Secure, HttpOnly, SameSite cookies. Protected API authorization is always enforced server-side using active roles.

## Legacy local password sign-in

HelpCenter local staff password login and password rotation are disabled. The legacy POST and PUT /v1/session/staff-password methods return HTTP 410 with an SSO-only message. The legacy POST /v1/invitations/accept-password endpoint is also disabled. New staff invitation activation must use the signed WordPress assertion flow.

## Relevant routes

- POST /v1/session/exchange — creates or reuses a customer principal from a verified signed WordPress identity.
- POST /v1/session/staff-exchange — creates a staff session for an already linked active staff principal.
- POST /v1/invitations/accept — verifies the signed WordPress identity and claims a single-use staff invitation.
- GET /v1/session — silently validates the current support session and returns its active roles.
- POST /v1/session/logout — revokes the current session and clears its cookie.

The repository includes the WordPress bridge plugin at wordpress-plugin/helpcenter-cloudflare-bridge.php. Its shortcode supports invitation activation through the existing agent portal using the ?invite=<token> query parameter. The updated plugin must also be installed on the WordPress site for this new invitation handoff to be available.