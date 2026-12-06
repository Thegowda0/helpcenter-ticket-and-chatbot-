# HelpCenter Cloudflare Sign-in Bridge

This plugin signs a short-lived WordPress identity assertion and sends the browser to the isolated HelpCenter Cloudflare Worker. It does not expose the HMAC secret or support-session token to browser JavaScript.

## Current staging endpoint

- Worker base: https://helpcenter-support-api-staging.mohan0.workers.dev
- Customer portal: /
- Agent workspace: /agent.html
- Admin workspace: /admin.html
- Staff invitation activation: /staff-activate.html?token=...

The Worker and the WordPress plugin must use the same HMAC secret. Do not add that secret to JavaScript, plugin settings, Git commits, or any public file.

## Configuration

1. Generate a high-entropy secret on the WordPress server or another trusted administrator workstation:
   `openssl rand -hex 32`

2. Add the secret to `wp-config.php`, above the “stop editing” line:

   ```php
   define('HC_SUPPORT_HMAC_SECRET', 'PASTE_THE_GENERATED_SECRET_HERE');
   define('HC_SUPPORT_WORKER_BASE_URL', 'https://helpcenter-support-api-staging.mohan0.workers.dev');
   define('HC_SUPPORT_ASSERTION_ISSUER', 'wordpress:hckimg.site');
   define('HC_SUPPORT_ASSERTION_AUDIENCE', 'helpcenter-support-api');
   ```

3. Configure the exact same value as a Cloudflare Worker secret for the staging environment:

   ```bash
   cd /home/ubuntu/helpcenter-ticket-and-chatbot-
   npx wrangler secret put WP_ASSERTION_HMAC_SECRET --env staging
   ```

   Paste the secret only at Wrangler's hidden prompt. Never paste it into chat or commit it to GitHub.

4. Confirm these non-secret Worker variables match the plugin:
   - `WP_ASSERTION_ISSUER=wordpress:hckimg.site`
   - `WP_ASSERTION_AUDIENCE=helpcenter-support-api`

The bridge derives the issuer from the WordPress site's configured home URL. With the current site it must evaluate to `wordpress:hckimg.site`.

## Shortcodes

Add one of these to a WordPress page, menu, block or template:

- Customer portal: `[hc_support_portal target="customer" label="Help Center"]`
- Agent workspace: `[hc_support_portal target="agent" label="Agent workspace"]`
- Admin workspace: `[hc_support_portal target="admin" label="Support administration"]`

For a staff invitation, copy the one-time invitation token from the HelpCenter admin console and add a staff activation link for that invite:

`[hc_support_portal target="activate" invite="PASTE_ONE_TIME_INVITATION_TOKEN" label="Activate staff account"]`

The token is single-use and expires after 72 hours. Do not publish an invitation shortcode on a public page.

## Email verification (required for first-time provisioning)

The plugin deliberately defaults `email_verified` to `false`. WordPress core does not provide a universal verified-email flag, so the bridge must not claim verification without your actual verification source.

Connect the site's trusted email-verification implementation using the filter below. Replace the example meta key with the real verified status maintained by the site's verification plugin or process:

```php
add_filter('hc_support_email_verified', function ($verified, $user) {
    return (bool) get_user_meta($user->ID, 'YOUR_REAL_VERIFIED_EMAIL_META_KEY', true);
}, 10, 2);
```

Do not use a hard-coded `true` unless every account reaching this bridge has been independently verified by a trustworthy process.

Returning users with an already-linked HelpCenter identity can sign in without first-time provisioning. New customers need the verification filter to return true. Staff invitation acceptance also requires a verified email and an exact match with the invitation email.

## Security properties

- HMAC-SHA256 assertion lifetime is 60 seconds; nonce is generated with `random_bytes(32)`.
- The assertion uses the numeric WordPress user ID as subject. Roles are never supplied by the browser or trusted from the assertion.
- Staff exchange only issues sessions for an existing active staff principal with a server-assigned staff role.
- Customer and staff sessions are set as host-only `Secure; HttpOnly; SameSite=Lax` cookies by the Worker.
- The assertion is carried in the URL fragment. The browser removes the fragment before exchanging the assertion. Fragments are not sent in HTTP requests or Referer headers.
- All portal links are generated through a WordPress nonce-protected `admin-post.php` action.
- The bridge accepts only the configured HTTPS Worker host. Custom Worker hosts require an explicit `hc_support_worker_hosts` filter allowlist.
- This plugin is prepared for staging. It has not been installed on the live WordPress site, and no live WordPress settings or files have been changed.

## Installation status

This repository contains the plugin source only. Install it on the WordPress staging/test site first, configure the matching secrets, and test customer login, staff login, staff activation, logout and session expiry before enabling links on the live site.
