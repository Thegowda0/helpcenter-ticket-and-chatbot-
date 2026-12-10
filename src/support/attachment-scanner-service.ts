import type { Env } from "../env";

interface ScannerServiceEnv {
  CLAMAV_GATEWAY_URL?: string;
  CLAMAV_GATEWAY_TOKEN?: string;
}

const MAX_BYTES = 10 * 1024 * 1024;
const SHA256_RE = /^[a-f0-9]{64}$/i;

function json(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" } });
}

/** Private service-binding worker. It has no public route; only the API worker should bind to it. */
export default {
  async fetch(request: Request, env: Env & ScannerServiceEnv): Promise<Response> {
    if (request.method !== "POST" || new URL(request.url).pathname !== "/v1/scan") return json({ error: "not_found" }, 404);
    const gateway = env.CLAMAV_GATEWAY_URL;
    const token = env.CLAMAV_GATEWAY_TOKEN;
    if (!gateway || !token) return json({ error: "scanner_not_configured" }, 503);

    let target: URL;
    try {
      target = new URL(gateway);
      if (target.protocol !== "https:" || target.username || target.password || target.search || target.hash) throw new Error("invalid_gateway_url");
    } catch {
      return json({ error: "scanner_not_configured" }, 503);
    }

    const lengthHeader = request.headers.get("X-Content-Length");
    const sha256 = request.headers.get("X-Content-SHA256");
    const attachmentId = request.headers.get("X-Attachment-Id");
    const contentType = request.headers.get("Content-Type") ?? "application/octet-stream";
    const length = Number(lengthHeader);
    if (!Number.isSafeInteger(length) || length < 1 || length > MAX_BYTES || !SHA256_RE.test(sha256 ?? "") ||
        !attachmentId || attachmentId.length > 128 || !/^[a-zA-Z0-9_-]+$/.test(attachmentId)) {
      return json({ error: "invalid_scan_request" }, 400);
    }

    let bytes: ArrayBuffer;
    try { bytes = await request.arrayBuffer(); } catch { return json({ error: "invalid_scan_body" }, 400); }
    if (bytes.byteLength !== length) return json({ error: "content_length_mismatch" }, 400);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    const actualHash = [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
    if (actualHash !== (sha256 ?? "").toLowerCase()) return json({ error: "content_hash_mismatch" }, 400);

    try {
      const response = await fetch(target.toString(), {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${token}`,
          "Content-Type": contentType,
          "Content-Length": String(length),
          "X-Content-SHA256": actualHash,
          "X-Attachment-Id": attachmentId,
        },
        body: bytes,
        signal: AbortSignal.timeout(65_000),
      });
      if (!response.ok) return json({ error: "scanner_unavailable" }, 503);
      const result = await response.json() as { verdict?: unknown; sha256?: unknown };
      if ((result.verdict !== "clean" && result.verdict !== "rejected") || result.sha256 !== actualHash) {
        return json({ error: "invalid_scanner_response" }, 502);
      }
      return json({ verdict: result.verdict, sha256: actualHash });
    } catch {
      return json({ error: "scanner_unavailable" }, 503);
    }
  },
};
