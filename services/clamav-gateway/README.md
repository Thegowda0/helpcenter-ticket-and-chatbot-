# Self-hosted ClamAV gateway

This service is the operator-controlled malware scanning endpoint called by the private Cloudflare attachment-scanner Worker. It speaks ClamAV's `INSTREAM` protocol over the private Docker network; files are never written to the gateway filesystem.

## Local operation

```sh
export SCANNER_GATEWAY_TOKEN="$(openssl rand -hex 32)"
docker compose -f compose.yaml up -d --build
curl -fsS http://127.0.0.1:8787/healthz
curl -i http://127.0.0.1:8787/readyz
```

- `/healthz` is liveness only.
- `/readyz` performs a ClamAV daemon ping and returns 503 until clamd is ready.
- `/v1/scan` requires bearer authentication, a bounded declared body length, and a matching SHA-256 digest. Scanner errors return 503; they never produce a clean verdict.
- The gateway binds to loopback on the host by default. Do not publish port 8787 directly to the internet.

## Cloudflare connection

Place the gateway behind an authenticated HTTPS ingress or Cloudflare Tunnel on infrastructure you control. Restrict ingress to the scanner Worker path where practical. Configure the scanner Worker with `CLAMAV_GATEWAY_URL` and the same high-entropy `SCANNER_GATEWAY_TOKEN` using Worker secrets. Never commit the token.

Deploy `services/attachment-scanner` without a public route, then add its service binding to the main support Worker only in a staging environment. The production Worker must not receive the binding until staging checks pass and the deployment is approved.

## Malware validation

Use the standard EICAR antivirus test string in a staging-only test to confirm that ClamAV returns `rejected`. Do not use real malware samples. Then verify:
1. a benign fixture returns `clean` with the exact SHA-256;
2. EICAR returns `rejected`;
3. stopping ClamAV makes `/readyz` fail and scan requests return 503;
4. an invalid token, mismatched digest, oversized body, or unsupported content type cannot obtain a clean verdict;
5. the main Worker keeps the attachment quarantined for every timeout or non-verdict response.
