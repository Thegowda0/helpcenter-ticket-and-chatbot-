# Private attachment-scanner Worker

This Worker is the private adapter between the support API's Cloudflare service binding and the self-hosted ClamAV HTTP gateway in `../clamav-gateway`.

## Trust boundaries

- The support API calls this Worker using a Cloudflare service binding; it has no public route.
- The adapter accepts only `POST /v1/scan`, bounded file sizes (10 MiB), supported MIME types, attachment IDs, and SHA-256 metadata.
- It recomputes SHA-256 before forwarding the bytes.
- The gateway URL is operator-configured, must use HTTPS, and is never accepted from a request.
- The gateway token is a Worker secret and is never returned to the caller.
- Only a matching `clean` or `rejected` verdict and matching digest are returned. Every other outcome is a 503, leaving the D1 attachment in quarantine.

## Deployment configuration (not executed)

1. Deploy the self-hosted ClamAV gateway on operator-controlled infrastructure with TLS termination and network access restricted to the Cloudflare scanner Worker egress path or a Cloudflare Tunnel.
2. Set `CLAMAV_GATEWAY_URL` as a Worker variable and `SCANNER_GATEWAY_TOKEN` as a secret. Use the same high-entropy token as the gateway's `SCANNER_GATEWAY_TOKEN`.
3. Deploy this Worker without a route.
4. Add a service binding to the main support Worker:

```toml
[[services]]
binding = "ATTACHMENT_SCANNER"
service = "helpcenter-attachment-scanner"
```

5. Add the `ATTACHMENT_SCANNER` service binding to the main Worker environment interface and run the staging malware test set before enabling customer uploads.

Do not expose the gateway directly to the public internet. Do not set the main Worker binding or deploy until the gateway endpoint, TLS, token, and staging environment are ready.
