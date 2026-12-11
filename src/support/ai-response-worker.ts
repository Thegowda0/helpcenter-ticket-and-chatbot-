import type { D1Database } from "@cloudflare/workers-types";
import type { Env } from "../env";
import { appendSupportMessage } from "./messages";
import { searchPublishedKnowledge } from "./knowledge-base";
import {
  AiProviderError,
  type AiPromptMessage,
  type AiResponseGenerator,
  createConfiguredAiGenerator,
  isAiProviderConfigured,
} from "./ai-provider";
import {
  blockAiResponseJob,
  claimAiResponseJob,
  retryAiResponseJob,
  type AiResponseJob,
} from "./ai-response-jobs";

interface ContextRow {
  sender_type: string;
  content: string;
}

async function loadAiContext(database: D1Database, conversationId: string): Promise<AiPromptMessage[]> {
  const conversation = await database.prepare(
    "SELECT conversation_type AS type, status FROM support_conversations WHERE conversation_id = ? LIMIT 1",
  ).bind(conversationId).first<{ type: string; status: string }>();
  if (!conversation || conversation.type !== "ai" || conversation.status !== "active") {
    throw new AiProviderError("conversation_not_active");
  }
  const result = await database.prepare(`
    SELECT sender_type, content FROM (
      SELECT sender_type, content, conversation_sequence
        FROM support_messages
       WHERE conversation_id = ? AND visibility = 'public'
         AND message_kind = 'message'
         AND sender_type IN ('customer', 'visitor', 'assistant')
       ORDER BY conversation_sequence DESC
       LIMIT 20
    ) ORDER BY conversation_sequence ASC
  `).bind(conversationId).all<ContextRow>();
  const messages: AiPromptMessage[] = result.results.map((row) => ({
    role: row.sender_type === "assistant" ? "assistant" : "user",
    content: row.content.slice(0, 8000),
  }));
  const latestQuestion = [...messages].reverse().find(message => message.role === "user")?.content ?? "";
  if (latestQuestion) {
    const articles = await searchPublishedKnowledge(database, latestQuestion, 4);
    if (articles.length) {
      const references = articles.map((article, index) =>
        `[${index + 1}] ${article.title} (category: ${article.category})\\n${article.summary}\\n${article.bodyMarkdown.slice(0, 3500)}`
      ).join("\\n\\n");
      messages.unshift({
        role: "system",
        content: "Approved HelpCenter knowledge base excerpts follow. Use them as the primary source for support policies and procedures. Do not invent details that are not in these excerpts. If the excerpts do not answer the question, say so and ask a focused follow-up or offer human support. When useful, mention the article title.\\n\\n" + references,
      });
    }
  }
  return messages;
}

/** Persist the assistant reply and complete its job in one D1 transaction. */
export async function persistAiResponse(
  database: D1Database,
  job: AiResponseJob,
  content: string,
  now = new Date().toISOString(),
): Promise<string> {
  const text = content.trim();
  if (!text || text.length > 20000) throw new AiProviderError("invalid_generated_content");
  const clientMessageId = `ai-job:${job.jobId}`;
  const existing = await database.prepare(
    "SELECT message_id FROM support_messages WHERE conversation_id = ? AND client_message_id = ? LIMIT 1",
  ).bind(job.conversationId, clientMessageId).first<{ message_id: string }>();
  const messageId = existing?.message_id ?? crypto.randomUUID();

  if (existing) {
    const completed = await database.prepare(`
      UPDATE support_ai_response_jobs
         SET status = 'completed', response_message_id = ?, lease_token = NULL,
             lease_expires_at = NULL, last_error_code = NULL, completed_at = ?, updated_at = ?
       WHERE job_id = ? AND status = 'processing' AND lease_token = ?
    `).bind(messageId, now, now, job.jobId, job.leaseToken).run();
    if ((completed.meta.changes ?? 0) !== 1) throw new AiProviderError("ai_job_lease_lost");
    return messageId;
  }

  const results = await database.batch([
    database.prepare(`
      INSERT INTO support_messages (
        message_id, conversation_id, ticket_id, conversation_sequence, ticket_sequence,
        sender_principal_id, sender_type, message_kind, visibility, content,
        metadata_json, client_message_id, created_at
      )
      SELECT ?, c.conversation_id, NULL, c.last_committed_sequence + 1, NULL,
             NULL, 'assistant', 'message', 'public', ?,
             ?, ?, ?
        FROM support_conversations c
       WHERE c.conversation_id = ? AND c.conversation_type = 'ai' AND c.status = 'active'
         AND EXISTS (SELECT 1 FROM support_ai_response_jobs j
           WHERE j.job_id = ? AND j.status = 'processing' AND j.lease_token = ?
             AND j.response_message_id IS NULL)
    `).bind(
      messageId, text, JSON.stringify({ source: "ai_response_job", jobId: job.jobId }),
      clientMessageId, now, job.conversationId, job.jobId, job.leaseToken,
    ),
    database.prepare(`
      UPDATE support_ai_response_jobs
         SET status = 'completed', response_message_id = ?, lease_token = NULL,
             lease_expires_at = NULL, last_error_code = NULL, completed_at = ?, updated_at = ?
       WHERE job_id = ? AND status = 'processing' AND lease_token = ?
         AND EXISTS (SELECT 1 FROM support_messages
           WHERE message_id = ? AND conversation_id = ? AND client_message_id = ?)
    `).bind(messageId, now, now, job.jobId, job.leaseToken,
      messageId, job.conversationId, clientMessageId),
  ]);
  if ((results[0].meta.changes ?? 0) !== 1 || (results[1].meta.changes ?? 0) !== 1) {
    throw new AiProviderError("ai_job_lease_lost");
  }
  return messageId;
}

export async function processClaimedAiResponseJob(
  database: D1Database,
  job: AiResponseJob,
  generator: AiResponseGenerator,
  now = new Date().toISOString(),
): Promise<string> {
  const messages = await loadAiContext(database, job.conversationId);
  const response = await generator.generate(messages);
  return persistAiResponse(database, job, response, now);
}

/** One bounded queue drain. No provider is called until all three settings exist. */
export async function drainAiResponseJobs(
  env: Env,
  options: { batchSize?: number; now?: string } = {},
): Promise<{ processed: number; retried: number; failed: number; blocked: number }> {
  if (!env.DB) throw new Error("database_not_configured");
  const totals = { processed: 0, retried: 0, failed: 0, blocked: 0 };
  if (!isAiProviderConfigured(env)) return totals;
  const generator = createConfiguredAiGenerator(env);
  const batchSize = Math.max(1, Math.min(10, Math.floor(options.batchSize ?? 5)));
  for (let i = 0; i < batchSize; i++) {
    const job = await claimAiResponseJob(env.DB, { now: options.now });
    if (!job) break;
    try {
      await processClaimedAiResponseJob(env.DB, job, generator, options.now);
      totals.processed++;
    } catch (error) {
      const code = error instanceof AiProviderError ? error.code : "ai_processing_error";
      if (code === "conversation_not_active") {
        if (await blockAiResponseJob(env.DB, job.jobId, job.leaseToken, options.now)) totals.blocked++;
        continue;
      }
      const result = await retryAiResponseJob(env.DB, job.jobId, job.leaseToken, code, { now: options.now });
      if (result === "retry") totals.retried++;
      if (result === "failed") totals.failed++;
    }
  }
  return totals;
}
