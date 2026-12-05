import type { Env } from "../env";

const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const SCAN_LEASE_MS = 2 * 60 * 1000;

/**
 * Claims one attachment across Worker isolates. D1's unique key and conditional
 * UPSERT make the claim atomic; an expired lease can be taken over after a crash.
 */
async function claimScanLease(env: Env, attachmentId: string, now: Date) {
  const leaseToken = crypto.randomUUID();
  const nowIso = now.toISOString();
  const leaseExpiresAt = new Date(now.getTime() + SCAN_LEASE_MS).toISOString();
  const claim = await env.DB!.prepare(
    `INSERT INTO support_attachment_scan_leases
       (attachment_id, lease_token, lease_expires_at, created_at)
     VALUES (?, ?, ?, ?)
     ON CONFLICT(attachment_id) DO UPDATE SET
       lease_token = excluded.lease_token,
       lease_expires_at = excluded.lease_expires_at,
       created_at = excluded.created_at
     WHERE support_attachment_scan_leases.lease_expires_at <= ?
     RETURNING attachment_id AS attachmentId`,
  ).bind(attachmentId, leaseToken, leaseExpiresAt, nowIso, nowIso)
    .first<{ attachmentId: string }>();
  return claim ? leaseToken : null;
}

async function releaseScanLease(env: Env, attachmentId: string, leaseToken: string) {
  try {
    await env.DB!.prepare(
      "DELETE FROM support_attachment_scan_leases WHERE attachment_id = ? AND lease_token = ?",
    ).bind(attachmentId, leaseToken).run();
  } catch {
    // The bounded lease expires on its own if D1 is temporarily unavailable.
  }
}

function toHex(bytes: Uint8Array): string {
  return [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
}

/**
 * Private service-binding contract. The private scanner Worker forwards to
 * the operator-hosted ClamAV gateway and echoes the verified SHA-256 digest.
 * Any timeout, non-2xx, malformed response, or digest mismatch fails closed.
 */
export async function scanPendingSupportAttachments(env: Env, limit = 10, now = new Date()) {
  if (!env.DB || !env.SUPPORT_ATTACHMENTS || !env.ATTACHMENT_SCANNER) {
    return { examined: 0, clean: 0, rejected: 0, failed: 0, scannerConfigured: false };
  }
  const rows = await env.DB.prepare(
    `SELECT attachment_id AS attachmentId, object_key AS objectKey,
            sha256_hex AS sha256, content_type AS contentType, byte_size AS byteSize,
            scan_attempts AS scanAttempts
       FROM support_attachments
      WHERE scan_status = 'pending' AND status IN ('staged', 'attached')
        AND (scan_next_attempt_at IS NULL OR scan_next_attempt_at <= ?)
        AND NOT EXISTS (
          SELECT 1 FROM support_attachment_scan_leases lease
           WHERE lease.attachment_id = support_attachments.attachment_id
             AND lease.lease_expires_at > ?
        )
      ORDER BY created_at ASC LIMIT ?`,
  ).bind(now.toISOString(), now.toISOString(), Math.max(1, Math.min(25, limit))).all<{
    attachmentId: string; objectKey: string; sha256: string; contentType: string; byteSize: number; scanAttempts: number;
  }>();
  if (!rows.success) throw new Error("attachment_scan_queue_unavailable");
  const result = { examined: 0, clean: 0, rejected: 0, failed: 0, scannerConfigured: true };

  for (const row of rows.results) {
    let leaseToken: string | null = null;
    try {
      leaseToken = await claimScanLease(env, row.attachmentId, now);
      if (!leaseToken) continue;
      result.examined++;

      if (!Number.isInteger(row.byteSize) || row.byteSize < 1 || row.byteSize > MAX_ATTACHMENT_BYTES) {
        throw new Error("attachment_size_invalid");
      }
      const object = await env.SUPPORT_ATTACHMENTS.get(row.objectKey);
      if (!object) throw new Error("attachment_object_missing");
      const bytes = await object.arrayBuffer();
      if (bytes.byteLength !== row.byteSize) throw new Error("attachment_size_mismatch");

      // Verify the bytes read from R2, not only the digest stored at upload time.
      const actualDigest = toHex(new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)));
      if (actualDigest !== row.sha256) throw new Error("attachment_digest_mismatch");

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

      // Apply the verdict only while this exact, unexpired lease is still owned.
      // The result update and lease release are committed together in D1.
      const eventAt = new Date().toISOString();
      const scanEventId = crypto.randomUUID();
      const finalized = await env.DB.batch([
        env.DB.prepare(
          `UPDATE support_attachments SET scan_status = ?, scan_attempts = scan_attempts + 1,
                    scan_next_attempt_at = NULL, scan_last_error = NULL
            WHERE attachment_id = ? AND scan_status = 'pending' AND status IN ('staged', 'attached')
              AND EXISTS (
                SELECT 1 FROM support_attachment_scan_leases
                 WHERE attachment_id = ? AND lease_token = ? AND lease_expires_at > ?
              )`,
        ).bind(payload.verdict, row.attachmentId, row.attachmentId, leaseToken, eventAt),
        env.DB.prepare(
          `INSERT INTO support_attachment_scan_events
             (event_id,attachment_id,attempt_number,outcome,error_code,scanner_sha256,created_at)
           SELECT ?,?,?,?,?,?,?
            WHERE EXISTS (
              SELECT 1 FROM support_attachments a
              JOIN support_attachment_scan_leases l ON l.attachment_id=a.attachment_id
              WHERE a.attachment_id=? AND a.scan_status=? AND a.scan_attempts=?
                AND l.lease_token=? AND l.lease_expires_at>?
            )`,
        ).bind(scanEventId,row.attachmentId,row.scanAttempts+1,payload.verdict,null,row.sha256,eventAt,
          row.attachmentId,payload.verdict,row.scanAttempts+1,leaseToken,eventAt),
        env.DB.prepare(
          "DELETE FROM support_attachment_scan_leases WHERE attachment_id = ? AND lease_token = ?",
        ).bind(row.attachmentId, leaseToken),
      ]);
      if (!finalized[0]?.success || !finalized[1]?.success) throw new Error("attachment_scan_result_persist_failed");
      if (finalized[0].meta.changes > 0) {
        if (payload.verdict === "clean") result.clean++;
        else result.rejected++;
      } else {
        result.failed++;
      }
      leaseToken = null;
    } catch (error) {
      // Keep pending, persist bounded exponential backoff, and release only our
      // own lease. A scanner outage must not cause a one-minute retry storm.
      result.failed++;
      if (leaseToken) {
        const attempt = row.scanAttempts + 1;
        const delayMs = Math.min(30 * 60 * 1000, 30_000 * (2 ** Math.min(6, attempt - 1)));
        const retryAt = new Date(now.getTime() + delayMs).toISOString();
        const rawError = error instanceof Error ? error.message : "";
        const errorCode = /^[a-z0-9_]{1,80}$/i.test(rawError) ? rawError : "attachment_scan_failed";
        try {
          const failedAt = new Date().toISOString();
          const scanEventId = crypto.randomUUID();
          const persisted = await env.DB!.batch([
            env.DB!.prepare(
              `UPDATE support_attachments
                  SET scan_attempts = scan_attempts + 1, scan_next_attempt_at = ?, scan_last_error = ?
                WHERE attachment_id = ? AND scan_status = 'pending'
                  AND EXISTS (
                    SELECT 1 FROM support_attachment_scan_leases
                     WHERE attachment_id = ? AND lease_token = ? AND lease_expires_at > ?
                  )`,
            ).bind(retryAt, errorCode, row.attachmentId, row.attachmentId, leaseToken, failedAt),
            env.DB!.prepare(
              `INSERT INTO support_attachment_scan_events
                 (event_id,attachment_id,attempt_number,outcome,error_code,scanner_sha256,created_at)
               SELECT ?,?,?,'failed',?,NULL,?
                WHERE EXISTS (
                  SELECT 1 FROM support_attachments a
                  JOIN support_attachment_scan_leases l ON l.attachment_id=a.attachment_id
                  WHERE a.attachment_id=? AND a.scan_status='pending'
                    AND a.scan_attempts=? AND a.scan_next_attempt_at=? AND a.scan_last_error=?
                    AND l.lease_token=? AND l.lease_expires_at>?
                )`,
            ).bind(scanEventId,row.attachmentId,attempt,errorCode,failedAt,
              row.attachmentId,attempt,retryAt,errorCode,leaseToken,failedAt),
            env.DB!.prepare(
              "DELETE FROM support_attachment_scan_leases WHERE attachment_id = ? AND lease_token = ?",
            ).bind(row.attachmentId, leaseToken),
          ]);
          if (!persisted[0]?.success || !persisted[1]?.success || (persisted[0]?.meta.changes ?? 0) < 1) {
            throw new Error("attachment_scan_retry_state_failed");
          }
        } catch {
          await releaseScanLease(env, row.attachmentId, leaseToken);
        }
      }
    }
  }
  return result;
}
