# HelpCenter shared customer email inbox

The agent communication areas are deliberately separate:

- **Mail** at `/agent/email.html` handles customer emails sent to configured shared addresses.
- **Team** at `/agent/team.html` is reserved for internal agent direct messages and group spaces. It is not the customer email inbox.
- **Support** at `/agent.html` continues to handle HelpCenter tickets and live customer chats.

Mail conversations use their own `support_email_*` tables. They are not converted into tickets and are not mixed with support-chat transcripts.

## Before enabling inbound mail

1. Apply migration `0057_shared_email_inbox` to the intended D1 database. Use the project's normal staged migration workflow; do not deploy the Worker against a database that has not received this migration.
2. Ensure the Worker has its existing private `SUPPORT_ATTACHMENTS` R2 binding. Email attachments are stored there with generated object keys; original file names are only retained as metadata.
3. Keep the private `ATTACHMENT_SCANNER` service binding configured. New email attachments remain in a pending/quarantined state until the private scanner verifies the object digest and returns a clean verdict. The attachment download endpoint refuses pending or rejected files.
4. Add an inbound shared address from the administrator controls in the Mail sidebar. Choose automatic assignment or manual assignment. This registers the address and assignment policy in D1; it does not create DNS records or a Cloudflare Email Routing rule.
5. In the Cloudflare dashboard, open **Email Service → Email Routing → Routing Rules** and create a rule for each address that forwards the incoming recipient to the HelpCenter Worker email handler. For staging, use the staging Worker; for production, use the production Worker. Test with an address you control.

The Worker uses the SMTP envelope sender and recipient to determine mailbox routing. MIME From/To headers are treated as display metadata, not as the trusted routing identity. Duplicate deliveries with the same mailbox and Message-ID are ignored. Replies use Message-ID, In-Reply-To and References to preserve email threading; subject matching is a fallback for messages without usable thread headers.

## Outbound replies

Customer replies are sent through SMTP2GO, separate from the existing Cloudflare Email Service binding used by guest ticket verification.

Configure the Worker secret:

```sh
npx wrangler secret put SMTP2GO_API_KEY
```

The optional `SMTP2GO_API_BASE_URL` variable may point to an official regional HTTPS v3 endpoint. It defaults to `https://api.smtp2go.com/v3`. Keep API keys out of source files and commits. The sender address configured for each shared mailbox must be authorized in the SMTP2GO account before a reply can be accepted.

Replies are saved with an idempotency key before the provider request. A successful SMTP2GO API acceptance is recorded against the message. A request that times out or returns an ambiguous result is not automatically re-sent; the agent should inspect the saved thread before attempting another message, to avoid duplicate customer emails.

## Access and assignment

- Agents can see and reply to email threads assigned to them.
- Supervisors and administrators can review the unassigned queue, claim threads themselves or assign threads to active staff.
- Administrators can register shared mailbox addresses and choose automatic or manual assignment.
- Each agent has a separate read receipt for a thread.
- Email attachment downloads are authorized against the thread assignment and allowed only after a clean scan verdict.

Automatic assignment balances the number of open email threads across active staff accounts with a support role. Manual mailboxes leave new messages unassigned for a supervisor or administrator to route.

## Current scope and follow-up work

The Mail page supports mailbox selection, Inbox / Assigned / Unassigned / Closed / Sent folders, search, conversation details, per-agent read state, assignment, customer-facing replies and new outbound compose. Compose sends through the selected shared mailbox, supports multiple To and Cc recipients, creates an assigned outbound conversation and records the sending staff principal. The Sent folder is private to the staff member who sent each message. Historical outbound messages created before migration 0066 remain unattributed because the old records did not reliably store the actual sender; they are not guessed from the thread assignee. The UI refreshes the list periodically and when the tab becomes active.

New outbound sends validate recipients on the server, store the message and its sender before calling SMTP2GO, and use a client idempotency key. A provider-accepted retry returns the original message without sending a second email. Failed or ambiguous attempts remain recorded and should be checked in Assigned before another message is created. The initial compose form supports text bodies only; outbound attachments and persistent drafts remain separate work.

The following are not included in this increment:
- sending attachments from agent replies;
- Starred, Snoozed, Drafts, labels and Gmail-style user-managed filters;
- SMTP2GO delivery-event webhooks for final delivered/bounced status;
- internal Team direct-message and group-space persistence.

These do not affect the separate customer support ticket and live-chat workflows.
