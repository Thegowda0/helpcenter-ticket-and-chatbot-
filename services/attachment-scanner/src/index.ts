interface Env {
  /** HTTPS URL of the operator-hosted ClamAV gateway; no request-controlled URLs are accepted. */
  CLAMAV_GATEWAY_URL: string;
  /** Secret shared only with the private gateway. */
  SCANNER_GATEWAY_TOKEN: string;
}

const MAX_BYTES = 10 * 1024 * 1024;
const HASH_RE = /^[a-f0-9]{64}$/i;
const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const SUPPORTED_CONTENT_TYPES = new Set([
  "application/pdf",
  "image/jpeg",
  "image/png",
  "image/gif",
  "image/webp",
  "application/zip",
  "application/msword",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  "text/plain",
]);

function json(status: number, value: Record<string, unknown>): Response {
  return Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
}

async function sha256(bytes: ArrayBuffer): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

export async function handleScannerRequest(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  if (request.method !== "POST" || url.pathname !== "/v1/scan" || url.search) {
    return json(404, { error: "not_found" });
  }

  const attachmentId = request.headers.get("X-Attachment-Id") ?? "";
  const expectedHash = request.headers.get("X-Content-SHA256") ?? "";
  const declaredLength = Number(request.headers.get("X-Content-Length"));
  const contentType = request.headers.get("Content-Type") ?? "";
  if (!ID_RE.test(attachmentId) || !HASH_RE.test(expectedHash) ||
      !Number.isSafeInteger(declaredLength) || declaredLength < 1 || declaredLength > MAX_BYTES ||
      !SUPPORTED_CONTENT_TYPES.has(contentType)) {
    return json(400, { error: "invalid_scan_request" });
  }

  let bytes: ArrayBuffer;
  try {
    bytes = await request.arrayBuffer();
  } catch {
    return json(400, { error: "invalid_scan_body" });
  }
  if (bytes.byteLength !== declaredLength) return json(400, { error: "content_length_mismatch" });
  const actualHash = await sha256(bytes);
  if (actualHash !== expectedHash.toLowerCase()) return json(400, { error: "content_hash_mismatch" });

  let gatewayUrl: URL;
  try {
    gatewayUrl = new URL(env.CLAMAV_GATEWAY_URL);
  } catch {
    return json(503, { error: "scanner_not_configured" });
  }
  if (gatewayUrl.protocol !== "https:" || !env.SCANNER_GATEWAY_TOKEN) {
    return json(503, { error: "scanner_not_configured" });
  }
  gatewayUrl.pathname = "/v1/scan";
  gatewayUrl.search = "";
  gatewayUrl.hash = "";

  try {
    const gatewayResponse = await fetch(gatewayUrl, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${env.SCANNER_GATEWAY_TOKEN}`,
        "Content-Type": contentType,
        "X-Content-SHA256": actualHash,
      },
      body: bytes,
      signal: AbortSignal.timeout(60_000),
    });
    if (!gatewayResponse.ok) return json(503, { error: "scanner_unavailable" });
    const result = await gatewayResponse.json() as { verdict?: unknown; sha256?: unknown };
    if ((result.verdict !== "clean" && result.verdict !== "rejected") || result.sha256 !== actualHash) {
      return json(503, { error: "scanner_invalid_response" });
    }
    return json(200, { verdict: result.verdict, sha256: actualHash });
  } catch {
    return json(503, { error: "scanner_unavailable" });
  }
}

export default {
  fetch(request: Request, env: Env): Promise<Response> {
    return handleScannerRequest(request, env);
  },
} satisfies ExportedHandler<Env>;
