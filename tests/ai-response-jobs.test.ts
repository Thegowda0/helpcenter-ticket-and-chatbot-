import { afterEach, describe, expect, it } from "vitest";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { appendSupportMessage } from "../src/support/messages";
import { blockAiResponseJob, claimAiResponseJob, retryAiResponseJob } from "../src/support/ai-response-jobs";
import { SQLiteD1 } from "./sqlite-d1";

describe("AI response job leases and retry lifecycle", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup() {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await database.prepare(`INSERT INTO support_principals
      (principal_id,principal_type,status,created_at,updated_at)
      VALUES ('customer-1','customer','active',?,?)`).bind(at, at).run();
    await database.prepare(`INSERT INTO support_conversations
      (conversation_id,principal_id,conversation_type,status,title,last_committed_sequence,message_count,created_at,updated_at)
      VALUES ('ai-1','customer-1','ai','active','Help',0,0,?,?)`).bind(at, at).run();
    await appendSupportMessage(db, {
      conversationId: "ai-1", senderPrincipalId: "customer-1", senderType: "customer",
      content: "Where is my order?", clientMessageId: "ai-customer-message-01", createdAt: at,
    });
    const job = await database.prepare("SELECT job_id AS jobId FROM support_ai_response_jobs").first<{jobId:string}>();
    return { db, at, jobId: job!.jobId };
  }

  it("claims one job and prevents a second worker from taking its active lease", async () => {
    const { db, at } = await setup();
    const first = await claimAiResponseJob(db, { now: at, leaseSeconds: 60 });
    expect(first).toMatchObject({ jobId: expect.any(String), attempts: 1 });
    expect(await claimAiResponseJob(db, { now: at })).toBeNull();
    const recovered = await claimAiResponseJob(db, { now: "2026-12-05T12:02:00.000Z" });
    expect(recovered).toMatchObject({ jobId: first!.jobId, attempts: 2 });
    expect(recovered!.leaseToken).not.toBe(first!.leaseToken);
  });

  it("releases a failed attempt with exponential backoff and rejects a stale lease", async () => {
    const { db, at, jobId } = await setup();
    const claim = await claimAiResponseJob(db, { now: at });
    expect(await retryAiResponseJob(db, jobId, "wrong-lease", "timeout", { now: at })).toBe("lease_lost");
    expect(await retryAiResponseJob(db, jobId, claim!.leaseToken, "timeout", { now: at })).toBe("retry");
    const row = await database!.prepare("SELECT status, available_at, last_error_code FROM support_ai_response_jobs WHERE job_id=?")
      .bind(jobId).first<{status:string;available_at:string;last_error_code:string}>();
    expect(row).toEqual({ status: "pending", available_at: "2026-12-05T12:00:15.000Z", last_error_code: "timeout" });
  });

  it("dead-letters after the configured maximum attempts and can block without provider config", async () => {
    const { db, at, jobId } = await setup();
    const first = await claimAiResponseJob(db, { now: at });
    expect(await retryAiResponseJob(db, jobId, first!.leaseToken, "timeout", { now: at, maxAttempts: 1 })).toBe("failed");
    const row = await database!.prepare("SELECT status FROM support_ai_response_jobs WHERE job_id=?").bind(jobId).first<{status:string}>();
    expect(row?.status).toBe("failed");

    await database!.prepare("UPDATE support_ai_response_jobs SET status='pending', attempts=0, available_at=? WHERE job_id=?").bind(at, jobId).run();
    const second = await claimAiResponseJob(db, { now: at });
    expect(await blockAiResponseJob(db, jobId, second!.leaseToken, at)).toBe(true);
    const blocked = await database!.prepare("SELECT status, last_error_code FROM support_ai_response_jobs WHERE job_id=?").bind(jobId).first<{status:string;last_error_code:string}>();
    expect(blocked).toEqual({ status: "blocked", last_error_code: "provider_not_configured" });
  });

  it("reports operational states without exposing message content and audits manual retries", async () => {
    const { db, at, jobId } = await setup();
    const claim = await claimAiResponseJob(db, { now: at, maxAttempts: 1 });
    await retryAiResponseJob(db, jobId, claim!.leaseToken, "provider_unavailable", { now: at, maxAttempts: 1 });
    const { getAiResponseJobSummary, retryAiResponseJobManually } = await import("../src/support/ai-response-jobs");
    const summary = await getAiResponseJobSummary(db);
    expect(summary.counts.failed).toBe(1);
    expect(summary.attentionRequired[0]).toMatchObject({ jobId, status: "failed", lastErrorCode: "provider_unavailable" });
    expect(JSON.stringify(summary)).not.toContain("Where is my order?");
    await expect(retryAiResponseJobManually(db, { jobId: "missing-job", actorPrincipalId: "customer-1", now: at }))
      .rejects.toMatchObject({ status: 404, code: "ai_job_not_found" });
    await expect(retryAiResponseJobManually(db, { jobId, actorPrincipalId: "customer-1", now: at }))
      .resolves.toEqual({ jobId, status: "pending", retriedAt: at });
    const audit = await database!.prepare("SELECT action, target_id FROM support_audit_events WHERE target_type='ai_response_job'")
      .first<{action:string;target_id:string}>();
    expect(audit).toEqual({ action: "ai_response_job.manually_retried", target_id: jobId });
    await expect(retryAiResponseJobManually(db, { jobId, actorPrincipalId: "customer-1", now: at }))
      .rejects.toMatchObject({ status: 409, code: "ai_job_not_retryable" });
  });

});
