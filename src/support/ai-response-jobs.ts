import { HttpError } from "../http/errors";

export interface AiResponseJob {
  jobId: string;
  conversationId: string;
  triggerMessageId: string;
  attempts: number;
  leaseToken: string;
  leaseExpiresAt: string;
}

export interface ClaimAiResponseJobOptions {
  now?: string;
  leaseSeconds?: number;
  maxAttempts?: number;
}

/** Atomically claims one due job. Expired leases are eligible for recovery. */
export async function claimAiResponseJob(
  database: D1Database,
  options: ClaimAiResponseJobOptions = {},
): Promise<AiResponseJob | null> {
  const now = options.now ?? new Date().toISOString();
  const leaseSeconds = Math.max(30, Math.min(900, Math.floor(options.leaseSeconds ?? 120)));
  const maxAttempts = Math.max(1, Math.min(20, Math.floor(options.maxAttempts ?? 6)));
  const leaseToken = crypto.randomUUID();
  const expiresAt = new Date(Date.parse(now) + leaseSeconds * 1000).toISOString();

  // The candidate selection and conditional update are one SQLite statement,
  // so two consumers cannot both own the same lease.
  const update = await database.prepare(`
    UPDATE support_ai_response_jobs
       SET status = 'processing', attempts = attempts + 1,
           lease_token = ?, lease_expires_at = ?, updated_at = ?
     WHERE job_id = (
       SELECT job_id FROM support_ai_response_jobs
        WHERE attempts < ?
          AND ((status = 'pending' AND available_at <= ?)
            OR (status = 'processing' AND lease_expires_at <= ?))
        ORDER BY available_at ASC, created_at ASC, job_id ASC
        LIMIT 1
     )
       AND attempts < ?
       AND ((status = 'pending' AND available_at <= ?)
         OR (status = 'processing' AND lease_expires_at <= ?))
  `).bind(leaseToken, expiresAt, now, maxAttempts, now, now, maxAttempts, now, now).run();
  if (!update.success) throw new Error("ai_job_claim_failed");
  if ((update.meta.changes ?? 0) !== 1) return null;

  const row = await database.prepare(`
    SELECT job_id AS jobId, conversation_id AS conversationId,
           trigger_message_id AS triggerMessageId, attempts,
           lease_token AS leaseToken, lease_expires_at AS leaseExpiresAt
      FROM support_ai_response_jobs
     WHERE lease_token = ? AND status = 'processing'
     LIMIT 1
  `).bind(leaseToken).first<AiResponseJob>();
  return row ?? null;
}

/** Retry with bounded exponential backoff, or dead-letter after max attempts. */
export async function retryAiResponseJob(
  database: D1Database,
  jobId: string,
  leaseToken: string,
  errorCode: string,
  options: { now?: string; maxAttempts?: number; baseDelaySeconds?: number } = {},
): Promise<"retry" | "failed" | "lease_lost"> {
  const now = options.now ?? new Date().toISOString();
  const maxAttempts = Math.max(1, Math.min(20, Math.floor(options.maxAttempts ?? 6)));
  const baseDelay = Math.max(5, Math.min(3600, Math.floor(options.baseDelaySeconds ?? 15)));
  const safeCode = /^[a-z0-9_]{1,64}$/i.test(errorCode) ? errorCode : "provider_error";
  const row = await database.prepare(
    "SELECT attempts FROM support_ai_response_jobs WHERE job_id = ? AND status = 'processing' AND lease_token = ?"
  ).bind(jobId, leaseToken).first<{ attempts: number }>();
  if (!row) return "lease_lost";
  if (row.attempts >= maxAttempts) {
    const result = await database.prepare(`
      UPDATE support_ai_response_jobs
         SET status = 'failed', lease_token = NULL, lease_expires_at = NULL,
             last_error_code = ?, updated_at = ?
       WHERE job_id = ? AND status = 'processing' AND lease_token = ?
    `).bind(safeCode, now, jobId, leaseToken).run();
    return (result.meta.changes ?? 0) === 1 ? "failed" : "lease_lost";
  }
  const delay = Math.min(3600, baseDelay * (2 ** Math.min(row.attempts - 1, 8)));
  const availableAt = new Date(Date.parse(now) + delay * 1000).toISOString();
  const result = await database.prepare(`
    UPDATE support_ai_response_jobs
       SET status = 'pending', available_at = ?, lease_token = NULL,
           lease_expires_at = NULL, last_error_code = ?, updated_at = ?
     WHERE job_id = ? AND status = 'processing' AND lease_token = ?
  `).bind(availableAt, safeCode, now, jobId, leaseToken).run();
  return (result.meta.changes ?? 0) === 1 ? "retry" : "lease_lost";
}

/** Provider-independent pause when AI credentials/model configuration is absent. */
export async function blockAiResponseJob(
  database: D1Database,
  jobId: string,
  leaseToken: string,
  now = new Date().toISOString(),
): Promise<boolean> {
  const result = await database.prepare(`
    UPDATE support_ai_response_jobs
       SET status = 'blocked', lease_token = NULL, lease_expires_at = NULL,
           last_error_code = 'provider_not_configured', updated_at = ?
     WHERE job_id = ? AND status = 'processing' AND lease_token = ?
  `).bind(now, jobId, leaseToken).run();
  return (result.meta.changes ?? 0) === 1;
}


export async function getAiResponseJobSummary(database: D1Database) {
  const [counts, recent] = await Promise.all([
    database.prepare(`SELECT
      SUM(CASE WHEN status = 'pending' THEN 1 ELSE 0 END) AS pending,
      SUM(CASE WHEN status = 'processing' THEN 1 ELSE 0 END) AS processing,
      SUM(CASE WHEN status = 'completed' THEN 1 ELSE 0 END) AS completed,
      SUM(CASE WHEN status = 'failed' THEN 1 ELSE 0 END) AS failed,
      SUM(CASE WHEN status = 'blocked' THEN 1 ELSE 0 END) AS blocked,
      COUNT(*) AS total FROM support_ai_response_jobs`).first<Record<string, number>>(),
    database.prepare(`SELECT job_id AS jobId, conversation_id AS conversationId,
      status, attempts, available_at AS availableAt, last_error_code AS lastErrorCode,
      created_at AS createdAt, updated_at AS updatedAt
      FROM support_ai_response_jobs
      WHERE status IN ('failed', 'blocked', 'processing')
      ORDER BY updated_at DESC LIMIT 50`).all(),
  ]);
  if (!counts || !recent.success) throw new HttpError(503, "ai_job_metrics_unavailable", "AI response job metrics could not be loaded.");
  return { counts, attentionRequired: recent.results };
}

export async function retryAiResponseJobManually(
  database: D1Database,
  input: { jobId: string; actorPrincipalId: string; now?: string },
): Promise<{ jobId: string; status: "pending"; retriedAt: string }> {
  const now = input.now ?? new Date().toISOString();
  const auditId = crypto.randomUUID();
  const results = await database.batch([
    database.prepare(`UPDATE support_ai_response_jobs
      SET status = 'pending', attempts = 0, available_at = ?,
          lease_token = NULL, lease_expires_at = NULL,
          last_error_code = NULL, completed_at = NULL, updated_at = ?
      WHERE job_id = ? AND status IN ('failed', 'blocked')`).bind(now, now, input.jobId),
    database.prepare(`INSERT INTO support_audit_events
      (audit_event_id, actor_principal_id, target_type, target_id, action, details_json, created_at)
      SELECT ?, ?, 'ai_response_job', ?, 'ai_response_job.manually_retried', ?, ?
      WHERE EXISTS (SELECT 1 FROM support_ai_response_jobs WHERE job_id = ? AND status = 'pending')`)
      .bind(auditId, input.actorPrincipalId, input.jobId, JSON.stringify({ retriedAt: now }), now, input.jobId),
  ]);
  if (results.some((result) => !result.success)) throw new HttpError(503, "ai_job_retry_failed", "The AI response job could not be retried.");
  if ((results[0].meta.changes ?? 0) !== 1) {
    const row = await database.prepare("SELECT status FROM support_ai_response_jobs WHERE job_id = ? LIMIT 1")
      .bind(input.jobId).first<{ status: string }>();
    if (!row) throw new HttpError(404, "ai_job_not_found", "The AI response job was not found.");
    throw new HttpError(409, "ai_job_not_retryable", "Only failed or blocked AI response jobs can be retried.");
  }
  return { jobId: input.jobId, status: "pending", retriedAt: now };
}
