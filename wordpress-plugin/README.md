# HelpCenter Cloudflare Installer

Install this WordPress plugin, open **WordPress → HelpCenter**, enter your GitHub fork and Cloudflare credentials, then click **Configure my Cloudflare Worker automatically**. The plugin automatically creates the customer Help Center, agent workspace and administration pages in WordPress.

The installer uses the fork's GitHub Actions workflow to provision and deploy the complete new HelpCenter application into the fork owner's Cloudflare account. It is not tied to the original maintainer's Worker, account, D1 database, R2 bucket, Queue, domain, or signing secret.

## What the Configure button does

1. Validates the Cloudflare API token and GitHub repository.
2. Generates unique Worker, D1, R2, Queue and workers.dev names for this WordPress site.
3. Generates a private WordPress↔Worker HMAC signing secret.
4. Generates a stable VAPID keypair and a private WordPress↔Worker HMAC key, then encrypts and writes the Cloudflare token, HMAC key, VAPID private key and initial administrator bootstrap details to the selected GitHub repository's Actions secrets. The GitHub and Cloudflare tokens are encrypted in the WordPress options using AES-256-GCM with keys derived from WordPress salts so the installer can resume without asking for them again. They are never stored as plaintext or displayed again. The Cloudflare token is also stored in the fork's encrypted Actions secret store for deployment.
5. Writes the generated resource names and WordPress URL as repository Actions variables.
6. Dispatches `.github/workflows/self-hosted-setup.yml` on the fork's default branch.
7. The workflow provisions D1, R2 and Queues, deploys the Worker and static portals, binds native Workers AI, applies every registered HelpCenter schema migration, automatically grants the WordPress administrator who clicked Configure the first HelpCenter admin role, installs the HMAC and VAPID private Worker secrets, and verifies customer, agent, admin, database, storage, queue, AI, authentication and push readiness.
8. WordPress automatically knows the generated Worker URL, creates the three portal pages, and checks the deployment every 15 seconds until it is ready.

The workflow is safe to rerun: it reuses the generated resource names and migration ledger. It does not delete Cloudflare resources and it does not import old WordPress or HCK records.

## Configuration values

- **GitHub repository:** your fork in `owner/repository` form.
- **GitHub fine-grained token:** restricted to that repository, with:
  - Actions: Read and write
  - Secrets: Read and write
  - Variables: Read and write
  - Contents: Read
  - Metadata: Read (automatically included)
- **Cloudflare Account ID:** the 32-character ID from your Cloudflare account.
- **Cloudflare API token:** create a custom account token with:
  - Account scope must include the exact account matching the entered Account ID.
  - D1: Edit (or legacy D1: Write).
  - Workers R2 Storage: Edit/Write.
  - Queues: Edit/Write.
  - Workers AI: Read and Edit.
  - New Worker creation: Workers Admin at the Workers product scope, or the legacy Workers Scripts: Write permission.

Do not use your Cloudflare Global API Key. Do not paste either credential into a public repository, issue, chat or browser script. Both tokens are submitted by the WordPress server and are not retained in WordPress options. The Cloudflare token is placed in the fork's encrypted Actions secret store for deployment.

## Retrying a failed setup

The WordPress page displays the latest GitHub Actions run and its current or failed stage, including for private repositories when the encrypted GitHub token is available. A Worker URL is shown as a reserved address until readiness checks pass. If setup fails, correct the reported cause and click the retry button; saved encrypted credentials are reused, so token fields can stay blank. Keep the same GitHub repository and Cloudflare Account ID to reuse this installation's resource names. The installer asks GitHub to rerun only failed jobs and their downstream jobs when the failed run matches the current workflow revision and all infrastructure exists. If any resource is missing, it starts a reconciliation run: existing resources are reused and missing resources alone are created.

## One-time GitHub requirement for forks

GitHub may disable Actions in a newly created fork. Enable Actions for the fork if GitHub has disabled them. The installer checks that the setup workflow exists on the repository's default branch and reports a useful error if it is missing or Actions is disabled.

Keep the default branch under your control. The setup workflow runs code from that fork, and it receives your Cloudflare API token as a protected Actions secret.

## Email verification

WordPress core does not establish that every account email address is verified. In the Configure page, either provide the user-meta key maintained by your email verification plugin (recommended) or explicitly choose to trust the email address of every logged-in WordPress account. The latter should only be enabled when your registration process already verifies email ownership.

If neither option is configured, first-time customer provisioning and staff invitation activation will fail closed until the email verification source is configured. Existing linked HelpCenter identities can still sign in.

## Automatically created WordPress pages\n\nThe plugin creates these pages on activation and ensures they exist again after configuration:\n\n- Customer Help Center: `/help-center/`\n- Agent workspace: `/support-agent/`\n- Support administration: `/support-administration/`\n\nThe pages only display a sign-in handoff. Customer, agent and administrator permissions are still enforced by the Worker. Add the generated pages to your WordPress navigation menu when you want visitors or staff to see the links.\n\n## Shortcodes

- Customer portal: `[hc_support_portal target="customer" label="Help Center"]`
- Agent workspace: `[hc_support_portal target="agent" label="Agent workspace"]`
- Admin workspace: `[hc_support_portal target="admin" label="Support administration"]`
- Staff invitation activation: `[hc_support_portal target="activate" invite="ONE_TIME_TOKEN" label="Activate staff account"]`

Do not publish a one-time staff invitation token on a public page.

## Security model

- The plugin generates and stores the WordPress signing secret encrypted in `wp_options`, using WordPress salts and AES-256-GCM.
- The Cloudflare and GitHub credentials are accepted only in an administrator-only, nonce-protected POST request over HTTPS. WordPress stores them encrypted with AES-256-GCM using key material derived from WordPress salts; plaintext values are never written to options, logs or source files. The password fields stay blank and show only that an encrypted credential is saved.
- The GitHub token is used only by the WordPress server to read workflow status, update repository Actions secrets/variables, and resume failed Actions jobs. Keep it restricted to the one repository with Actions, Secrets and Variables read/write plus Contents read.
- The Cloudflare token is sent to GitHub only as an encrypted Actions secret and is used by the deployment workflow to reconcile that installation's Cloudflare resources. Rotate or replace it from the WordPress HelpCenter page when it expires or its permissions change.
- GitHub encrypts Actions secrets using the repository's LibSodium public key before storage.
- WordPress assertions are HMAC-SHA256 signed, expire after 60 seconds and contain a cryptographically random one-time nonce.
- The browser receives only the short-lived assertion in a URL fragment. The assertion is removed from browser history before the Worker exchange.
- The Worker issues a host-only Secure, HttpOnly, SameSite=Lax session cookie. The support session token is not exposed to JavaScript.
- Customer roles and staff permissions are looked up from D1. The WordPress assertion never supplies roles.
- The first HelpCenter administrator is the authenticated WordPress user who clicked Configure (the plugin requires the manage_options capability). The Worker, database, bucket, queue and data remain in the installing user's Cloudflare account. No legacy data is imported.

Browser notifications and the AI support assistant are included in the automatic setup. The installer generates and protects VAPID keys and binds Cloudflare Workers AI; no VAPID or AI provider key needs to be pasted.\n\n## Optional integrations

The base installer provisions the Worker, D1, R2 and Queues, binds Workers AI, generates Web Push keys, and deploys the customer, agent and admin portals. Cloudflare charges for Workers AI model usage. Ably realtime is optional; without it, the platform uses its durable API polling fallback. Attachment malware scanning still requires a separately hosted/configured scanner gateway; until configured, uploaded files remain quarantined and cannot be downloaded.

## Updating

To update the Worker, enter the same Cloudflare account and GitHub fork credentials again and click Configure. The workflow reuses the stored resource names, applies only unapplied schema migrations, redeploys the current default-branch code and rechecks readiness. It does not delete Cloudflare data.
