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
