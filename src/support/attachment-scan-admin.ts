import { HttpError } from "../http/errors";

interface AttachmentScanSummaryOptions {
  now?: Date;
  limit?: number;
}

/** Supervisor/admin view of quarantine backlog and scan failures; never returns object keys or file bytes. */
export async function getSupportAttachmentScanSummary(
  database: D1Database,
  options: AttachmentScanSummaryOptions = {},
) {
  const now = (options.now ?? new Date()).toISOString();
  const limit = options.limit ?? 25;
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new HttpError(400, "invalid_attachment_scan_page_size", "Attachment scan diagnostics limit must be between 1 and 50.");
  }

  const [counts, oldest, failures, history] = await Promise.all([
    database.prepare(`SELECT
      COALESCE(SUM(CASE WHEN scan_status='pending' AND status IN ('staged','attached') THEN 1 ELSE 0 END),0) AS pending,
      COALESCE(SUM(CASE WHEN scan_status='pending' AND status IN ('staged','attached') AND (scan_next_attempt_at IS NULL OR scan_next_attempt_at<=?) THEN 1 ELSE 0 END),0) AS pendingDue,
      COALESCE(SUM(CASE WHEN scan_status='pending' AND status IN ('staged','attached') AND scan_next_attempt_at>? THEN 1 ELSE 0 END),0) AS pendingBackoff,
      COALESCE(SUM(CASE WHEN scan_status='clean' THEN 1 ELSE 0 END),0) AS clean,
      COALESCE(SUM(CASE WHEN scan_status='rejected' THEN 1 ELSE 0 END),0) AS rejected,
      COALESCE(SUM(CASE WHEN scan_status='error' THEN 1 ELSE 0 END),0) AS error,
      COUNT(*) AS total
      FROM support_attachments`).bind(now, now).first<Record<string, number>>(),
    database.prepare("SELECT MIN(created_at) AS oldestPendingAt FROM support_attachments WHERE scan_status='pending' AND status IN ('staged','attached')").first<{ oldestPendingAt: string | null }>(),
    database.prepare(`SELECT attachment_id AS attachmentId, original_filename AS fileName,
      scan_status AS scanStatus, scan_attempts AS scanAttempts, scan_last_error AS lastError,
      scan_next_attempt_at AS nextAttemptAt, created_at AS createdAt
      FROM support_attachments
      WHERE status IN ('staged','attached')
        AND (scan_status='rejected' OR (scan_status='pending' AND scan_attempts>0))
      ORDER BY created_at ASC, attachment_id ASC LIMIT ?`).bind(limit).all(),
    database.prepare(`SELECT * FROM (
        SELECT a.attachment_id AS attachmentId,a.original_filename AS fileName,
          e.outcome AS outcome,e.attempt_number AS attemptNumber,e.error_code AS errorCode,
          e.created_at AS createdAt,NULL AS actorPrincipalId
        FROM support_attachment_scan_events e
        JOIN support_attachments a ON a.attachment_id=e.attachment_id
        UNION ALL
        SELECT a.attachment_id AS attachmentId,a.original_filename AS fileName,
          'requeued' AS outcome,NULL AS attemptNumber,NULL AS errorCode,
          h.created_at AS createdAt,h.actor_principal_id AS actorPrincipalId
        FROM support_audit_events h
        JOIN support_attachments a ON a.attachment_id=h.target_id
        WHERE h.target_type='support_attachment' AND h.action='attachment.scan_requeued'
      ) ORDER BY createdAt DESC,attachmentId ASC LIMIT ?`).bind(limit).all(),
  ]);

  if (!counts || !oldest || !failures.success || !history.success) {
    throw new HttpError(503, "attachment_scan_metrics_unavailable", "Attachment scan metrics could not be loaded.");
  }
  return {
    counts,
    oldestPendingAt: oldest.oldestPendingAt ?? null,
    recentFailures: failures.results,
    recentEvents: history.results,
  };
}

/** Requeues a failed or rejected file only after an elevated operator action; it remains quarantined. */
export async function rescanSupportAttachment(
  database: D1Database,
  input: { attachmentId: string; actorPrincipalId: string; now?: Date },
) {
  const now = (input.now ?? new Date()).toISOString();
  const current = await database.prepare(
    "SELECT status,scan_status AS scanStatus,scan_attempts AS scanAttempts,scan_next_attempt_at AS nextAttemptAt,scan_last_error AS lastError FROM support_attachments WHERE attachment_id=? LIMIT 1",
  ).bind(input.attachmentId).first<{
    status: string; scanStatus: string; scanAttempts: number; nextAttemptAt: string | null; lastError: string | null;
  }>();
  if (!current) throw new HttpError(404, "attachment_not_found", "The attachment was not found.");
  if (!["staged", "attached"].includes(current.status) || !["pending", "rejected"].includes(current.scanStatus)) {
    throw new HttpError(409, "attachment_not_rescanable", "Only pending or rejected attachments still in storage can be scanned again.");
  }
  if (current.scanStatus === "pending" && current.scanAttempts === 0 && !current.nextAttemptAt && !current.lastError) {
    throw new HttpError(409, "attachment_scan_already_queued", "This attachment is already queued for scanning.");
  }

  const activeLease = await database.prepare(
    "SELECT attachment_id FROM support_attachment_scan_leases WHERE attachment_id=? AND lease_expires_at>? LIMIT 1",
  ).bind(input.attachmentId, now).first();
  if (activeLease) throw new HttpError(409, "attachment_scan_in_progress", "This attachment is currently being scanned.");

  const auditId = crypto.randomUUID();
  const details = JSON.stringify({ previousScanStatus: current.scanStatus, previousAttempts: current.scanAttempts, requestedAt: now });
  const results = await database.batch([
    database.prepare(`UPDATE support_attachments
      SET scan_status='pending',scan_attempts=0,scan_next_attempt_at=NULL,scan_last_error=NULL
      WHERE attachment_id=? AND status IN ('staged','attached') AND scan_status IN ('pending','rejected')
        AND (scan_status='rejected' OR scan_attempts>0 OR scan_next_attempt_at IS NOT NULL OR scan_last_error IS NOT NULL)
        AND NOT EXISTS (SELECT 1 FROM support_attachment_scan_leases WHERE attachment_id=? AND lease_expires_at>?)`)
      .bind(input.attachmentId,input.attachmentId,now),
    database.prepare(`INSERT INTO support_audit_events
      (audit_event_id,actor_principal_id,target_type,target_id,action,details_json,created_at)
      SELECT ?,?,'support_attachment',?,'attachment.scan_requeued',?,?
      WHERE changes()=1
        AND EXISTS (SELECT 1 FROM support_attachments
          WHERE attachment_id=? AND status IN ('staged','attached') AND scan_status='pending'
            AND scan_attempts=0 AND scan_next_attempt_at IS NULL AND scan_last_error IS NULL)
        AND NOT EXISTS (SELECT 1 FROM support_attachment_scan_leases WHERE attachment_id=? AND lease_expires_at>?)`)
      .bind(auditId,input.actorPrincipalId,input.attachmentId,details,now,input.attachmentId,input.attachmentId,now),
  ]);
  if (results.some((result) => !result.success)) {
    throw new HttpError(503, "attachment_scan_requeue_failed", "The attachment could not be queued for another security scan.");
  }
  if (results[0].meta.changes !== 1) {
    throw new HttpError(409, "attachment_scan_state_changed", "The attachment scan state changed. Refresh and try again.");
  }
  return { attachmentId: input.attachmentId, scanStatus: "pending", queuedAt: now };
}
