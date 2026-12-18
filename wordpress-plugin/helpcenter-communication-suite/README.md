# HelpCenter Communication Suite

Standalone WordPress plugin foundation for customer email operations and internal team communication.

## Scope

- Own email inbox, thread, message, team, routing and audit tables using the `hccs_` prefix.
- Keep existing HelpCenter/HCK ticket and live-chat tables untouched.
- Support team-specific inbox routing and shared agent pools.
- Preserve the receiving company address as the outbound sender identity.
- Treat `noreply` addresses as sending-only; inbound handling and customer replies must be disabled.
- Use Cloudflare Workers/D1/R2/Queues for the isolated email service and SMTP2GO for outbound delivery, subject to sender/domain verification.

## Installation

Upload this directory as a WordPress plugin and activate **HelpCenter Communication Suite**. Activation creates only the plugin-owned tables and role. It does not create Cloudflare resources, modify DNS/MX records, send email, or alter existing HelpCenter data.

## Current implementation status (0.1.0)

Implemented:
- Plugin bootstrap and activation lifecycle.
- Namespaced table prefix and initial schema for inboxes, teams, team membership, routes, email threads, messages and audit events.
- Dedicated admin menu and initial dashboard.
- Integration endpoint setting.
- Read-only health and admin summary REST endpoints.

Not yet implemented:
- Inbox/team CRUD screens and APIs.
- Cloudflare provisioning and Worker deployment.
- Inbound MIME processing and attachment quarantine.
- SMTP2GO outbound delivery and reply threading.
- Automatic round-robin assignment and concurrency protection.
- Agent mailbox UI, internal chat, notifications and HCK linking.

## Safety

Do not change MX records until the existing mail provider and DNS configuration have been inventoried. Do not store API tokens in WordPress options. Future Cloudflare credentials must be provisioned through a server-side secret flow and must never be sent to browser JavaScript.
