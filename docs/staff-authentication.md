# Staff authentication

HelpCenter provides two separate staff sign-in entry points:

- `/staff-sso-login.html` — company single sign-on. The existing signed WordPress identity assertion is retained as the bridge during migration.
- `/staff-login.html` — work email and password, backed by HelpCenter-managed credentials and HelpCenter sessions.

## Password activation and login

Administrators create a single-use staff invitation from the administration page. The invitation link opens `/staff-activate.html?token=...`, where the invited staff member sets a password. The invitation is claimed once and creates the staff principal, role, PBKDF2 password credential and first session in a D1 batch.

Passwords are salted PBKDF2-HMAC-SHA-256 hashes (310,000 iterations); plaintext passwords are never stored. Existing SSO-authenticated staff can set or rotate their own local password at `/staff-password.html` while signed in. The initial administrator provisioning script also accepts `HC_INITIAL_ADMIN_PASSWORD` as a GitHub Actions repository secret to provision or rotate the initial administrator password. Add the secret and run the **Set up HelpCenter on your Cloudflare account** workflow; it runs the schema migration and initial-admin provisioning steps. Do not put the value in source control or logs. Login is limited to active staff principals with an active agent, supervisor or admin role. Sessions use the existing random bearer token, hashed-at-rest session table and Secure/HttpOnly/SameSite cookie. Login attempts are throttled by a one-way hash of normalized email and client IP for a 15-minute window.

## Enable company SSO

Set the GitHub repository variable `HC_STAFF_SSO_LOGIN_URL` to the HTTPS sign-in URL of the organization's SSO bridge, then run the **Set up HelpCenter on your Cloudflare account** workflow. The workflow installs it as the Worker secret `STAFF_SSO_LOGIN_URL`. The bridge must authenticate the staff member and return to `/staff-sso-login.html#hc_assertion=<URL-encoded JSON assertion envelope>`. The assertion envelope must contain the existing signed WordPress assertion payload and signature, and must satisfy the configured `WP_ASSERTION_ISSUER`, `WP_ASSERTION_AUDIENCE` and `WP_ASSERTION_HMAC_SECRET` verification contract.

The SSO button remains disabled when `STAFF_SSO_LOGIN_URL` is missing or is not an HTTPS URL. This repository change adds the portal and verification handoff; it does not install or configure the WordPress-side SSO bridge, configure an external IdP, or create provider credentials. Configure those separately before advertising SSO as enabled.

## Routes

- `POST /v1/session/staff-password` — email/password login; returns an HttpOnly support session cookie.
- `PUT /v1/session/staff-password` — set or rotate the current authenticated staff member’s password.
- `GET /v1/auth/staff-sso-config` — public, no-store SSO enabled/configuration response (never returns a secret).
- `POST /v1/session/staff-exchange` — existing signed SSO assertion exchange.
- `POST /v1/invitations/accept-password` — single-use invitation activation and password setup.
- `POST /v1/invitations/accept` — retained compatibility endpoint for the existing signed SSO invitation flow; the current invitation UI uses the token-bound password activation page.

The two sign-in pages only route to the agent or administrator workspace after the server has issued a session and the staff role has been checked. All protected API authorization remains server-side.


## Sign in from the main WordPress site

The Worker does not accept the WordPress password directly. Use the HelpCenter portal links on the main site so WordPress can authenticate the user and issue a short-lived signed identity assertion to the Worker:

- Customers: https://hckimg.site/help-center/ (any authenticated WordPress account; first login creates a customer profile automatically)
- Staff: https://hckimg.site/support-agent/
- Administrators: https://hckimg.site/support-administration/

The initial administrator is linked to the WordPress user ID supplied during setup. Other staff identities must first be provisioned through a HelpCenter invitation and accepted while signed in to WordPress. This staff-only invitation rule does not restrict customer access: any authenticated WordPress account can open the customer portal and is automatically provisioned with the customer role. The Worker verifies the signed assertion and reads roles from D1; it does not trust browser-supplied roles or automatically grant staff access to every WordPress user. The HelpCenter email/password form uses a separately configured HelpCenter password, not the WordPress password.
