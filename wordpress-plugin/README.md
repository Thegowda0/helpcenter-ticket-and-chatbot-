# HelpCenter Cloudflare Installer

Install this WordPress plugin, open **WordPress → HelpCenter**, enter your GitHub fork and Cloudflare credentials, then click **Configure my Cloudflare Worker automatically**.

The installer uses the fork's GitHub Actions workflow to provision and deploy the complete new HelpCenter application into the fork owner's Cloudflare account. It is not tied to the original maintainer's Worker, account, D1 database, R2 bucket, Queue, domain, or signing secret.

## What the Configure button does

1. Validates the Cloudflare API token and GitHub repository.
2. Generates unique Worker, D1, R2, Queue and workers.dev names for this WordPress site.
3. Generates a private WordPress↔Worker HMAC signing secret.
4. Encrypts and writes the Cloudflare token and HMAC key to the selected GitHub repository's Actions secrets. The Cloudflare token is never saved in WordPress.
5. Writes the generated resource names and WordPress URL as repository Actions variables.
6. Dispatches `.github/workflows/self-hosted-setup.yml` on the fork's default branch.
7. The workflow provisions D1, R2 and Queues, deploys the Worker and static portals, applies every registered HelpCenter schema migration, automatically grants the WordPress administrator who clicked Configure the first HelpCenter admin role, sets the HMAC Worker secret, and verifies the customer, agent and admin portals.
8. WordPress automatically knows the generated Worker URL. Use **Verify connection** to confirm the deployment is ready.

The workflow is safe to rerun: it reuses the generated resource names and migration ledger. It does not delete Cloudflare resources and it does not import old WordPress or HCK records.

## Values you enter once

- **GitHub repository:** your fork in `owner/repository` form.
- **GitHub fine-grained token:** restricted to that repository, with:
  - Actions: Read and write
  - Secrets: Read and write
  - Variables: Read and write
  - Contents: Read
  - Metadata: Read (automatically included)
- **Cloudflare Account ID:** the 32-character ID from your Cloudflare account.
- **Cloudflare API token:** create a custom account token with:
  - Workers Scripts: Edit / Write
  - D1: Edit / Write
  - Workers R2 Storage: Edit / Write
  - Queues: Edit / Write

Do not use your Cloudflare Global API Key. Do not paste either credential into a public repository, issue, chat or browser script. Credentials are submitted by the WordPress server; the GitHub token is not retained by the plugin, and the Cloudflare token is stored only in the fork's encrypted Actions secret store.

## One-time GitHub requirement for forks

GitHub may disable Actions in a newly created fork. Enable Actions for the fork if GitHub has disabled them. The installer checks that the setup workflow exists on the repository's default branch and reports a useful error if it is missing or Actions is disabled.

Keep the default branch under your control. The setup workflow runs code from that fork, and it receives your Cloudflare API token as a protected Actions secret.

## Email verification

WordPress core does not establish that every account email address is verified. In the Configure page, either provide the user-meta key maintained by your email verification plugin (recommended) or explicitly choose to trust the email address of every logged-in WordPress account. The latter should only be enabled when your registration process already verifies email ownership.

If neither option is configured, first-time customer provisioning and staff invitation activation will fail closed until the email verification source is configured. Existing linked HelpCenter identities can still sign in.

## Shortcodes

- Customer portal: `[hc_support_portal target="customer" label="Help Center"]`
- Agent workspace: `[hc_support_portal target="agent" label="Agent workspace"]`
- Admin workspace: `[hc_support_portal target="admin" label="Support administration"]`
- Staff invitation activation: `[hc_support_portal target="activate" invite="ONE_TIME_TOKEN" label="Activate staff account"]`

Do not publish a one-time staff invitation token on a public page.

## Security model

- The plugin generates and stores the WordPress signing secret encrypted in `wp_options`, using WordPress salts and AES-256-GCM.
- The Cloudflare and GitHub credentials are accepted only in an administrator-only, nonce-protected POST request over HTTPS. They are not written to options, logs or source files.
- GitHub encrypts Actions secrets using the repository's LibSodium public key before storage.
- WordPress assertions are HMAC-SHA256 signed, expire after 60 seconds and contain a cryptographically random one-time nonce.
- The browser receives only the short-lived assertion in a URL fragment. The assertion is removed from browser history before the Worker exchange.
- The Worker issues a host-only Secure, HttpOnly, SameSite=Lax session cookie. The support session token is not exposed to JavaScript.
- Customer roles and staff permissions are looked up from D1. The WordPress assertion never supplies roles.
- The first HelpCenter administrator is the authenticated WordPress user who clicked Configure (the plugin requires the manage_options capability). The Worker, database, bucket, queue and data remain in the installing user's Cloudflare account. No legacy data is imported.

Browser notifications are included in the automatic setup: the installer generates and protects a VAPID keypair, so you do not need to create or paste push keys.\n\n## Optional integrations

The base installer provisions the Worker, D1, R2 and Queues and deploys the customer, agent and admin portals. AI provider credentials, Ably realtime, Web Push keys and an attachment scanner gateway are separate optional integrations. Until configured, the platform uses its documented polling fallback, AI is unavailable, Web Push is unavailable, and new attachments remain quarantined until a scanner is configured.

## Updating

To update the Worker, enter the same Cloudflare account and GitHub fork credentials again and click Configure. The workflow reuses the stored resource names, applies only unapplied schema migrations, redeploys the current default-branch code and rechecks readiness. It does not delete Cloudflare data.
