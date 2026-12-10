# Support attachments

Customer and agent human-conversation attachments are stored in a private Cloudflare R2 bucket. The Worker binding name must be `SUPPORT_ATTACHMENTS`; do not expose the bucket publicly or generate permanent public URLs.


## Contact form attachments

The public Contact form accepts one optional file per inquiry, matching the legacy HelpCenter form: JPEG/JPG, PNG or PDF, up to 5 MB. The browser first requests a short-lived upload session; only a SHA-256-bound `clean` verdict from the private scanner permits the file to be stored in R2. Upload tokens are stored as hashes in D1, are one-use, and expire after one hour. Unsubmitted staged files are removed by the scheduled cleanup. The public API never returns an object URL. Files are linked to the inquiry and downloaded only through the admin-authenticated Contact inbox route.

The API Worker needs both the `SUPPORT_ATTACHMENTS` R2 binding and the `ATTACHMENT_SCANNER` service binding. The service binding points to the private `helpcenter-attachment-scanner` Worker configured by `wrangler.attachment-scanner.toml`. Deploy and configure that Worker (including its HTTPS ClamAV gateway URL and bearer-token secret) before enabling Contact file uploads. Missing scanner/storage configuration intentionally returns an unavailable response; it does not accept an unchecked file.

## Upload and quarantine policy

- Maximum five attachments per message, 10 MB per file.
- Accepted formats: PDF, JPEG, PNG, GIF, WebP and UTF-8 plain text.
- The Worker checks MIME type against file signatures, sanitizes filenames, calculates SHA-256, and generates opaque object keys.
- Uploads are initially staged for 24 hours. A scheduled cleanup removes expired staged R2 objects.
- A message links staged attachments to its message record; the transcript returns attachment metadata.
- Downloads require an authenticated customer/active participant or an assigned/elevated agent. Internal-note attachments are not downloadable by customers.
- Downloads stream through the Worker with `private, no-store`, attachment disposition and `X-Content-Type-Options: nosniff`.
- All new objects remain quarantined (`scan_status=pending`) until the private scanner returns an explicit clean verdict. Missing scanner configuration, timeouts, malformed responses and scanner errors do not release files.

## Scanner topology

The API Worker calls a separate Cloudflare Worker through the private `ATTACHMENT_SCANNER` service binding. The scanner Worker has no public route and forwards only validated bytes to the operator-hosted ClamAV gateway over HTTPS. It verifies the supplied SHA-256 before forwarding and requires the gateway to return the same hash with an explicit `clean` or `rejected` verdict.

The self-hosted gateway in `services/clamav-gateway` speaks ClamAV's `INSTREAM` protocol. ClamAV runs as a separate container; the gateway is bound to loopback by default and requires a bearer token. Keep the gateway private behind a firewall or authenticated HTTPS reverse proxy. Do not expose port 3310 or the gateway publicly.

### Self-hosted gateway deployment

1. On the scanner host, create a strong random token and provide it as `SCANNER_GATEWAY_TOKEN` to Compose through the deployment environment (never commit it).
2. Run `docker compose -f services/clamav-gateway/compose.yaml up -d --build` from the repository root (or run Compose with `services/clamav-gateway` as its project directory).
3. Publish the gateway only through a private HTTPS endpoint reachable by the scanner Worker. Configure that HTTPS URL as `CLAMAV_GATEWAY_URL` and set the same token as the scanner Worker's `CLAMAV_GATEWAY_TOKEN` secret.
4. Deploy the scanner Worker with `wrangler deploy --config wrangler.attachment-scanner.toml`; do not add a public route or enable workers.dev.
5. Bind it to the API Worker as `ATTACHMENT_SCANNER` in the selected Cloudflare environment. Configure the API Worker R2 and D1 bindings separately.
6. Confirm a known-clean file is released and the standard EICAR antivirus test file is rejected in a non-production environment. Also verify scanner outage, invalid response, hash mismatch and timeout all leave the attachment pending.

The container image versions and scanner topology must be reviewed and pinned to approved digests before production deployment. No credentials, public route, Cloudflare resource, or production deployment is created by this repository change.


## Operational readiness

The D1 migration registry includes `0027_attachment_scan_leases`, `0028_attachment_scan_retry_control` and `0029_attachment_scan_events`; apply all three to staging before enabling the scanner. The API Worker must also have the private `ATTACHMENT_SCANNER` service binding configured. When the binding is absent, the scheduled worker emits `support_attachments.scanner_not_configured` and leaves every file quarantined. This is a fail-closed state, not a functioning malware-scanning deployment.

## Scanner retry control

Transient storage, scanner and gateway failures keep the attachment quarantined and record a sanitized error code. The API Worker schedules retries with exponential backoff starting at 30 seconds, doubling per failed attempt and capped at 30 minutes. Successful scans clear the retry timestamp and last error. The scan-attempt count is retained for operational diagnostics; retry scheduling does not make a pending or rejected attachment downloadable.

## Attachment scan operations API

Supervisor and administrator sessions can read `GET /v1/admin/attachment-scans?limit=25` for aggregate queue counts, oldest pending time and recent retry diagnostics. They can request `POST /v1/admin/attachments/{attachmentId}/rescan` for a failed or rejected file. The rescan action is audited and resets it to pending; it does not override the scanner verdict or enable downloads. An attachment already being scanned or already queued cannot be redundantly requeued.

The scan diagnostics endpoint also returns `scannerConfigured`, which indicates only whether the API Worker's private service binding exists. It is not a scanner health check: actual scanner/gateway availability is established by successful scan results and failure telemetry. The admin console labels a missing binding as a quarantine-enforced state and does not infer that the scanner is healthy from binding presence.

## Immutable attachment scan history

Migration `0029_attachment_scan_events` stores one event for each completed or failed scan attempt, including the attempt number, clean/rejected/failed outcome, sanitized error code and verified object digest for clean/rejected results. It does not store file bytes or R2 object keys. The admin diagnostics API combines these immutable scan events with the existing audit entry for manual requeues, and the console displays the unified timeline. Scanner events are committed atomically with the attachment state transition and lease release.

## End-to-end scanner verification

CI runs `services/attachment-scanner/integration.test.mjs` against the actual ClamAV service container. The test uploads one benign text file and the standard EICAR test signature into an in-memory R2/D1 fixture, routes them through the real private scanner Worker handler and authenticated gateway, verifies clean and rejected D1 scan events, and asserts that only the clean attachment can be downloaded. The test's HTTPS gateway hostname is mapped to a local ephemeral HTTP listener only inside the test process; production configuration still requires HTTPS.
