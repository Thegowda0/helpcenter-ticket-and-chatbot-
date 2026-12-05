import type { Env } from "../env";

/**
 * Private service-binding contract. The private scanner Worker forwards to
 * the operator-hosted ClamAV gateway and echoes the verified SHA-256 digest.
 * Any timeout, non-2xx, malformed response, or digest mismatch fails closed.
 */
export async function scanPendingSupportAttachments(env: Env, limit = 10) {
  if (!env.DB || !env.SUPPORT_ATTACHMENTS || !env.ATTACHMENT_SCANNER) {
    return { examined: 0, clean: 0, rejected: 0, failed: 0, scannerConfigured: false };
  }
  const rows = await env.DB.prepare(
    `SELECT attachment_id AS attachmentId, object_key AS objectKey,
            sha256_hex AS sha256, content_type AS contentType, byte_size AS byteSize
       FROM support_attachments
      WHERE scan_status = 'pending' AND status IN ('staged', 'attached')
      ORDER BY created_at ASC LIMIT ?`,
  ).bind(Math.max(1, Math.min(25, limit))).all<{
    attachmentId: string; objectKey: string; sha256: string; contentType: string; byteSize: number;
  }>();
  if (!rows.success) throw new Error("attachment_scan_queue_unavailable");
  const result = { examined: rows.results.length, clean: 0, rejected: 0, failed: 0, scannerConfigured: true };
  for (const row of rows.results) {
    try {
      const object = await env.SUPPORT_ATTACHMENTS.get(row.objectKey);
      if (!object) throw new Error("attachment_object_missing");
      const bytes = await object.arrayBuffer();
      if (bytes.byteLength !== row.byteSize) throw new Error("attachment_size_mismatch");
      const response = await env.ATTACHMENT_SCANNER.fetch("https://attachment-scanner.internal/v1/scan", {
        method: "POST",
        headers: {
          "Content-Type": row.contentType,
          "X-Attachment-Id": row.attachmentId,
          "X-Content-SHA256": row.sha256,
          "X-Content-Length": String(row.byteSize),
        },
        body: bytes,
        signal: AbortSignal.timeout(65_000),
      });
      if (!response.ok) throw new Error("attachment_scanner_unavailable");
      const payload = await response.json() as { verdict?: unknown; sha256?: unknown };
      if ((payload.verdict !== "clean" && payload.verdict !== "rejected") || payload.sha256 !== row.sha256) {
        throw new Error("attachment_scanner_invalid_verdict");
      }
      const verdict = payload.verdict;
      const update = await env.DB.prepare(
        `UPDATE support_attachments SET scan_status = ?
          WHERE attachment_id = ? AND scan_status = 'pending' AND status IN ('staged', 'attached')`,
      ).bind(verdict, row.attachmentId).run();
      if (!update.success) throw new Error("attachment_scan_result_persist_failed");
      if (update.meta.changes > 0) {
        if (verdict === "clean") result.clean++;
        else result.rejected++;
      }
    } catch {
      // Keep pending so a transient scanner failure can be retried on the next cron tick.
      result.failed++;
    }
  }
  return result;
}
