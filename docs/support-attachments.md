# Support attachments

Customer and agent human-conversation attachments are stored in a private Cloudflare R2 bucket. The Worker binding name must be `SUPPORT_ATTACHMENTS`; do not expose the bucket publicly or generate permanent public URLs. Configure the bucket binding in the target Worker environment before enabling the feature.

## Upload policy

- Maximum five attachments per message, 10 MB per file.
- Accepted formats: PDF, JPEG, PNG, GIF, WebP and UTF-8 plain text.
- The Worker checks MIME type against file signatures, sanitizes filenames, calculates SHA-256, and generates opaque object keys.
- Uploads are initially staged for 24 hours. A scheduled cleanup removes expired staged R2 objects.
- A message links staged attachments to its message record; the transcript returns attachment metadata.
- Downloads require an authenticated customer/active participant or an assigned/elevated agent. Internal-note attachments are not downloadable by customers.
- Downloads stream through the Worker with `private, no-store`, attachment disposition and `X-Content-Type-Options: nosniff`.

The current validation is a file-format and signature check, **not antivirus scanning**. Do not represent it as malware scanning. If malware scanning is required before production use, integrate a scanner and hold files in a pending state until it returns a clean verdict.

## Staging setup

Create a private R2 bucket in the intended Cloudflare account and bind it to the Worker as `SUPPORT_ATTACHMENTS`. Verify upload, message linking, authorized download, cross-customer denial, internal-note denial, and expired-stage cleanup in staging. No production bucket or deployment is created by this code change.
