import type { Env } from "../env";
import { ABLY_SUPPORT_TOKEN_TTL_MS } from "../realtime/ably";
import { authenticateSupportSession, issueSessionFromAssertion, revokeSupportSessionAndDevicePush } from "../auth/sessions";
import { readSupportSessionToken, supportSessionSetCookie, supportSessionClearCookie } from "../auth/session-cookie";
import { verifyWordPressAssertion, type SignedWordPressAssertion } from "../auth/assertion";
import { exchangeCustomerIdentity } from "../auth/customer-session";
import { requireAnyRole } from "../auth/authorization";
import { HttpError } from "../http/errors";
import { jsonResponse } from "../http/json";
import { readJson } from "../http/body";
import { appendSupportMessage } from "../support/messages";
import { getOrCreateActiveAiConversation } from "../support/conversations";
import { handlePublicAiRoute } from "../support/public-ai";
import { assignSupportTicket, listSupportMessages, markSupportConversationRead } from "../support/operations";
import { transferSupportTicket } from "../support/ticket-transfer";
import { listSupervisorAgentPresence, readAgentPresence, touchAgentPresence, updateAgentPresence } from "../support/agent-presence";
import { dispatchWaitingLiveChats, routeWaitingLiveChat } from "../support/live-chat-routing";
import { dispatchWaitingSupportTickets } from "../support/ticket-routing";
import { acceptLiveChat } from "../support/live-chat-accept";
import { createLiveChatRequest } from "../support/live-chat-create";
import { createSupportTicket } from "../support/tickets";
import { listWordPressCustomerOrders } from "../support/wordpress-orders";
import { closeSupportTicket } from "../support/ticket-lifecycle";
import { updateSupportTicketPriority } from "../support/ticket-priority";
import { listSupportTicketTags, createSupportTicketTag, updateSupportTicketTag, archiveSupportTicketTag, getSupportTicketTags, setSupportTicketTags } from "../support/ticket-tags";
import { listSupportCannedResponses, createSupportCannedResponse, updateSupportCannedResponse, archiveSupportCannedResponse } from "../support/canned-responses";
import { reopenSupportTicket } from "../support/ticket-reopen";
import { archiveSupportTicket } from "../support/ticket-archive";
import { setSupportTicketRetentionHold, listSupportTicketRetentionHolds, listSupportTicketRetentionHistory, getSupportRetentionPolicy, updateSupportRetentionPolicy, previewSupportTicketRetention } from "../support/ticket-retention";
import { createTicketQualityReview, updateTicketQualityReview, listTicketQualityReviews } from "../support/ticket-quality";
import { getTicketSatisfaction, submitTicketSatisfaction, listTicketSatisfaction } from "../support/ticket-satisfaction";
import { listSupportTicketSlaBreaches, getSupportTicketSlaAnalytics } from "../support/ticket-sla";
import { getSupportSlaEscalationPolicy, updateSupportSlaEscalationPolicy, listSupportTicketSlaEscalations } from "../support/ticket-sla-escalations";
import { setSupportTicketSlaPause } from "../support/ticket-sla-pause";
import { getSupportSlaPolicy, updateSupportSlaPolicy, readTicketSlaDeadlineSnapshot, getSupportSlaPolicyHistory, SUPPORT_SLA_PRIORITIES } from "../support/ticket-sla-policy";
import { getSupportBusinessHours, updateSupportBusinessHours } from "../support/ticket-sla-calendar-policy";
import { endLiveChat, endCustomerLiveChat } from "../support/live-chat-lifecycle";
import { declineLiveChat } from "../support/live-chat-decline";
import { transferLiveChat } from "../support/live-chat-transfer";
import { getCustomerCurrentLiveChat, getCustomerLiveChatById } from "../support/live-chat-customer";
import { getOutboxOperationsSummary, replayDeadOutboxEvent, retryDeadWebPushDelivery } from "../support/outbox-admin";
import { listAdminAgents, updateAdminAgent } from "../support/admin-agents";
import { acceptStaffInvitation, createStaffInvitation, listStaffInvitations, revokeStaffInvitation } from "../support/admin-invitations";
import { getAiResponseJobSummary, retryAiResponseJobManually } from "../support/ai-response-jobs";
import { listCustomerNotifications, markCustomerNotificationRead, markAllCustomerNotificationsRead } from "../support/customer-notifications";
import { listStaffNotifications, markStaffNotificationRead, markAllStaffNotificationsRead } from "../support/staff-notifications";
import { uploadSupportAttachment, readSupportAttachment, DEFAULT_SUPPORT_ATTACHMENT_POLICY } from "../support/attachments";
import { getSupportAttachmentScanSummary, rescanSupportAttachment } from "../support/attachment-scan-admin";
import { upsertPushSubscription, revokePushSubscription } from "../support/web-push-subscriptions";
import { listKnowledgeArticles, listKnowledgeArticleRevisions, searchPublishedKnowledge, searchPublishedKnowledgeWithSuggestions, listPublishedKnowledgeArticles, listPublishedKnowledgeCategoryArticles, getPublishedKnowledgeArticleBySlug, createKnowledgeArticle, updateKnowledgeArticle, archiveKnowledgeArticle, restoreKnowledgeArticle, getKnowledgeArticleById, saveKnowledgeArticleAutosave, getKnowledgeArticleAutosave, deleteKnowledgeArticleAutosave } from "../support/knowledge-base";
import { listKnowledgeCategories, listPublishedKnowledgeCategories, createKnowledgeCategory, updateKnowledgeCategory, archiveKnowledgeCategory, restoreKnowledgeCategory, permanentlyDeleteKnowledgeCategory, bulkUpdateKnowledgeCategories, reorderKnowledgeCategories, type KnowledgeCategoryInput } from "../support/knowledge-categories";
import { listKnowledgeFaqs, listPublishedKnowledgeFaqs, listKnowledgeFaqRevisions, createKnowledgeFaq, updateKnowledgeFaq, archiveKnowledgeFaq, saveKnowledgeFaqAutosave, getKnowledgeFaqAutosave, deleteKnowledgeFaqAutosave, type KnowledgeFaqInput } from "../support/knowledge-faqs";
import { submitKnowledgeArticleFeedback, getPublishedKnowledgeArticleFeedback, listKnowledgeArticleFeedback } from "../support/knowledge-feedback";
import { recordKnowledgeArticleView, recordKnowledgeSearchActivity, getKnowledgeAnalytics, listPopularPublishedKnowledgeArticles } from "../support/knowledge-analytics";
import { listCuratedPopularArticles, searchPublishedArticlesForPopular, replaceCuratedPopularArticles } from "../support/knowledge-popular";
import { getIntegrationReadiness } from "../support/integration-readiness";
import { listKnowledgeSearchSynonyms, createKnowledgeSearchSynonym, updateKnowledgeSearchSynonym, deleteKnowledgeSearchSynonym } from "../support/knowledge-search-synonyms";
import { getKnowledgeDisplaySettings, updateKnowledgeDisplaySettings } from "../support/knowledge-display-settings";
import { getWorkspaceSettings, updateWorkspaceSettings } from "../support/workspace-settings";
import { createContactInquiry, listContactInquiries, updateContactInquiryStatus } from "../support/contact-inquiries";
import { listLatestPublishedKnowledgeArticles } from "../support/knowledge-base";
import { createContactUploadSession, uploadContactAttachment, attachContactAttachment, readContactAttachment } from "../support/contact-attachments";

const TICKET_STATUSES = ["queued", "pending_email", "active", "waiting_agent", "waiting_customer", "closed", "archived", "converted"] as const;
const TICKET_SORT_OPTIONS = {
  activity_desc: { column: "t.last_activity_at", direction: "DESC", cursorOperator: "<", cursorProperty: "lastActivityAt" },
  activity_asc: { column: "t.last_activity_at", direction: "ASC", cursorOperator: ">", cursorProperty: "lastActivityAt" },
  created_desc: { column: "t.created_at", direction: "DESC", cursorOperator: "<", cursorProperty: "createdAt" },
  created_asc: { column: "t.created_at", direction: "ASC", cursorOperator: ">", cursorProperty: "createdAt" },
} as const;
type KnowledgeArticleRequestBody = {
  title?: string;
  slug?: string;
  summary?: string;
  bodyMarkdown?: string;
  category?: string;
  categoryIds?: string[];
  tags?: string[];
  status?: "draft" | "published";
  metaTitle?: string;
  metaDescription?: string;
  metaKeywords?: string;
  schemaType?: "inherit" | "Article" | "TechArticle" | "HowTo" | "FAQPage" | "none";
  robotsMeta?: "inherit" | "index,follow" | "noindex,follow" | "noindex,nofollow" | "noindex,nofollow,noarchive";
  sortOrder?: number;
  expectedVersion?: number;
};
type KnowledgeCategoryRequestBody = KnowledgeCategoryInput;
type KnowledgeFaqRequestBody = KnowledgeFaqInput;

async function auth(request: Request, env: Env) {
  if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
  const session = await authenticateSupportSession(env.DB, readSupportSessionToken(request));
  const context = {
    principalId: session.principal_id,
    principalType: session.principal_type,
    roles: session.roles,
  };
  return { database: env.DB, context };
}

async function canReadConversation(
  database: D1Database,
  conversationId: string,
  principalId: string,
  roles: string[],
): Promise<{ internal: boolean; participant: boolean }> {
  const conversation = await database.prepare(
    `SELECT c.conversation_id,
            EXISTS (SELECT 1 FROM support_conversation_participants p
                     WHERE p.conversation_id = c.conversation_id
                       AND p.principal_id = ? AND p.left_at IS NULL) AS is_participant,
            EXISTS (SELECT 1 FROM support_tickets t
                     WHERE t.human_conversation_id = c.conversation_id
                       AND t.assigned_agent_principal_id = ?) AS is_assigned_agent,
            EXISTS (SELECT 1 FROM support_tickets t
                     WHERE t.human_conversation_id = c.conversation_id) AS is_human_ticket,
            EXISTS (SELECT 1 FROM support_live_chat_requests r
                     WHERE r.conversation_id = c.conversation_id
                       AND r.assigned_agent_principal_id = ?
                       AND r.status IN ('accepted', 'ended')) AS is_assigned_live_chat,
            EXISTS (SELECT 1 FROM support_live_chat_requests r
                     WHERE r.conversation_id = c.conversation_id
                       AND r.customer_principal_id = ?
                       AND r.status IN ('ended', 'expired')) AS is_customer_live_chat_history
       FROM support_conversations c WHERE c.conversation_id = ? LIMIT 1`,
  ).bind(principalId, principalId, principalId, principalId, conversationId)
    .first<{ conversation_id: string; is_participant: number; is_assigned_agent: number; is_human_ticket: number; is_assigned_live_chat: number; is_customer_live_chat_history: number }>();
  if (!conversation) throw new HttpError(404, "conversation_not_found", "The conversation was not found.");
  const elevated = roles.some((role) => ["supervisor", "admin"].includes(role));
  const agentCanViewHistory = roles.includes("agent") && conversation.is_human_ticket === 1;
  if (!conversation.is_participant && !conversation.is_assigned_agent && !conversation.is_customer_live_chat_history && !elevated && !agentCanViewHistory) {
    throw new HttpError(403, "conversation_access_denied", "You cannot access this conversation.");
  }
  return {
    participant: conversation.is_participant === 1,
    internal: elevated || ((conversation.is_assigned_agent === 1 || conversation.is_assigned_live_chat === 1) && roles.includes("agent")),
  };
}

async function listTickets(
  database: D1Database,
  context: { principalId: string; principalType: string; roles: string[] },
  url: URL,
): Promise<Response> {
  const customer = context.principalType === "customer";
  if (customer) requireAnyRole(context as never, ["customer"]);
  else requireAnyRole(context as never, ["agent", "supervisor", "admin"]);

  const rawLimit = url.searchParams.get("limit");
  const limit = rawLimit === null ? 25 : Number(rawLimit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
    throw new HttpError(400, "invalid_ticket_page_size", "Ticket page size must be between 1 and 50.");
  }
  const status = url.searchParams.get("status");
  if (status && !TICKET_STATUSES.includes(status as typeof TICKET_STATUSES[number])) {
    throw new HttpError(400, "invalid_ticket_status_filter", "The ticket status filter is invalid.");
  }
  const rawSort = url.searchParams.get("sort") ?? "activity_desc";
  if (!Object.prototype.hasOwnProperty.call(TICKET_SORT_OPTIONS, rawSort)) {
    throw new HttpError(400, "invalid_ticket_sort", "The ticket sort order is invalid.");
  }
  const ticketSort = TICKET_SORT_OPTIONS[rawSort as keyof typeof TICKET_SORT_OPTIONS];
  const search = (url.searchParams.get("q") ?? "").trim();
  const tagSlug = (url.searchParams.get("tag") ?? "").trim().toLowerCase();
  if (tagSlug && !/^[a-z0-9-]{1,80}$/.test(tagSlug)) throw new HttpError(400, "invalid_ticket_tag_filter", "The ticket tag filter is invalid.");
  if (customer && tagSlug) throw new HttpError(403, "staff_filter_only", "Tag filters are available to support staff only.");
  if (search.length > 100) throw new HttpError(400, "invalid_ticket_search", "Ticket search must be 100 characters or fewer.");
  const queue = url.searchParams.get("queue") ?? "all";
  if (!["all", "assigned", "unassigned", "closed_by_me", "archived"].includes(queue)) {
    throw new HttpError(400, "invalid_ticket_queue", "The ticket queue filter is invalid.");
  }
  if (queue === "archived" && !context.roles.some(role => ["supervisor", "admin"].includes(role))) {
    throw new HttpError(403, "archived_ticket_queue_forbidden", "Only supervisors and administrators can view archived tickets.");
  }
  if (customer && queue !== "all") {
    throw new HttpError(403, "staff_queue_only", "Ticket queue filters are available to support staff only.");
  }
  const before = url.searchParams.get("before");
  const beforeId = url.searchParams.get("beforeId");
  if ((before && !beforeId) || (!before && beforeId)) {
    throw new HttpError(400, "invalid_ticket_cursor", "Both before and beforeId are required for pagination.");
  }
  if (before && (Number.isNaN(Date.parse(before)) || !/^[A-Za-z0-9._:-]{1,128}$/.test(beforeId ?? ""))) {
    throw new HttpError(400, "invalid_ticket_cursor", "The ticket pagination cursor is invalid.");
  }

  const rows = await database.prepare(
    `SELECT t.ticket_id AS ticketId, t.ticket_number AS ticketNumber,
            t.subject, t.status, t.priority,
            t.first_response_due_at AS firstResponseDueAt, t.first_response_at AS firstResponseAt,
            t.resolution_due_at AS resolutionDueAt, t.resolved_at AS resolvedAt,
            t.sla_paused_at AS slaPausedAt,
            t.retention_hold_at AS retentionHoldAt, t.retention_hold_reason AS retentionHoldReason,
            t.assigned_agent_name_snapshot AS assignedAgentName,
            t.last_activity_at AS lastActivityAt, t.created_at AS createdAt,
            t.unread_customer_count AS unreadCustomerCount,
            t.unread_agent_count AS unreadAgentCount,
            (SELECT m.content FROM support_messages m
              WHERE m.ticket_id = t.ticket_id AND m.visibility = 'public' AND m.deleted_at IS NULL
              ORDER BY m.ticket_sequence DESC LIMIT 1) AS latestMessage,
            (SELECT json_group_array(json_object('tagId',g.tag_id,'slug',g.slug,'name',g.name,'color',g.color))
               FROM support_ticket_tag_links l JOIN support_ticket_tags g ON g.tag_id=l.tag_id
              WHERE l.ticket_id=t.ticket_id) AS tagsJson
       FROM support_tickets t
      WHERE (? IS NULL OR t.customer_principal_id = ?)
        AND (? IS NULL OR t.status = ?)
        AND (? = '' OR t.ticket_number LIKE '%' || ? || '%' OR t.subject LIKE '%' || ? || '%')
        AND (? = '' OR EXISTS (
          SELECT 1 FROM support_ticket_tag_links l JOIN support_ticket_tags g ON g.tag_id=l.tag_id
          WHERE l.ticket_id=t.ticket_id AND g.slug=? AND g.status='active'
        ))
        AND (
          ? = 'all'
          OR (? = 'assigned' AND t.assigned_agent_principal_id = ? AND t.status NOT IN ('closed', 'archived', 'converted'))
          OR (? = 'unassigned' AND t.assigned_agent_principal_id IS NULL AND t.status NOT IN ('closed', 'archived', 'converted'))
          OR (? = 'closed_by_me' AND t.closed_by_principal_id = ? AND t.status IN ('closed', 'archived'))
          OR (? = 'archived' AND t.status = 'archived' AND ? = 1)
        )
        AND (? IS NULL OR ${ticketSort.column} ${ticketSort.cursorOperator} ? OR (${ticketSort.column} = ? AND t.ticket_id ${ticketSort.cursorOperator} ?))
      ORDER BY ${ticketSort.column} ${ticketSort.direction}, t.ticket_id ${ticketSort.direction}
      LIMIT ?`,
  ).bind(
    customer ? context.principalId : null, customer ? context.principalId : null,
    status, status, search, search, search, tagSlug, tagSlug,
    customer ? 'all' : queue,
    customer ? '' : queue, context.principalId,
    customer ? '' : queue, customer ? '' : queue, context.principalId,
    customer ? '' : queue, context.roles.some(role => ["supervisor", "admin"].includes(role)) ? 1 : 0,
    before, before, before, beforeId, limit + 1,
  ).all<{
    ticketId: string; ticketNumber: string; subject: string; status: string; priority: string;
    firstResponseDueAt: string | null; firstResponseAt: string | null;
    resolutionDueAt: string | null; resolvedAt: string | null; slaPausedAt: string | null;
    retentionHoldAt: string | null; retentionHoldReason: string | null;
    assignedAgentName: string | null; lastActivityAt: string; createdAt: string;
    unreadCustomerCount: number; unreadAgentCount: number; latestMessage: string | null; tagsJson: string | null;
  }>();
  if (!rows.success) throw new HttpError(503, "ticket_list_unavailable", "Tickets could not be loaded.");
  const hasMore = rows.results.length > limit;
  const items = rows.results.slice(0, limit).map(({ tagsJson, firstResponseDueAt, firstResponseAt, resolutionDueAt, resolvedAt, slaPausedAt, ...ticket }) => ({
    ...ticket,
    ...(customer ? {} : { firstResponseDueAt, firstResponseAt, resolutionDueAt, resolvedAt, slaPausedAt }),
    tags: tagsJson ? JSON.parse(tagsJson) as Array<{tagId:string;slug:string;name:string;color:string}> : [],
  }));
  const last = items.at(-1);
  return jsonResponse({
    data: {
      items,
      hasMore,
      nextCursor: hasMore && last ? { before: last[ticketSort.cursorProperty], beforeId: last.ticketId } : null,
    },
  });
}

async function ticketDetail(
  database: D1Database,
  context: { principalId: string; principalType: string; roles: string[] },
  ticketId: string,
): Promise<Response> {
  if (context.principalType === "customer") requireAnyRole(context as never, ["customer"]);
  else requireAnyRole(context as never, ["agent", "supervisor", "admin"]);

  const ticket = await database.prepare(
    `SELECT t.ticket_id AS ticketId, t.ticket_number AS ticketNumber,
            t.customer_principal_id AS customerPrincipalId,
            t.subject, t.initial_concern AS initialConcern, t.category,
            t.status, t.priority,
            t.assigned_agent_principal_id AS assignedAgentPrincipalId,
            t.assigned_agent_name_snapshot AS assignedAgentName,
            t.human_conversation_id AS humanConversationId,
            t.origin_ai_conversation_id AS originAiConversationId,
            t.first_response_due_at AS firstResponseDueAt,
            t.resolution_due_at AS resolutionDueAt,
            t.first_response_at AS firstResponseAt,
            t.sla_paused_at AS slaPausedAt, t.sla_paused_total_seconds AS slaPausedTotalSeconds,
            t.resolved_at AS resolvedAt, t.closed_at AS closedAt,
            t.retention_hold_at AS retentionHoldAt, t.retention_hold_reason AS retentionHoldReason,
            t.last_activity_at AS lastActivityAt, t.created_at AS createdAt,
            t.unread_customer_count AS unreadCustomerCount,
            t.unread_agent_count AS unreadAgentCount,
            (SELECT json_group_array(json_object(
              'id',o.order_id,'number',o.order_number,'status',o.order_status,
              'date',o.order_date,'total',o.order_total,'currency',o.currency,
              'itemName',o.item_name,'itemImage',o.item_image,'items',json(o.items_json)
            )) FROM support_ticket_orders o WHERE o.ticket_id=t.ticket_id) AS relatedOrdersJson
       FROM support_tickets t WHERE t.ticket_id = ? LIMIT 1`,
  ).bind(ticketId).first<{
    ticketId: string; ticketNumber: string; customerPrincipalId: string | null;
    subject: string; initialConcern: string; category: string; status: string; priority: string;
    assignedAgentPrincipalId: string | null; assignedAgentName: string | null;
    humanConversationId: string | null; originAiConversationId: string | null;
    firstResponseDueAt: string | null; resolutionDueAt: string | null;
    firstResponseAt: string | null; slaPausedAt: string | null; slaPausedTotalSeconds: number; resolvedAt: string | null; closedAt: string | null;
    lastActivityAt: string; createdAt: string; unreadCustomerCount: number; unreadAgentCount: number; relatedOrdersJson: string | null;
  }>();
  if (!ticket) throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
  if (context.principalType === "customer" && ticket.customerPrincipalId !== context.principalId) {
    throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
  }
  if (ticket.humanConversationId) {
    await canReadConversation(database, ticket.humanConversationId, context.principalId, context.roles);
  }
  type TicketOrderLine = { name: string; quantity: number; image: string | null };
  type TicketOrder = {
    id: string; number: string; status: string; date: string | null; total: string;
    currency: string; itemName: string; itemImage: string | null; items: TicketOrderLine[];
  };
  let relatedOrders: TicketOrder[] = [];
  try {
    const parsed: unknown = JSON.parse(ticket.relatedOrdersJson ?? "[]");
    if (Array.isArray(parsed)) {
      relatedOrders = parsed.flatMap((raw): TicketOrder[] => {
        if (!raw || typeof raw !== "object" || Array.isArray(raw)) return [];
        const row = raw as Record<string, unknown>;
        if (typeof row.id !== "string" || typeof row.number !== "string") return [];
        const safeImage = (value: unknown): string | null => {
          if (typeof value !== "string" || value.length > 2048) return null;
          try {
            const image = new URL(value);
            return image.protocol === "https:" && !image.username && !image.password ? image.toString() : null;
          } catch {
            return null;
          }
        };
        const rawItems = Array.isArray(row.items) ? row.items : [];
        const items = rawItems.slice(0, 30).flatMap((line): TicketOrderLine[] => {
          if (!line || typeof line !== "object" || typeof (line as Record<string, unknown>).name !== "string") return [];
          const item = line as Record<string, unknown>;
          const rawQuantity = Number(item.quantity);
          return [{
            name: String(item.name).slice(0, 240),
            quantity: Number.isSafeInteger(rawQuantity) ? Math.max(1, Math.min(999, rawQuantity)) : 1,
            image: safeImage(item.image),
          }];
        });
        return [{
          id: row.id.slice(0, 18),
          number: row.number.slice(0, 80),
          status: typeof row.status === "string" ? row.status.slice(0, 40) : "",
          date: typeof row.date === "string" && !Number.isNaN(Date.parse(row.date)) ? row.date.slice(0, 40) : null,
          total: typeof row.total === "string" ? row.total.slice(0, 40) : "",
          currency: typeof row.currency === "string" ? row.currency.slice(0, 8) : "",
          itemName: typeof row.itemName === "string" ? row.itemName.slice(0, 240) : "",
          itemImage: safeImage(row.itemImage),
          items,
        }];
      });
    }
  } catch {
    relatedOrders = [];
  }
  const { customerPrincipalId: _owner, relatedOrdersJson: _ordersJson, ...safeTicket } = ticket;
  let customer: {
    displayName: string | null;
    email: string | null;
    previousTicketCount: number;
    previousTickets: Array<{ ticketNumber: string; subject: string; status: string; createdAt: string }>;
  } | null = null;
  // Customer identity and cross-ticket history are staff-only. Customer callers
  // continue to receive only their own ticket fields, never profile metadata.
  if (context.principalType !== "customer" && ticket.customerPrincipalId) {
    const profile = await database.prepare(
      `SELECT display_name AS displayName, email_normalized AS email
         FROM support_principals
        WHERE principal_id = ? AND principal_type = 'customer' AND status != 'closed'
        LIMIT 1`,
    ).bind(ticket.customerPrincipalId).first<{ displayName: string | null; email: string | null }>();
    const [count, history] = await Promise.all([
      database.prepare("SELECT COUNT(*) AS total FROM support_tickets WHERE customer_principal_id = ? AND ticket_id != ?")
        .bind(ticket.customerPrincipalId, ticketId).first<{ total: number }>(),
      database.prepare(
        `SELECT ticket_number AS ticketNumber, subject, status, created_at AS createdAt
           FROM support_tickets
          WHERE customer_principal_id = ? AND ticket_id != ?
          ORDER BY created_at DESC, ticket_id DESC LIMIT 5`,
      ).bind(ticket.customerPrincipalId, ticketId).all<{ ticketNumber: string; subject: string; status: string; createdAt: string }>(),
    ]);
    customer = {
      displayName: profile?.displayName ?? null,
      email: profile?.email ?? null,
      previousTicketCount: count?.total ?? 0,
      previousTickets: history.success ? history.results : [],
    };
  }
  return jsonResponse({ data: { ...safeTicket, relatedOrders, ...(context.principalType === "customer" ? {} : { customer }) } });
}

export async function supportApiRoute(request: Request, env: Env): Promise<Response | null> {
  const url = new URL(request.url);
  const publicAiResponse = await handlePublicAiRoute(request, env, url);
  if (publicAiResponse) return publicAiResponse;

  // Public workspace identity contains only the organization name and deliberately
  // public support contact fields. Never expose the administrative time zone,
  // version, or audit metadata through this endpoint.
  if (url.pathname === "/v1/public/workspace-profile") {
    if (request.method !== "GET") {
      throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    }
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    const profile = await getWorkspaceSettings(env.DB);
    return jsonResponse({
      data: {
        organizationName: profile.organizationName,
        supportEmail: profile.supportEmail,
        supportWebsite: profile.supportWebsite,
        supportPhone: profile.supportPhone,
        liveChatUrl: profile.liveChatUrl,
        ticketsEnabled: profile.ticketsEnabled,
        showContactFaqs: profile.showContactFaqs,
      },
    }, { headers: { "Cache-Control": "public, max-age=60, s-maxage=60" } });
  }
  const messageMatch = /^\/v1\/conversations\/([A-Za-z0-9._:-]{1,128})\/messages$/.exec(url.pathname);
  const readMatch = /^\/v1\/conversations\/([A-Za-z0-9._:-]{1,128})\/read$/.exec(url.pathname);
  const conversationAttachmentMatch = /^\/v1\/conversations\/([A-Za-z0-9._:-]{1,128})\/attachments$/.exec(url.pathname);
  const conversationAttachmentPolicyMatch = /^\/v1\/conversations\/([A-Za-z0-9._:-]{1,128})\/attachment-policy$/.exec(url.pathname);
  const attachmentDownloadMatch = /^\/v1\/attachments\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const assignmentMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/assignment$/.exec(url.pathname);
  const ticketPriorityMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/priority$/.exec(url.pathname);
  const ticketTagsMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/tags$/.exec(url.pathname);
  const adminTicketTags = url.pathname === "/v1/admin/ticket-tags";
  const adminTicketTagMatch = /^\/v1\/admin\/ticket-tags\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const ticketCloseMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/close$/.exec(url.pathname);
  const ticketReopenMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/reopen$/.exec(url.pathname);
  const ticketArchiveMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/archive$/.exec(url.pathname);
  const ticketRetentionMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/retention-hold$/.exec(url.pathname);
  const ticketSlaPauseMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/sla-pause$/.exec(url.pathname);
  const retentionHoldList = url.pathname === "/v1/admin/tickets/retention-holds";
  const retentionHoldHistory = url.pathname === "/v1/admin/tickets/retention-hold-history";
  const retentionPolicyRoute = url.pathname === "/v1/admin/tickets/retention-policy";
  const retentionPreviewRoute = url.pathname === "/v1/admin/tickets/retention-preview";
  const slaBreachesRoute = url.pathname === "/v1/admin/tickets/sla-breaches";
  const slaAnalyticsRoute = url.pathname === "/v1/admin/tickets/sla-analytics";
  const slaPolicyRoute = url.pathname === "/v1/admin/tickets/sla-policy";
  const slaPolicyHistoryRoute = url.pathname === "/v1/admin/tickets/sla-policy-history";
  const slaBusinessHoursRoute = url.pathname === "/v1/admin/tickets/sla-business-hours";
  const slaPreviewRoute = url.pathname === "/v1/admin/tickets/sla-preview";
  const slaEscalationPolicyRoute = url.pathname === "/v1/admin/tickets/sla-escalation-policy";
  const slaEscalationHistoryRoute = url.pathname === "/v1/admin/tickets/sla-escalations";
  const workspaceProfileSettingsRoute = url.pathname === "/v1/admin/workspace-profile";
  const customerTicketSatisfactionMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/satisfaction$/.exec(url.pathname);
  const ticketSatisfactionReport = url.pathname === "/v1/admin/ticket-satisfaction";
  const qualityReviewCollection = url.pathname === "/v1/admin/ticket-quality-reviews";
  const qualityReviewMatch = /^\/v1\/admin\/ticket-quality-reviews\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const ticketDetailMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const ticketListMatch = url.pathname === "/v1/tickets";
  const customerOrdersRoute = url.pathname === "/v1/customer/orders";
  const customerNotifications = url.pathname === "/v1/notifications";
  const pushConfig = url.pathname === "/v1/push/config";
  const pushSubscriptions = url.pathname === "/v1/push/subscriptions";
  const sessionLogout = url.pathname === "/v1/session/logout";
  const sessionExchange = url.pathname === "/v1/session/exchange";
  const sessionStaffExchange = url.pathname === "/v1/session/staff-exchange";
  const sessionStaffPassword = url.pathname === "/v1/session/staff-password";
  const publicStaffSsoConfig = url.pathname === "/v1/auth/staff-sso-config";
  const publicInvitationPasswordAccept = url.pathname === "/v1/invitations/accept-password";
  const sessionInfo = url.pathname === "/v1/session";
  const customerProfileRoute = url.pathname === "/v1/customer/profile";
  const customerNotificationRead = /^\/v1\/notifications\/([A-Za-z0-9._:-]{1,128})\/read$/.exec(url.pathname);
  const presenceMatch = url.pathname === "/v1/agent/presence";
  const liveChatCollection = url.pathname === "/v1/live-chats";
  const customerLiveChatCurrent = url.pathname === "/v1/live-chats/current";
  const customerLiveChatDetail = url.pathname === "/v1/live-chats/current" ? null : /^\/v1\/live-chats\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const customerAiConversationList = url.pathname === "/v1/ai-conversations";
  const customerAiConversationCurrent = url.pathname === "/v1/ai-conversations/current";
  const customerAiConversationMessages = /^\/v1\/ai-conversations\/([A-Za-z0-9._:-]{1,128})\/messages$/.exec(url.pathname);
  const customerAiEscalation = /^\/v1\/ai-conversations\/([A-Za-z0-9._:-]{1,128})\/escalate$/.exec(url.pathname);
  const customerAiConversationDetail = /^\/v1\/ai-conversations\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const realtimeToken = url.pathname === "/v1/realtime/token";
  const liveChatAgentCollection = url.pathname === "/v1/agent/live-chats";
  const liveChatTransferTargets = url.pathname === "/v1/agent/live-chat-transfer-targets";
  const ticketAssignmentTargets = url.pathname === "/v1/agent/ticket-assignment-targets";
  const ticketTransferTargets = url.pathname === "/v1/agent/ticket-transfer-targets";
  const ticketTransferMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/transfer$/.exec(url.pathname);
  const ticketClaimMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/claim$/.exec(url.pathname);
  const ticketAssignmentHistoryMatch = /^\/v1\/tickets\/([A-Za-z0-9._:-]{1,128})\/assignments$/.exec(url.pathname);
  const liveChatTransferHistoryMatch = /^\/v1\/live-chats\/([A-Za-z0-9._:-]{1,128})\/transfers$/.exec(url.pathname);
  const liveChatHandoffMatch = /^\/v1\/agent\/live-chats\/([A-Za-z0-9._:-]{1,128})\/handoff$/.exec(url.pathname);
  const liveChatActionMatch = /^\/v1\/live-chats\/([A-Za-z0-9._:-]{1,128})\/(accept|decline|end|transfer)$/.exec(url.pathname);
  const outboxReplayMatch = /^\/v1\/admin\/outbox\/([A-Za-z0-9._:-]{1,128})\/replay$/.exec(url.pathname);
  const outboxMetrics = url.pathname === "/v1/admin/outbox";
  const attachmentScanMetrics = url.pathname === "/v1/admin/attachment-scans";
  const attachmentRescanMatch = /^\/v1\/admin\/attachments\/([A-Za-z0-9._:-]{1,128})\/rescan$/.exec(url.pathname);
  const webPushRetryMatch = /^\/v1\/admin\/web-push-deliveries\/([A-Za-z0-9._:-]{1,128})\/([A-Za-z0-9._:-]{1,128})\/retry$/.exec(url.pathname);
  const aiJobRetryMatch = /^\/v1\/admin\/ai-response-jobs\/([A-Za-z0-9._:-]{1,128})\/retry$/.exec(url.pathname);
  const aiJobMetrics = url.pathname === "/v1/admin/ai-response-jobs";
  const adminAgentPresence = url.pathname === "/v1/admin/agents/presence";
  const agentCannedResponses = url.pathname === "/v1/agent/canned-responses";
  const adminCannedResponses = url.pathname === "/v1/admin/canned-responses";
  const adminCannedResponseMatch = /^\/v1\/admin\/canned-responses\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const adminAgentList = url.pathname === "/v1/admin/agents";
  const adminAgentMatch = /^\/v1\/admin\/agents\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const publicInvitationAccept = url.pathname === "/v1/invitations/accept";
  const adminInvitations = url.pathname === "/v1/admin/invitations";
  const adminInvitationMatch = /^\/v1\/admin\/invitations\/([A-Za-z0-9-]{20,64})$/.exec(url.pathname);
  const integrationReadiness = url.pathname === "/v1/admin/system/integrations";
  const publicKnowledgeCategories = url.pathname === "/v1/public/knowledge/categories";
  const publicKnowledgeDisplaySettings = url.pathname === "/v1/public/knowledge/display-settings";
  const publicContactInquiries = url.pathname === "/v1/public/contact-inquiries";
  const publicContactUploadSession = url.pathname === "/v1/public/contact-inquiries/upload-session";
  const publicContactAttachmentUpload = url.pathname === "/v1/public/contact-inquiries/attachments";
  const publicKnowledgeCategoryArticlesMatch = /^\/v1\/public\/knowledge\/categories\/([a-z0-9]+(?:-[a-z0-9]+)*)\/articles$/.exec(url.pathname);
  const publicKnowledgePopular = url.pathname === "/v1/public/knowledge/popular";
  const publicKnowledgeLatest = url.pathname === "/v1/public/knowledge/latest";
  const publicKnowledgeFaqs = url.pathname === "/v1/public/knowledge/faqs";
  const publicKnowledgeArticles = url.pathname === "/v1/public/knowledge/articles";
  const publicKnowledgeArticleMatch = /^\/v1\/public\/knowledge\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(url.pathname);
  const publicKnowledgeArticleFeedbackMatch = /^\/v1\/public\/knowledge\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)\/feedback$/.exec(url.pathname);
  const publicKnowledgeArticleViewMatch = /^\/v1\/public\/knowledge\/articles\/([a-z0-9]+(?:-[a-z0-9]+)*)\/view$/.exec(url.pathname);
  const publicKnowledgeSearchActivity = url.pathname === "/v1/public/knowledge/search-activity";
  const adminKnowledgeAnalytics = url.pathname === "/v1/admin/knowledge/analytics";
  const adminKnowledgePopular = url.pathname === "/v1/admin/knowledge/popular";
  const adminKnowledgeDisplaySettings = url.pathname === "/v1/admin/knowledge/display-settings";
  const adminKnowledgePopularSearch = url.pathname === "/v1/admin/knowledge/popular/search";
  const adminKnowledgeSynonyms = url.pathname === "/v1/admin/knowledge/search-synonyms";
  const adminKnowledgeSynonymMatch = /^\/v1\/admin\/knowledge\/search-synonyms\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const adminKnowledgeFeedback = url.pathname === "/v1/admin/knowledge/feedback";
  const adminContactInquiries = url.pathname === "/v1/admin/contact-inquiries";
  const adminContactInquiryMatch = /^\/v1\/admin\/contact-inquiries\/([A-Za-z0-9-]{36})$/.exec(url.pathname);
  const adminContactAttachmentMatch = /^\/v1\/admin\/contact-inquiries\/([A-Za-z0-9-]{36})\/attachments\/([A-Za-z0-9-]{36})$/.exec(url.pathname);
  const knowledgeSearch = url.pathname === "/v1/knowledge/search";
  const knowledgeCategories = url.pathname === "/v1/knowledge/categories";
  const adminKnowledgeArticles = url.pathname === "/v1/admin/knowledge/articles";
  const adminKnowledgeCategories = url.pathname === "/v1/admin/knowledge/categories";
  const adminKnowledgeCategoryOrder = url.pathname === "/v1/admin/knowledge/categories/order";
  const adminKnowledgeCategoryBulk = url.pathname === "/v1/admin/knowledge/categories/bulk-actions";
  const adminKnowledgeCategoryRestoreMatch = /^\/v1\/admin\/knowledge\/categories\/([A-Za-z0-9._:-]{1,128})\/restore$/.exec(url.pathname);
  const adminKnowledgeCategoryPermanentDeleteMatch = /^\/v1\/admin\/knowledge\/categories\/([A-Za-z0-9._:-]{1,128})\/permanent$/.exec(url.pathname);
  const adminKnowledgeFaqs = url.pathname === "/v1/admin/knowledge/faqs";
  const adminKnowledgeFaqRevisionsMatch = /^\/v1\/admin\/knowledge\/faqs\/([A-Za-z0-9._:-]{1,128})\/revisions$/.exec(url.pathname);
  const adminKnowledgeFaqMatch = /^\/v1\/admin\/knowledge\/faqs\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const adminKnowledgeFaqAutosaveMatch = /^\/v1\/admin\/knowledge\/faqs\/(new|[A-Za-z0-9._:-]{1,128})\/autosave$/.exec(url.pathname);
  const adminKnowledgeCategoryMatch = /^\/v1\/admin\/knowledge\/categories\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const adminKnowledgeArticleRevisionsMatch = /^\/v1\/admin\/knowledge\/articles\/([A-Za-z0-9._:-]{1,128})\/revisions$/.exec(url.pathname);
  const adminKnowledgeArticleMatch = /^\/v1\/admin\/knowledge\/articles\/([A-Za-z0-9._:-]{1,128})$/.exec(url.pathname);
  const adminKnowledgeArticleAutosaveMatch = /^\/v1\/admin\/knowledge\/articles\/(new|[A-Za-z0-9._:-]{1,128})\/autosave$/.exec(url.pathname);
  const adminKnowledgeArticleRestoreMatch = /^\/v1\/admin\/knowledge\/articles\/([A-Za-z0-9._:-]{1,128})\/restore$/.exec(url.pathname);
  if (!ticketTagsMatch && !adminTicketTags && !adminTicketTagMatch && !messageMatch && !readMatch && !assignmentMatch && !ticketPriorityMatch && !ticketCloseMatch && !ticketReopenMatch && !ticketArchiveMatch && !ticketRetentionMatch && !ticketSlaPauseMatch && !retentionHoldList && !retentionHoldHistory && !retentionPolicyRoute && !retentionPreviewRoute && !slaPolicyRoute && !slaPolicyHistoryRoute && !qualityReviewCollection && !qualityReviewMatch && !slaBreachesRoute && !slaEscalationPolicyRoute && !slaEscalationHistoryRoute && !customerTicketSatisfactionMatch && !ticketSatisfactionReport && !ticketDetailMatch && !ticketListMatch && !customerOrdersRoute && !presenceMatch && !liveChatCollection && !customerLiveChatCurrent && !customerLiveChatDetail && !customerAiConversationList && !customerAiConversationCurrent && !customerAiConversationMessages && !customerAiEscalation && !customerAiConversationDetail && !realtimeToken && !liveChatAgentCollection && !liveChatTransferTargets && !ticketAssignmentTargets && !ticketTransferTargets && !ticketTransferMatch && !ticketClaimMatch && !ticketAssignmentHistoryMatch && !liveChatTransferHistoryMatch && !liveChatHandoffMatch && !liveChatActionMatch && !outboxMetrics && !attachmentScanMetrics && !attachmentRescanMatch && !outboxReplayMatch && !webPushRetryMatch && !aiJobMetrics && !aiJobRetryMatch && !adminAgentPresence && !agentCannedResponses && !adminCannedResponses && !adminCannedResponseMatch && !adminAgentList && !adminAgentMatch && !adminInvitations && !adminInvitationMatch && !integrationReadiness && !publicKnowledgeDisplaySettings && !adminKnowledgeDisplaySettings && !publicContactInquiries && !publicContactUploadSession && !publicContactAttachmentUpload && !adminContactInquiries && !adminContactInquiryMatch && !adminContactAttachmentMatch && !publicKnowledgeCategories && !publicKnowledgeCategoryArticlesMatch && !publicKnowledgePopular && !publicKnowledgeLatest && !publicKnowledgeFaqs && !publicKnowledgeArticles && !publicKnowledgeArticleMatch && !publicKnowledgeArticleFeedbackMatch && !publicKnowledgeArticleViewMatch && !publicKnowledgeSearchActivity && !adminKnowledgeFeedback && !adminKnowledgeAnalytics && !adminKnowledgePopular && !adminKnowledgePopularSearch && !adminKnowledgeSynonyms && !adminKnowledgeSynonymMatch && !knowledgeSearch && !knowledgeCategories && !adminKnowledgeArticles && !adminKnowledgeCategories && !adminKnowledgeCategoryOrder && !adminKnowledgeCategoryBulk && !adminKnowledgeCategoryRestoreMatch && !adminKnowledgeCategoryPermanentDeleteMatch && !adminKnowledgeCategoryMatch && !adminKnowledgeFaqs && !adminKnowledgeFaqMatch && !adminKnowledgeFaqAutosaveMatch && !adminKnowledgeFaqRevisionsMatch && !adminKnowledgeArticleMatch && !adminKnowledgeArticleRestoreMatch && !adminKnowledgeArticleRevisionsMatch && !publicInvitationAccept && !sessionExchange && !sessionStaffExchange && !sessionStaffPassword && !publicStaffSsoConfig && !publicInvitationPasswordAccept && !sessionInfo && !customerProfileRoute && !pushConfig && !pushSubscriptions && !sessionLogout && !conversationAttachmentMatch && !conversationAttachmentPolicyMatch && !attachmentDownloadMatch && !adminKnowledgeArticleAutosaveMatch) return null;

  if (publicContactInquiries) {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    const body = await readJson<{ name?: unknown; email?: unknown; subject?: unknown; message?: unknown; website?: unknown; attachmentId?: unknown; uploadToken?: unknown }>(request, 16 * 1024);
    // A filled honeypot is acknowledged without saving, keeping automated spam from learning the trap.
    if (typeof body.website === "string" && body.website.trim() !== "") {
      return jsonResponse({ data: { referenceCode: "HC-RECEIVED", status: "new" } }, { status: 201, headers: { "Cache-Control": "no-store" } });
    }
    if (body.attachmentId !== undefined || body.uploadToken !== undefined) {
      if (typeof body.attachmentId !== "string" || !/^[A-Za-z0-9-]{36}$/.test(body.attachmentId) ||
          typeof body.uploadToken !== "string" || !/^[a-f0-9]{64}$/i.test(body.uploadToken)) {
        throw new HttpError(400, "contact_attachment_link_invalid", "Choose a valid attachment before submitting the form.");
      }
    }
    const result = await createContactInquiry(env.DB, {
      name: body.name,
      email: body.email,
      subject: body.subject,
      message: body.message,
      idempotencyKey: request.headers.get("idempotency-key") ?? "",
      attachmentId: body.attachmentId,
    });
    if (typeof body.attachmentId === "string" && typeof body.uploadToken === "string") {
      await attachContactAttachment(env.DB, body.uploadToken, body.attachmentId, result.inquiry.inquiryId);
    }
    return jsonResponse({ data: result.inquiry }, { status: result.created ? 201 : 200, headers: { "Cache-Control": "no-store" } });
  }

  if (publicContactUploadSession) {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    const session = await createContactUploadSession(env.DB, request.headers.get("CF-Connecting-IP") ?? "unknown");
    return jsonResponse({ data: session }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }

  if (publicContactAttachmentUpload) {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > 5.5 * 1024 * 1024) throw new HttpError(413, "contact_attachment_size_invalid", "Attachments must be 5 MB or smaller.");
    const uploadToken = request.headers.get("x-contact-upload-token") ?? "";
    let form: FormData;
    try { form = await request.formData(); } catch { throw new HttpError(400, "contact_attachment_form_invalid", "Choose a valid attachment to upload."); }
    const file = form.get("file");
    if (typeof File === "undefined" || !(file instanceof File)) throw new HttpError(400, "contact_attachment_file_required", "Choose a file to upload.");
    const attachment = await uploadContactAttachment(env, env.DB, uploadToken, file);
    return jsonResponse({ data: attachment }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }

  if (publicKnowledgeArticleViewMatch || publicKnowledgeSearchActivity) {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    const body = await readJson<{ visitorKey?: unknown; resultCount?: unknown }>(request, 1024);
    if (typeof body.visitorKey !== "string" || body.visitorKey.length < 16 || body.visitorKey.length > 128) {
      throw new HttpError(400, "knowledge_analytics_key_invalid", "A valid anonymous analytics key is required.");
    }
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.visitorKey));
    const visitorKeyHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    if (publicKnowledgeArticleViewMatch) {
      const data = await recordKnowledgeArticleView(env.DB, publicKnowledgeArticleViewMatch[1], visitorKeyHash);
      return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
    }
    if (typeof body.resultCount !== "number") {
      throw new HttpError(400, "knowledge_analytics_result_count_invalid", "Search result count must be a whole number between 0 and 50.");
    }
    const data = await recordKnowledgeSearchActivity(env.DB, visitorKeyHash, body.resultCount);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }

  if (publicKnowledgeArticleFeedbackMatch) {
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    const slug = publicKnowledgeArticleFeedbackMatch[1];
    if (request.method === "GET") {
      const data = await getPublishedKnowledgeArticleFeedback(env.DB, slug);
      return jsonResponse({ data }, { headers: { "Cache-Control": "public, max-age=30, s-maxage=60" } });
    }
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    const body = await readJson<{ visitorKey?: unknown; helpful?: unknown; comment?: unknown }>(request, 2048);
    if (typeof body.visitorKey !== "string" || body.visitorKey.length < 16 || body.visitorKey.length > 128) {
      throw new HttpError(400, "knowledge_feedback_key_invalid", "A valid anonymous feedback key is required.");
    }
    if (typeof body.helpful !== "boolean") throw new HttpError(400, "knowledge_feedback_vote_invalid", "Choose whether this article was helpful.");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(body.visitorKey));
    const visitorKeyHash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
    const data = await submitKnowledgeArticleFeedback(env.DB, slug, {
      visitorKeyHash, helpful: body.helpful, comment: body.comment as string | undefined,
    });
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }

  if (publicKnowledgeCategories || publicKnowledgeCategoryArticlesMatch || publicKnowledgePopular || publicKnowledgeLatest || publicKnowledgeFaqs || publicKnowledgeArticles || publicKnowledgeArticleMatch || publicKnowledgeDisplaySettings) {
    if (request.method !== "GET") throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    if (publicKnowledgeDisplaySettings) {
      const data = await getKnowledgeDisplaySettings(env.DB);
      return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
    }
    if (publicKnowledgeCategories) {
      const data = await listPublishedKnowledgeCategories(env.DB);
      return jsonResponse({ data }, { headers: { "Cache-Control": "public, max-age=60, s-maxage=120" } });
    }
    if (publicKnowledgeCategoryArticlesMatch) {
      const slug = publicKnowledgeCategoryArticlesMatch[1];
      const category = await env.DB.prepare("SELECT category_id FROM support_knowledge_categories WHERE slug=? AND status='published' LIMIT 1")
        .bind(slug).first<{ category_id: string }>();
      if (!category) throw new HttpError(404, "knowledge_category_not_found", "This category could not be found.");
      const page = Number(url.searchParams.get("page") ?? "1");
      const data = await listPublishedKnowledgeCategoryArticles(env.DB, category.category_id, page, 10);
      return jsonResponse({ data }, { headers: { "Cache-Control": "public, max-age=30, s-maxage=60" } });
    }
    if (publicKnowledgePopular) {
      const rawLimit = url.searchParams.get("limit");
      const rawPage = url.searchParams.get("page");
      const limit = rawLimit === null ? 6 : Number(rawLimit);
      const page = rawPage === null ? 1 : Number(rawPage);
      if (!Number.isInteger(limit) || limit < 1 || limit > 100 ||
          !Number.isInteger(page) || page < 1 || page > 1000) {
        throw new HttpError(400, "knowledge_popular_pagination_invalid", "Choose a page from 1 to 1000 and a page size from 1 to 100.");
      }
      const [items, count] = await Promise.all([
        listPopularPublishedKnowledgeArticles(env.DB, limit, (page - 1) * limit),
        env.DB.prepare("SELECT COUNT(*) AS total FROM support_knowledge_articles WHERE status='published'")
          .first<{ total: number }>(),
      ]);
      return jsonResponse({ data: { items, total: Number(count?.total || 0), page, limit } }, {
        headers: { "Cache-Control": "public, max-age=60, s-maxage=120" },
      });
    }
    if (publicKnowledgeLatest) {
      const rawPage = url.searchParams.get("page");
      const rawLimit = url.searchParams.get("limit");
      const page = rawPage === null ? 1 : Number(rawPage);
      const limit = rawLimit === null ? 10 : Number(rawLimit);
      const data = await listLatestPublishedKnowledgeArticles(env.DB, page, limit);
      return jsonResponse({ data }, { headers: { "Cache-Control": "public, max-age=60, s-maxage=120" } });
    }
    if (publicKnowledgeFaqs) {
      const query = url.searchParams.get("q") ?? "";
      if (query.length > 200) throw new HttpError(400, "knowledge_faq_search_invalid", "FAQ search must be 200 characters or fewer.");
      const categorySlug = url.searchParams.get("category") ?? "";
      const articleSlug = url.searchParams.get("article") ?? "";
      const placement = url.searchParams.get("placement") === "contact" ? "contact" : "home";
      if (categorySlug && articleSlug) {
        throw new HttpError(400, "knowledge_faq_context_conflict", "Choose FAQs for either a category or an article.");
      }
      let categoryId: string | undefined;
      let articleId: string | undefined;
      if (categorySlug) {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(categorySlug)) {
          throw new HttpError(400, "knowledge_faq_category_invalid", "Choose a valid FAQ category.");
        }
        const category = await env.DB.prepare("SELECT category_id FROM support_knowledge_categories WHERE slug=? AND status='published' LIMIT 1")
          .bind(categorySlug).first<{ category_id: string }>();
        if (!category) return jsonResponse({ data: { items: [], total: 0 } }, { headers: { "Cache-Control": "public, max-age=30, s-maxage=60" } });
        categoryId = category.category_id;
      }
      if (articleSlug) {
        if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(articleSlug)) {
          throw new HttpError(400, "knowledge_faq_article_invalid", "Choose a valid article.");
        }
        const article = await env.DB.prepare("SELECT article_id FROM support_knowledge_articles WHERE slug=? AND status='published' LIMIT 1")
          .bind(articleSlug).first<{ article_id: string }>();
        if (!article) return jsonResponse({ data: { items: [], total: 0 } }, { headers: { "Cache-Control": "public, max-age=30, s-maxage=60" } });
        articleId = article.article_id;
      }
      const data = await listPublishedKnowledgeFaqs(env.DB, { search: query, categoryId, articleId, placement, limit: 100 });
      return jsonResponse({ data }, { headers: { "Cache-Control": "public, max-age=30, s-maxage=60" } });
    }
    if (publicKnowledgeArticleMatch) {
      const slug = publicKnowledgeArticleMatch[1];
      const article = await getPublishedKnowledgeArticleBySlug(env.DB, slug);
      if (!article) throw new HttpError(404, "knowledge_article_not_found", "This article could not be found.");
      const viewStats = await env.DB.prepare(
        "SELECT COUNT(*) AS views FROM support_knowledge_article_views WHERE article_id=?",
      ).bind(article.articleId).first<{ views: number }>();
      const readingTimeMinutes = Math.max(1, Math.ceil(article.bodyMarkdown.trim().split(/\s+/).filter(Boolean).length / 200));
      return jsonResponse({
        data: { ...article, viewCount: Number(viewStats?.views ?? 0), readingTimeMinutes },
      }, { headers: { "Cache-Control": "public, max-age=60, s-maxage=120" } });
    }
    const query = url.searchParams.get("q") ?? "";
    if (query.length > 300) throw new HttpError(400, "knowledge_search_invalid", "Search must be 300 characters or fewer.");
    const categorySlug = url.searchParams.get("category") ?? "";
    const tagSlug = url.searchParams.get("tag") ?? "";
    let categoryId: string | undefined;
    if (categorySlug) {
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(categorySlug)) throw new HttpError(400, "knowledge_category_invalid", "Choose a valid category.");
      const category = await env.DB.prepare("SELECT category_id FROM support_knowledge_categories WHERE slug=? AND status='published' LIMIT 1")
        .bind(categorySlug).first<{ category_id: string }>();
      if (!category) return jsonResponse({ data: { items: [], total: 0 } }, { headers: { "Cache-Control": "public, max-age=30" } });
      categoryId = category.category_id;
    }
    if (query || categoryId || tagSlug) {
      const displaySettings = await getKnowledgeDisplaySettings(env.DB);
      const perPage = Math.max(5, Math.min(100, displaySettings.searchResultsPerPage));
      const rawPage = url.searchParams.get("page") ?? url.searchParams.get("paged");
      const page = rawPage === null ? 1 : Number(rawPage);
      if (!Number.isSafeInteger(page) || page < 1 || page > 100000) {
        throw new HttpError(400, "knowledge_search_page_invalid", "Choose a valid search results page.");
      }
      const searchResult = await searchPublishedKnowledgeWithSuggestions(
        env.DB, query, perPage, categoryId, tagSlug || undefined, (page - 1) * perPage,
      );
      const totalPages = Math.ceil(searchResult.total / perPage);
      return jsonResponse({ data: {
        items: searchResult.items, total: searchResult.total, page, perPage, totalPages,
        ...(searchResult.suggestedQuery ? { suggestedQuery: searchResult.suggestedQuery } : {}),
      } }, { headers: { "Cache-Control": "public, max-age=30" } });
    }
    const articles = await listPublishedKnowledgeArticles(env.DB, 50);
    return jsonResponse({ data: {
      items: articles, total: articles.length, page: 1, perPage: 50, totalPages: 1,
    } }, { headers: { "Cache-Control": "public, max-age=30" } });
  }

  if (sessionInfo && request.method !== "GET") throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");

  if (sessionExchange) {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    const body = await readJson<{ assertion?: { payload?: string; signature?: string } }>(request, 12 * 1024);
    if (!body.assertion?.payload || !body.assertion.signature) {
      throw new HttpError(400, "identity_assertion_required", "A signed WordPress identity assertion is required.");
    }
    const assertion = await verifyWordPressAssertion(body.assertion as SignedWordPressAssertion, {
      secret: env.WP_ASSERTION_HMAC_SECRET ?? "",
      issuer: env.WP_ASSERTION_ISSUER ?? "",
      audience: env.WP_ASSERTION_AUDIENCE ?? "",
    });
    const session = await exchangeCustomerIdentity(env.DB, assertion, Number(env.SUPPORT_SESSION_TTL_SECONDS ?? 3600));
    return jsonResponse({ data: { principalId: session.principalId,
      expiresAt: session.expiresAt, created: session.created } }, {
      status: session.created ? 201 : 200,
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": supportSessionSetCookie(session.sessionToken, session.expiresAt),
      },
    });
  }
  if (publicStaffSsoConfig && request.method === "GET") {
    let loginUrl: string | null = null;
    if (env.STAFF_SSO_LOGIN_URL) {
      try {
        const parsed = new URL(env.STAFF_SSO_LOGIN_URL);
        if (parsed.protocol === "https:" && !parsed.username && !parsed.password) loginUrl = parsed.toString();
      } catch { /* Invalid SSO configuration remains disabled. */ }
    }
    return jsonResponse({ data: { enabled: Boolean(loginUrl), loginUrl } }, { headers: { "Cache-Control": "no-store" } });
  }

  if ((sessionStaffPassword && (request.method === "POST" || request.method === "PUT"))
      || (publicInvitationPasswordAccept && request.method === "POST")) {
    throw new HttpError(410, "sso_only_staff_authentication", "HelpCenter staff authentication uses your main-site WordPress single sign-on. Local staff passwords are no longer supported.");
  }

  if (sessionStaffExchange) {
    if (request.method !== "POST") throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    const body = await readJson<{ assertion?: { payload?: string; signature?: string } }>(request, 12 * 1024);
    if (!body.assertion?.payload || !body.assertion.signature) {
      throw new HttpError(400, "identity_assertion_required", "A signed WordPress identity assertion is required.");
    }
    const assertion = await verifyWordPressAssertion(body.assertion as SignedWordPressAssertion, {
      secret: env.WP_ASSERTION_HMAC_SECRET ?? "",
      issuer: env.WP_ASSERTION_ISSUER ?? "",
      audience: env.WP_ASSERTION_AUDIENCE ?? "",
    });
    const eligible = await env.DB.prepare(
      `SELECT p.principal_id
         FROM support_principals p
         JOIN external_identities x ON x.principal_id=p.principal_id
         JOIN principal_roles r ON r.principal_id=p.principal_id
        WHERE x.provider='wordpress' AND x.external_subject=?
          AND p.status='active' AND r.revoked_at IS NULL
          AND r.role IN ('agent','supervisor','admin')
        LIMIT 1`,
    ).bind(assertion.sub).first<{ principal_id: string }>();
    if (!eligible) {
      throw new HttpError(403, "staff_identity_not_active", "This WordPress account does not have an active HelpCenter staff role. Accept a staff invitation first.");
    }
    const session = await issueSessionFromAssertion(
      env.DB, assertion, Number(env.SUPPORT_SESSION_TTL_SECONDS ?? 3600),
    );
    return jsonResponse({ data: { principalId: session.principalId, expiresAt: session.expiresAt } }, {
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": supportSessionSetCookie(session.token, session.expiresAt),
      },
    });
  }


  if (publicInvitationAccept && request.method === "POST") {
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    const body = await readJson<{ token?: string; assertion?: { payload?: string; signature?: string } }>(request, 12 * 1024);
    if (!body.token || !body.assertion?.payload || !body.assertion.signature) {
      throw new HttpError(400, "invitation_activation_fields_required", "The invitation token and signed identity assertion are required.");
    }
    const assertion = await verifyWordPressAssertion(body.assertion as SignedWordPressAssertion, {
      secret: env.WP_ASSERTION_HMAC_SECRET ?? "",
      issuer: env.WP_ASSERTION_ISSUER ?? "",
      audience: env.WP_ASSERTION_AUDIENCE ?? "",
    });
    const activated = await acceptStaffInvitation(env.DB, { token: body.token, assertion });
    return jsonResponse({ data: { principalId: activated.principalId, role: activated.role,
      expiresAt: activated.expiresAt } }, { status: 201,
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": supportSessionSetCookie(activated.sessionToken, activated.expiresAt),
      } });
  }

  if (sessionLogout && request.method === "POST") {
    if (!env.DB) throw new HttpError(503, "database_not_configured", "The support database is not configured.");
    const session = await authenticateSupportSession(env.DB, readSupportSessionToken(request));
    const body = await readJson<{ endpoint?: unknown }>(request, 4096);
    if (body.endpoint !== undefined && typeof body.endpoint !== "string") {
      throw new HttpError(400, "invalid_push_endpoint", "The browser push endpoint is invalid.");
    }
    const result = await revokeSupportSessionAndDevicePush(env.DB, session, body.endpoint);
    return jsonResponse({ data: { signedOut: true, pushRevoked: result.pushRevoked } }, { headers: { "Cache-Control": "no-store", "Set-Cookie": supportSessionClearCookie() } });
  }

  const { database, context } = await auth(request, env);
  if (customerOrdersRoute && request.method === "GET") {
    requireAnyRole(context as never, ["customer"]);
    return jsonResponse({ data: await listWordPressCustomerOrders(database, env, context.principalId) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (customerOrdersRoute) throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
  if (workspaceProfileSettingsRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({ data: await getWorkspaceSettings(database) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (workspaceProfileSettingsRoute && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{ organizationName?: unknown; supportEmail?: unknown; supportWebsite?: unknown; supportPhone?: unknown; liveChatUrl?: unknown; ticketsEnabled?: unknown; showContactFaqs?: unknown; timezone?: unknown; expectedVersion?: unknown }>(request, 4096);
    const settings = await updateWorkspaceSettings(database, { ...body, actorPrincipalId: context.principalId });
    return jsonResponse({ data: settings }, { headers: { "Cache-Control": "no-store" } });
  }
  if (integrationReadiness && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    return jsonResponse({ data: getIntegrationReadiness(env) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (knowledgeCategories && request.method === "GET") {
    if (!context.roles.some(role => ["customer", "agent", "supervisor", "admin"].includes(role))) {
      throw new HttpError(403, "knowledge_categories_forbidden", "You cannot browse the support knowledge base.");
    }
    const data = await listPublishedKnowledgeCategories(database);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeCategoryOrder && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{ categoryIds?: unknown }>(request, 16 * 1024);
    const data = await reorderKnowledgeCategories(database, body.categoryIds, context.principalId);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeCategoryBulk && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{ categoryIds?: unknown; action?: unknown }>(request, 16 * 1024);
    const data = await bulkUpdateKnowledgeCategories(database, body.categoryIds, body.action, context.principalId);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeCategoryRestoreMatch && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    await restoreKnowledgeCategory(database, adminKnowledgeCategoryRestoreMatch[1], context.principalId);
    return jsonResponse({ data: { restored: true, status: "draft" } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeCategoryPermanentDeleteMatch && request.method === "DELETE") {
    requireAnyRole(context as never, ["admin"]);
    await permanentlyDeleteKnowledgeCategory(database, adminKnowledgeCategoryPermanentDeleteMatch[1], context.principalId);
    return jsonResponse({ data: { deleted: true } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeCategories && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const data = await listKnowledgeCategories(database, {
      status: url.searchParams.get("status") ?? "all",
      search: url.searchParams.get("q") ?? "",
    });
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeCategories && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<KnowledgeCategoryRequestBody>(request, 8 * 1024);
    const category = await createKnowledgeCategory(database, body, context.principalId);
    return jsonResponse({ data: category }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeCategoryMatch && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<KnowledgeCategoryRequestBody>(request, 8 * 1024);
    const category = await updateKnowledgeCategory(database, adminKnowledgeCategoryMatch[1], body, context.principalId);
    return jsonResponse({ data: category }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeCategoryMatch && request.method === "DELETE") {
    requireAnyRole(context as never, ["admin"]);
    await archiveKnowledgeCategory(database, adminKnowledgeCategoryMatch[1], context.principalId);
    return jsonResponse({ data: { archived: true } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeFaqRevisionsMatch && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const revisions = await listKnowledgeFaqRevisions(
      database, adminKnowledgeFaqRevisionsMatch[1], Number(url.searchParams.get("limit") ?? 50),
    );
    return jsonResponse({ data: { items: revisions } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminContactAttachmentMatch && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    return readContactAttachment(env, database, adminContactAttachmentMatch[1], adminContactAttachmentMatch[2]);
  }
  if (adminContactInquiries) {
    requireAnyRole(context as never, ["admin"]);
    if (request.method !== "GET") {
      throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    }
    const data = await listContactInquiries(database, {
      status: url.searchParams.get("status") ?? "all",
      search: url.searchParams.get("q") ?? "",
      limit: Number(url.searchParams.get("limit") ?? 100),
    });
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminContactInquiryMatch) {
    requireAnyRole(context as never, ["admin"]);
    if (request.method !== "PATCH") {
      throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
    }
    const body = await readJson<{ status?: unknown; expectedVersion?: unknown }>(request, 2048);
    const data = await updateContactInquiryStatus(database, adminContactInquiryMatch[1], body);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeFaqs && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const data = await listKnowledgeFaqs(database, {
      status: url.searchParams.get("status") ?? "all",
      search: url.searchParams.get("q") ?? "",
      categoryId: url.searchParams.get("categoryId") ?? undefined,
      articleId: url.searchParams.get("articleId") ?? undefined,
      placement: url.searchParams.get("placement") ?? "all",
      limit: Number(url.searchParams.get("limit") ?? 100),
    });
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeFaqAutosaveMatch && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const autosave = await getKnowledgeFaqAutosave(database, adminKnowledgeFaqAutosaveMatch[1], context.principalId);
    return jsonResponse({ data: autosave }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeFaqAutosaveMatch && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{ baseVersion?: number; fields?: unknown }>(request, 96 * 1024);
    const autosave = await saveKnowledgeFaqAutosave(database, adminKnowledgeFaqAutosaveMatch[1],
      Number(body.baseVersion ?? 0), body.fields, context.principalId);
    return jsonResponse({ data: autosave }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeFaqAutosaveMatch && request.method === "DELETE") {
    requireAnyRole(context as never, ["admin"]);
    await deleteKnowledgeFaqAutosave(database, adminKnowledgeFaqAutosaveMatch[1], context.principalId);
    return jsonResponse({ data: { deleted: true } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeFaqs && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<KnowledgeFaqRequestBody>(request, 16 * 1024);
    const faq = await createKnowledgeFaq(database, body, context.principalId);
    return jsonResponse({ data: faq }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeFaqMatch && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<KnowledgeFaqRequestBody>(request, 16 * 1024);
    const faq = await updateKnowledgeFaq(database, adminKnowledgeFaqMatch[1], body, context.principalId);
    return jsonResponse({ data: faq }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeFaqMatch && request.method === "DELETE") {
    requireAnyRole(context as never, ["admin"]);
    await archiveKnowledgeFaq(database, adminKnowledgeFaqMatch[1], context.principalId);
    return jsonResponse({ data: { archived: true } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (knowledgeSearch && request.method === "GET") {
    if (!context.roles.some(role => ["customer", "agent", "supervisor", "admin"].includes(role))) {
      throw new HttpError(403, "knowledge_search_forbidden", "You cannot search the support knowledge base.");
    }
    const query = url.searchParams.get("q") ?? "";
    if (query.length > 300) throw new HttpError(400, "knowledge_search_invalid", "Search must be 300 characters or fewer.");
    const items = await searchPublishedKnowledge(database, query, 50, url.searchParams.get("categoryId") ?? undefined);
    return jsonResponse({ data: { items } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeArticleAutosaveMatch && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const autosave = await getKnowledgeArticleAutosave(database, adminKnowledgeArticleAutosaveMatch[1], context.principalId);
    return jsonResponse({ data: autosave }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeArticleAutosaveMatch && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{ baseVersion?: number; fields?: unknown }>(request, 96 * 1024);
    const autosave = await saveKnowledgeArticleAutosave(database, adminKnowledgeArticleAutosaveMatch[1],
      Number(body.baseVersion ?? 0), body.fields, context.principalId);
    return jsonResponse({ data: autosave }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeArticleAutosaveMatch && request.method === "DELETE") {
    requireAnyRole(context as never, ["admin"]);
    await deleteKnowledgeArticleAutosave(database, adminKnowledgeArticleAutosaveMatch[1], context.principalId);
    return jsonResponse({ data: { deleted: true } }, { headers: { "Cache-Control": "no-store" } });
  }

  if (adminKnowledgeArticleRevisionsMatch && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const revisions = await listKnowledgeArticleRevisions(
      database,
      adminKnowledgeArticleRevisionsMatch[1],
      Number(url.searchParams.get("limit") ?? 50),
    );
    return jsonResponse({ data: { items: revisions } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeFeedback && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const data = await listKnowledgeArticleFeedback(database, Number(url.searchParams.get("limit") ?? 200));
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeAnalytics && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const days = Number(url.searchParams.get("days") ?? 30);
    const data = await getKnowledgeAnalytics(database, days);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgePopularSearch && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const items = await searchPublishedArticlesForPopular(database, url.searchParams.get("q") ?? "");
    return jsonResponse({ data: { items, total: items.length } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeDisplaySettings && request.method === "GET") {
    requireAnyRole(context as never, ["admin", "supervisor"]);
    return jsonResponse({ data: await getKnowledgeDisplaySettings(database) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeDisplaySettings && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<Record<string, unknown>>(request, 4096);
    const settings = await updateKnowledgeDisplaySettings(database, { ...body, actorPrincipalId: context.principalId });
    return jsonResponse({ data: settings }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgePopular && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const items = await listCuratedPopularArticles(database);
    return jsonResponse({ data: { items, total: items.length, max: 100 } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgePopular && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{ ids?: unknown }>(request, 16 * 1024);
    const data = await replaceCuratedPopularArticles(database, body.ids);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeSynonyms && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    return jsonResponse({ data: { items: await listKnowledgeSearchSynonyms(database) } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeSynonyms && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{ canonicalTerm?: unknown; synonyms?: unknown; status?: unknown }>(request, 4096);
    const data = await createKnowledgeSearchSynonym(database, body, context.principalId);
    return jsonResponse({ data }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeSynonymMatch && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{ canonicalTerm?: unknown; synonyms?: unknown; status?: unknown }>(request, 4096);
    const data = await updateKnowledgeSearchSynonym(database, adminKnowledgeSynonymMatch[1], body, context.principalId);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeSynonymMatch && request.method === "DELETE") {
    requireAnyRole(context as never, ["admin"]);
    await deleteKnowledgeSearchSynonym(database, adminKnowledgeSynonymMatch[1]);
    return jsonResponse({ data: { deleted: true } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeArticles && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const data = await listKnowledgeArticles(database, {
      status: url.searchParams.get("status") ?? "all",
      search: url.searchParams.get("q") ?? "",
      limit: Number(url.searchParams.get("limit") ?? 10),
      page: Number(url.searchParams.get("page") ?? 1),
      categoryId: url.searchParams.get("categoryId") ?? undefined,
      sortBy: url.searchParams.get("sortBy") ?? "last_action",
      sortDirection: url.searchParams.get("sortDirection") ?? "desc",
    });
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeArticles && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<KnowledgeArticleRequestBody>(request, 24 * 1024);
    const article = await createKnowledgeArticle(database, {
      title: body.title as string, summary: body.summary, bodyMarkdown: body.bodyMarkdown as string,
      category: body.category, categoryIds: body.categoryIds, tags: body.tags, status: body.status, metaTitle: body.metaTitle,
      metaDescription: body.metaDescription, metaKeywords: body.metaKeywords,
      schemaType: body.schemaType, robotsMeta: body.robotsMeta, sortOrder: body.sortOrder, slug: body.slug,
    }, context.principalId);
    return jsonResponse({ data: article }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeArticleMatch && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<KnowledgeArticleRequestBody>(request, 24 * 1024);
    const article = await updateKnowledgeArticle(database, adminKnowledgeArticleMatch[1], {
      title: body.title as string, summary: body.summary, bodyMarkdown: body.bodyMarkdown as string,
      category: body.category, categoryIds: body.categoryIds, tags: body.tags, status: body.status, metaTitle: body.metaTitle,
      metaDescription: body.metaDescription, metaKeywords: body.metaKeywords,
      schemaType: body.schemaType, robotsMeta: body.robotsMeta, sortOrder: body.sortOrder, slug: body.slug,
      expectedVersion: body.expectedVersion,
    }, context.principalId);
    return jsonResponse({ data: article }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeArticleMatch && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    const article = await getKnowledgeArticleById(database, adminKnowledgeArticleMatch[1]);
    if (!article) throw new HttpError(404, "knowledge_article_not_found", "The knowledge article was not found.");
    return jsonResponse({ data: article }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeArticleRestoreMatch && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const article = await restoreKnowledgeArticle(database, adminKnowledgeArticleRestoreMatch[1], context.principalId);
    return jsonResponse({ data: article }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminKnowledgeArticleMatch && request.method === "DELETE") {
    requireAnyRole(context as never, ["admin"]);
    await archiveKnowledgeArticle(database, adminKnowledgeArticleMatch[1], context.principalId);
    return jsonResponse({ data: { archived: true } }, { headers: { "Cache-Control": "no-store" } });
  }

  if (sessionInfo) {
    return jsonResponse({ data: {
      principalId: context.principalId,
      principalType: context.principalType,
      roles: context.roles,
    } }, { headers: { "Cache-Control": "no-store" } });
  }


  if (customerProfileRoute && request.method === "GET") {
    requireAnyRole(context as never, ["customer"]);
    if (context.principalType !== "customer") throw new HttpError(403, "customer_only", "Only customers can view this profile.");
    const profile = await database.prepare(
      `SELECT display_name AS displayName, email_normalized AS email, status, created_at AS createdAt
         FROM support_principals WHERE principal_id=? AND principal_type='customer' LIMIT 1`,
    ).bind(context.principalId).first<{displayName:string|null;email:string|null;status:string;createdAt:string}>();
    if (!profile) throw new HttpError(404, "customer_profile_not_found", "The customer profile could not be found.");
    return jsonResponse({data:profile},{headers:{"Cache-Control":"no-store"}});
  }

  if (slaPolicyHistoryRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const data=await getSupportSlaPolicyHistory(database,Number(url.searchParams.get("limit")??50));
    return jsonResponse({data},{headers:{"Cache-Control":"no-store"}});
  }
  if (slaPolicyRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({data:{targets:await getSupportSlaPolicy(database)}},{headers:{"Cache-Control":"no-store"}});
  }
  if (slaPolicyRoute && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body=await readJson<{targets?:Array<{priority:string;firstResponseMinutes:number;resolutionMinutes:number}>}>(request,4096);
    if(!body.targets)throw new HttpError(400,"sla_targets_required","SLA targets are required.");
    const targets=await updateSupportSlaPolicy(database,{targets:body.targets,actorPrincipalId:context.principalId});
    return jsonResponse({data:{targets}},{headers:{"Cache-Control":"no-store"}});
  }
  if (slaPreviewRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const priority=url.searchParams.get("priority")??"normal";
    const createdAt=url.searchParams.get("createdAt")??"";
    if(!SUPPORT_SLA_PRIORITIES.includes(priority as typeof SUPPORT_SLA_PRIORITIES[number]))throw new HttpError(400,"invalid_sla_priority","Select a valid ticket priority.");
    if(!createdAt||!Number.isFinite(Date.parse(createdAt)))throw new HttpError(400,"invalid_ticket_timestamp","Provide a valid ticket creation timestamp.");
    const deadlines=await readTicketSlaDeadlineSnapshot(database,priority as typeof SUPPORT_SLA_PRIORITIES[number],new Date(createdAt).toISOString());
    const hours=await getSupportBusinessHours(database);
    return jsonResponse({data:{priority,createdAt:new Date(createdAt).toISOString(),...deadlines,businessHoursEnabled:hours.enabled,timezone:hours.timezone}},{headers:{"Cache-Control":"no-store"}});
  }
  if (slaBusinessHoursRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({data:await getSupportBusinessHours(database)},{headers:{"Cache-Control":"no-store"}});
  }
  if (slaBusinessHoursRoute && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body=await readJson<{enabled?:boolean;timezone?:string;weekdays?:number[];startTime?:string;endTime?:string;holidays?:string[]}>(request,16384);
    if(body.enabled===undefined||!body.timezone||!body.weekdays||!body.startTime||!body.endTime||!body.holidays)throw new HttpError(400,"business_hours_required","Complete business-hours settings are required.");
    const hours=await updateSupportBusinessHours(database,{hours:{enabled:body.enabled,timezone:body.timezone,weekdays:body.weekdays,startTime:body.startTime,endTime:body.endTime,holidays:body.holidays},actorPrincipalId:context.principalId});
    return jsonResponse({data:hours},{headers:{"Cache-Control":"no-store"}});
  }
  if (slaEscalationPolicyRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({data:await getSupportSlaEscalationPolicy(database)},{headers:{"Cache-Control":"no-store"}});
  }
  if (slaEscalationPolicyRoute && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body=await readJson<{enabled?:boolean;warningMinutes?:number;notifyOnBreach?:boolean;levels?:unknown}>(request,4096);
    if(body.enabled===undefined||body.warningMinutes===undefined||body.notifyOnBreach===undefined||body.levels===undefined)throw new HttpError(400,"sla_escalation_policy_required","Complete SLA escalation settings are required.");
    return jsonResponse({data:await updateSupportSlaEscalationPolicy(database,{enabled:body.enabled,warningMinutes:body.warningMinutes,notifyOnBreach:body.notifyOnBreach,levels:body.levels,actorPrincipalId:context.principalId})},{headers:{"Cache-Control":"no-store"}});
  }
  if (slaEscalationHistoryRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({data:await listSupportTicketSlaEscalations(database,{search:url.searchParams.get("search")??"",limit:Number(url.searchParams.get("limit")??"50")})},{headers:{"Cache-Control":"no-store"}});
  }
  if (slaAnalyticsRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const days=Number(url.searchParams.get("days")??"30");
    return jsonResponse({data:await getSupportTicketSlaAnalytics(database,{days})},{headers:{"Cache-Control":"no-store"}});
  }
  if (slaBreachesRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const result=await listSupportTicketSlaBreaches(database,{metric:url.searchParams.get("metric")??"all",search:url.searchParams.get("search")??"",limit:Number(url.searchParams.get("limit")??"50")});
    return jsonResponse({data:result},{headers:{"Cache-Control":"no-store"}});
  }
  if (customerTicketSatisfactionMatch && request.method === "GET") {
    requireAnyRole(context as never, ["customer"]);
    if (context.principalType !== "customer") throw new HttpError(403, "customer_only", "Only customers can view their ticket satisfaction response.");
    const result = await getTicketSatisfaction(database, customerTicketSatisfactionMatch[1], context.principalId);
    return jsonResponse({ data: result ?? null }, { headers: { "Cache-Control": "no-store" } });
  }
  if (customerTicketSatisfactionMatch && request.method === "POST") {
    requireAnyRole(context as never, ["customer"]);
    if (context.principalType !== "customer") throw new HttpError(403, "customer_only", "Only customers can submit ticket satisfaction feedback.");
    const body = await readJson<{ rating?: unknown; comment?: unknown }>(request, 4096);
    if (typeof body.rating !== "number" || !Number.isInteger(body.rating) || body.rating < 1 || body.rating > 5) {
      throw new HttpError(400, "ticket_satisfaction_rating_invalid", "Choose a rating from 1 to 5.");
    }
    if (body.comment !== undefined && (typeof body.comment !== "string" || body.comment.trim().length > 2000)) {
      throw new HttpError(400, "ticket_satisfaction_comment_invalid", "Feedback comments must be 2,000 characters or fewer.");
    }
    const result = await submitTicketSatisfaction(database, {
      ticketId: customerTicketSatisfactionMatch[1],
      customerPrincipalId: context.principalId,
      rating: body.rating,
      comment: body.comment as string | undefined,
      actorPrincipalId: context.principalId,
    });
    return jsonResponse({ data: result }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }
  if (ticketSatisfactionReport && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const result = await listTicketSatisfaction(database, {
      rating: url.searchParams.get("rating") ?? "all",
      search: url.searchParams.get("search") ?? "",
      limit: Number(url.searchParams.get("limit") ?? "100"),
    });
    return jsonResponse({ data: result }, { headers: { "Cache-Control": "no-store" } });
  }

  if (qualityReviewCollection && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const result=await listTicketQualityReviews(database,{status:url.searchParams.get("status")??"all",search:url.searchParams.get("search")??"",limit:Number(url.searchParams.get("limit")??"50")});
    return jsonResponse({data:result},{headers:{"Cache-Control":"no-store"}});
  }
  if (qualityReviewCollection && request.method === "POST") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const body=await readJson<{ticketId?:string;reviewerPrincipalId?:string|null}>(request,4096);
    if(!body.ticketId)throw new HttpError(400,"ticket_id_required","A ticket ID is required.");
    const result=await createTicketQualityReview(database,{ticketId:body.ticketId,reviewerPrincipalId:body.reviewerPrincipalId,actorPrincipalId:context.principalId});
    return jsonResponse({data:result},{status:201});
  }
  if (qualityReviewMatch && request.method === "PUT") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const body=await readJson<{reviewerPrincipalId?:string|null;status?:"pending"|"in_review"|"completed";score?:number|null;outcome?:"pass"|"coaching"|"escalate"|null;notes?:string|null}>(request,8192);
    const result=await updateTicketQualityReview(database,{reviewId:qualityReviewMatch[1],actorPrincipalId:context.principalId,...body});
    return jsonResponse({data:result});
  }

  if (retentionPolicyRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({data:await getSupportRetentionPolicy(database)},{headers:{"Cache-Control":"no-store"}});
  }
  if (retentionPolicyRoute && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body=await readJson<{retentionDays?:number}>(request,2048);
    if(body.retentionDays===undefined)throw new HttpError(400,"retention_days_required","Retention days are required.");
    const policy=await updateSupportRetentionPolicy(database,{retentionDays:body.retentionDays,actorPrincipalId:context.principalId});
    return jsonResponse({data:policy},{headers:{"Cache-Control":"no-store"}});
  }
  if (retentionPreviewRoute && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const result=await previewSupportTicketRetention(database,{limit:Number(url.searchParams.get("limit")??"50")});
    return jsonResponse({data:result},{headers:{"Cache-Control":"no-store"}});
  }

  if (retentionHoldHistory && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const result = await listSupportTicketRetentionHistory(database, {search:url.searchParams.get("search")??"",before:url.searchParams.get("before"),beforeId:url.searchParams.get("beforeId"),limit:Number(url.searchParams.get("limit")??"25")});
    return jsonResponse({ data: result }, { headers: { "Cache-Control": "no-store" } });
  }

  if (retentionHoldList && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const status = url.searchParams.get("status") ?? "all";
    const search = url.searchParams.get("search") ?? "";
    const before = url.searchParams.get("before");
    const beforeId = url.searchParams.get("beforeId");
    const limit = Number(url.searchParams.get("limit") ?? "25");
    const result = await listSupportTicketRetentionHolds(database, { status, search, before, beforeId, limit });
    return jsonResponse({ data: result }, { headers: { "Cache-Control": "no-store" } });
  }

  if (adminInvitations && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    return jsonResponse({ data: { items: await listStaffInvitations(database) } });
  }
  if (adminInvitations && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{ email?: string; displayName?: string; role?: "agent"|"supervisor"|"admin" }>(request, 4096);
    if (!body.email || !body.displayName || !body.role) throw new HttpError(400, "staff_invitation_fields_required", "Email, display name and role are required.");
    const invitation = await createStaffInvitation(database, { email: body.email, displayName: body.displayName, role: body.role, actorPrincipalId: context.principalId });
    return jsonResponse({ data: { ...invitation, activationPath: "/staff-activate.html?token=" + encodeURIComponent(invitation.token) } }, { status: 201 });
  }
  if (adminInvitationMatch && request.method === "DELETE") {
    requireAnyRole(context as never, ["admin"]);
    await revokeStaffInvitation(database, adminInvitationMatch[1], context.principalId);
    return jsonResponse({ data: { revoked: true } });
  }

  if (agentCannedResponses && request.method === "GET") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    return jsonResponse({ data: { items: await listSupportCannedResponses(database, false) } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminCannedResponses && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({ data: { items: await listSupportCannedResponses(database, true) } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminCannedResponses && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{title?:unknown;category?:unknown;body?:unknown}>(request, 8192);
    return jsonResponse({ data: await createSupportCannedResponse(database, {title:body.title,category:body.category,body:body.body,actorPrincipalId:context.principalId}) }, { status: 201 });
  }
  if (adminCannedResponseMatch && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{title?:unknown;category?:unknown;body?:unknown;expectedVersion?:unknown}>(request, 8192);
    return jsonResponse({ data: await updateSupportCannedResponse(database, {responseId:adminCannedResponseMatch[1],title:body.title,category:body.category,body:body.body,expectedVersion:body.expectedVersion,actorPrincipalId:context.principalId}) });
  }
  if (adminCannedResponseMatch && request.method === "DELETE") {
    requireAnyRole(context as never, ["admin"]);
    return jsonResponse({ data: await archiveSupportCannedResponse(database,adminCannedResponseMatch[1],context.principalId) });
  }

  if (adminAgentList && request.method === "GET") {
    requireAnyRole(context as never, ["admin"]);
    return jsonResponse({ data: { items: await listAdminAgents(database) } });
  }
  if (adminAgentMatch && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{ role?: "agent"|"supervisor"|"admin"; status?: "active"|"suspended"; maxActiveTickets?: number }>(request, 4096);
    if (!body.role || !body.status) throw new HttpError(400,"agent_update_required","Role and account status are required.");
    await updateAdminAgent(database,{targetPrincipalId:adminAgentMatch[1],actorPrincipalId:context.principalId,role:body.role,status:body.status,maxActiveTickets:body.maxActiveTickets});
    try { await dispatchWaitingSupportTickets(database); }
    catch { console.error("Ticket queue dispatch failed after an administrator changed agent capacity or access."); }
    try { await dispatchWaitingLiveChats(database, new Date(), 40); }
    catch { console.error("Live-chat queue dispatch failed after an administrator changed agent access."); }
    return jsonResponse({ data: { updated: true } });
  }
  if (adminAgentPresence && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({ data: { items: await listSupervisorAgentPresence(database) } });
  }

  if (attachmentScanMetrics && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? 25 : Number(rawLimit);
    const summary = await getSupportAttachmentScanSummary(database, { now: new Date(), limit });
    return jsonResponse({ data: { ...summary, scannerConfigured: Boolean(env.ATTACHMENT_SCANNER) } }, {
      headers: { "Cache-Control": "no-store" },
    });
  }

  if (attachmentRescanMatch && request.method === "POST") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({ data: await rescanSupportAttachment(database, {
      attachmentId: attachmentRescanMatch[1], actorPrincipalId: context.principalId,
    }) }, { status: 202, headers: { "Cache-Control": "no-store" } });
  }

  if (outboxMetrics && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({ data: await getOutboxOperationsSummary(database) });
  }

  if (aiJobMetrics && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({ data: await getAiResponseJobSummary(database) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (aiJobRetryMatch && request.method === "POST") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({ data: await retryAiResponseJobManually(database, {
      jobId: aiJobRetryMatch[1], actorPrincipalId: context.principalId,
    }) });
  }

  if (webPushRetryMatch && request.method === "POST") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({ data: await retryDeadWebPushDelivery(database, {
      eventId: webPushRetryMatch[1], subscriptionId: webPushRetryMatch[2], actorPrincipalId: context.principalId,
    }) });
  }

  if (outboxReplayMatch && request.method === "POST") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    return jsonResponse({ data: await replayDeadOutboxEvent(database, { eventId: outboxReplayMatch[1], actorPrincipalId: context.principalId }) });
  }

  if (realtimeToken && request.method === "POST") {
    if (!["customer", "agent", "admin"].includes(context.principalType) || !context.roles.some(role => ["customer", "agent", "supervisor", "admin"].includes(role))) {
      throw new HttpError(403, "realtime_access_denied", "This account cannot subscribe to support updates.");
    }
    if (!env.ABLY_API_KEY || !/^[^:]+:[^:]+$/.test(env.ABLY_API_KEY)) {
      throw new HttpError(503, "realtime_not_configured", "Realtime delivery is not configured.");
    }
    const [keyName, keySecret] = env.ABLY_API_KEY.split(":", 2);
    const capability = JSON.stringify({ ["support:principal:" + context.principalId]: ["subscribe"] });
    let upstream: Response;
    try {
      upstream = await fetch("https://rest.ably.io/keys/" + encodeURIComponent(keyName) + "/requestToken", {
        method: "POST",
        headers: { "authorization": "Basic " + btoa(keyName + ":" + keySecret), "content-type": "application/json" },
        body: JSON.stringify({ clientId: context.principalId, capability, ttl: ABLY_SUPPORT_TOKEN_TTL_MS }),
      });
    } catch {
      throw new HttpError(503, "realtime_token_unavailable", "A realtime session could not be created.");
    }
    if (!upstream.ok) throw new HttpError(503, "realtime_token_unavailable", "A realtime session could not be created.");
    const token = await upstream.json() as { token?: string; expires?: number; capability?: string; clientId?: string };
    if (typeof token.token !== "string" || token.clientId !== context.principalId) {
      throw new HttpError(503, "realtime_token_invalid", "The realtime provider returned an invalid session.");
    }
    return jsonResponse({ data: { token: token.token, expiresAt: token.expires ?? null, clientId: context.principalId, channel: "support:principal:" + context.principalId } }, { headers: { "cache-control": "no-store" } });
  }

  if (customerLiveChatDetail && request.method === "GET") {
    requireAnyRole(context as never, ["customer"]);
    const chat = await getCustomerLiveChatById(database, context.principalId, customerLiveChatDetail[1]);
    return jsonResponse({ data: chat }, { headers: { "Cache-Control": "no-store" } });
  }

  if (customerLiveChatCurrent && request.method === "GET") {
    requireAnyRole(context as never, ["customer"]);
    return jsonResponse({ data: await getCustomerCurrentLiveChat(database, context.principalId) });
  }

  if (customerAiConversationMessages && request.method === "POST") {
    requireAnyRole(context as never, ["customer"]);
    const conversationId = customerAiConversationMessages[1];
    const body = await readJson<{ content?: string; clientMessageId?: string }>(request, 24_000);
    const content = typeof body.content === "string" ? body.content.trim() : "";
    if (!content) throw new HttpError(400, "message_content_required", "A message cannot be empty.");
    const clientMessageId = body.clientMessageId ?? request.headers.get("idempotency-key") ?? undefined;
    const conversation = await database.prepare(
      `SELECT conversation_id FROM support_conversations
        WHERE conversation_id = ? AND principal_id = ? AND conversation_type = 'ai' AND status = 'active'
        LIMIT 1`,
    ).bind(conversationId, context.principalId).first<{ conversation_id: string }>();
    if (!conversation) throw new HttpError(404, "ai_conversation_not_found", "The active AI conversation was not found.");
    const saved = await appendSupportMessage(database, {
      conversationId, senderPrincipalId: context.principalId, senderType: "customer",
      content, clientMessageId,
    });
    return jsonResponse({ data: saved }, { status: saved.duplicate ? 200 : 201, headers: { "Cache-Control": "no-store" } });
  }

  if (customerAiEscalation && request.method === "POST") {
    requireAnyRole(context as never, ["customer"]);
    const body = await readJson<{ subject?: string }>(request, 4096);
    const subject = typeof body.subject === "string" ? body.subject.trim().slice(0,160) : "Help from AI chat";
    const created = await createLiveChatRequest(database, {
      customerPrincipalId: context.principalId,
      subject: subject || "Help from AI chat",
      idempotencyKey: request.headers.get("idempotency-key") ?? "",
      originAiConversationId: customerAiEscalation[1],
    });
    const routed = created.status === "waiting"
      ? await routeWaitingLiveChat(database, created.liveChatId)
      : { status: created.status, assignedAgentPrincipalId: created.assignedAgentPrincipalId };
    return jsonResponse({ data: { ...created, status: routed.status, assignedAgentPrincipalId: routed.assignedAgentPrincipalId } },
      { status: created.created ? 201 : 200, headers: { "Cache-Control": "no-store" } });
  }

  if (customerAiConversationCurrent && request.method === "POST") {
    requireAnyRole(context as never, ["customer"]);
    const conversation = await getOrCreateActiveAiConversation(database, context.principalId);
    return jsonResponse({ data: conversation }, { status: conversation.created ? 201 : 200, headers: { "Cache-Control": "no-store" } });
  }

  // AI history is intentionally separate from human chats and ticket transcripts.
  if (customerAiConversationDetail && request.method === "GET") {
    requireAnyRole(context as never, ["customer"]);
    const conversationId = customerAiConversationDetail[1];
    const conversation = await database.prepare(
      `SELECT conversation_id AS conversationId, title, status,
              message_count AS messageCount, last_committed_sequence AS lastCommittedSequence,
              created_at AS createdAt, updated_at AS updatedAt
         FROM support_conversations
        WHERE conversation_id = ? AND principal_id = ? AND conversation_type = 'ai'
        LIMIT 1`,
    ).bind(conversationId, context.principalId).first<{
      conversationId: string; title: string; status: string; messageCount: number;
      lastCommittedSequence: number; createdAt: string; updatedAt: string;
    }>();
    if (!conversation) throw new HttpError(404, "ai_conversation_not_found", "The AI conversation was not found.");
    const rawAfter = url.searchParams.get("after");
    const rawLimit = url.searchParams.get("limit");
    const afterSequence = rawAfter === null ? 0 : Number(rawAfter);
    const limit = rawLimit === null ? 50 : Number(rawLimit);
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0 ||
        !Number.isInteger(limit) || limit < 1 || limit > 100) {
      throw new HttpError(400, "invalid_ai_conversation_cursor", "The AI conversation cursor or page size is invalid.");
    }
    const page = await listSupportMessages(database, {
      conversationId, afterSequence, limit, includeInternal: false,
    });
    return jsonResponse({ data: { conversation, ...page } }, { headers: { "Cache-Control": "no-store" } });
  }

  if (customerAiConversationList && request.method === "GET") {
    requireAnyRole(context as never, ["customer"]);
    const rawLimit = url.searchParams.get("limit");
    const limit = rawLimit === null ? 25 : Number(rawLimit);
    if (!Number.isInteger(limit) || limit < 1 || limit > 50) {
      throw new HttpError(400, "invalid_ai_conversation_page_size", "AI conversation page size must be between 1 and 50.");
    }
    const rows = await database.prepare(
      `SELECT c.conversation_id AS conversationId, c.title, c.status,
              c.message_count AS messageCount, c.created_at AS createdAt,
              c.updated_at AS updatedAt,
              (SELECT m.content FROM support_messages m
                WHERE m.conversation_id = c.conversation_id
                  AND m.visibility = 'public' AND m.deleted_at IS NULL
                ORDER BY m.conversation_sequence DESC LIMIT 1) AS lastMessagePreview
         FROM support_conversations c
        WHERE c.principal_id = ? AND c.conversation_type = 'ai'
        ORDER BY c.updated_at DESC, c.conversation_id DESC
        LIMIT ?`,
    ).bind(context.principalId, limit).all<{
      conversationId: string; title: string; status: string; messageCount: number;
      createdAt: string; updatedAt: string; lastMessagePreview: string | null;
    }>();
    if (!rows.success) throw new HttpError(503, "ai_conversation_history_unavailable", "AI conversation history could not be loaded.");
    return jsonResponse({ data: { items: rows.results } }, { headers: { "Cache-Control": "no-store" } });
  }

  if (liveChatCollection && request.method === "POST") {
    requireAnyRole(context as never, ["customer"]);
    const body = await readJson<{ subject?: string }>(request, 4096);
    const subject = typeof body.subject === "string" ? body.subject.trim().slice(0, 160) : "Live chat";
    const idempotencyKey = request.headers.get("idempotency-key") ?? "";
    const created = await createLiveChatRequest(database, {
      customerPrincipalId: context.principalId,
      subject: subject || "Live chat",
      idempotencyKey,
    });
    const routed = created.status === "waiting"
      ? await routeWaitingLiveChat(database, created.liveChatId)
      : { status: created.status, assignedAgentPrincipalId: created.assignedAgentPrincipalId };
    return jsonResponse({ data: { ...created, status: routed.status, assignedAgentPrincipalId: routed.assignedAgentPrincipalId } }, { status: created.created ? 201 : 200 });
  }

  if (liveChatAgentCollection && request.method === "GET") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const queue = url.searchParams.get("queue") ?? "waiting";
    if (!["waiting", "active"].includes(queue)) throw new HttpError(400, "invalid_live_chat_queue", "Choose waiting or active chats.");
    const elevated = context.roles.some(role => role === "supervisor" || role === "admin") ? 1 : 0;
    const rows = await database.prepare(
      "SELECT r.live_chat_id AS liveChatId, r.conversation_id AS conversationId, r.customer_principal_id AS customerPrincipalId, p.display_name AS customerName, r.status, r.requested_at AS requestedAt, r.accepted_at AS acceptedAt, r.assigned_agent_principal_id AS assignedAgentPrincipalId FROM support_live_chat_requests r JOIN support_principals p ON p.principal_id = r.customer_principal_id WHERE r.status = ? AND (? = 'waiting' OR r.assigned_agent_principal_id = ? OR ? = 1) ORDER BY r.requested_at ASC LIMIT 100"
    ).bind(queue === "waiting" ? "waiting" : "accepted", queue, context.principalId, elevated).all();
    if (!rows.success) throw new HttpError(503, "live_chat_queue_unavailable", "Live-chat queue could not be loaded.");
    return jsonResponse({ data: { items: rows.results } });
  }

  if (liveChatHandoffMatch && request.method === "GET") {
    requireAnyRole(context as never, ["agent","supervisor","admin"]);
    const liveChatId = liveChatHandoffMatch[1];
    const chat = await database.prepare("SELECT conversation_id AS conversationId,origin_ai_conversation_id AS originAiConversationId,assigned_agent_principal_id AS assignedAgentPrincipalId,customer_principal_id AS customerPrincipalId FROM support_live_chat_requests WHERE live_chat_id=? LIMIT 1")
      .bind(liveChatId).first<{conversationId:string;originAiConversationId:string|null;assignedAgentPrincipalId:string|null;customerPrincipalId:string}>();
    if (!chat) throw new HttpError(404,"live_chat_not_found","The live chat was not found.");
    const elevated = context.roles.some(role => ["supervisor","admin"].includes(role));
    if (!elevated && chat.assignedAgentPrincipalId !== context.principalId) throw new HttpError(403,"live_chat_handoff_forbidden","Only the assigned agent or an elevated support user can view this handoff.");
    if (!chat.originAiConversationId) return jsonResponse({data:{sourceConversationId:null,firstCustomerConcern:null,messages:[]}},{headers:{"Cache-Control":"no-store"}});
    const source = await database.prepare("SELECT title,created_at AS createdAt,updated_at AS updatedAt FROM support_conversations WHERE conversation_id=? AND principal_id=? AND conversation_type='ai' LIMIT 1")
      .bind(chat.originAiConversationId,chat.customerPrincipalId).first<{title:string;createdAt:string;updatedAt:string}>();
    if (!source) throw new HttpError(404,"ai_handoff_source_not_found","The source AI conversation was not found.");
    const page = await listSupportMessages(database,{conversationId:chat.originAiConversationId,afterSequence:0,limit:100,includeInternal:false});
    const firstCustomerConcern = page.messages.find(message => message.senderType==="customer")?.content ?? null;
    return jsonResponse({data:{sourceConversationId:chat.originAiConversationId,title:source.title,createdAt:source.createdAt,updatedAt:source.updatedAt,firstCustomerConcern,messages:page.messages,nextAfterSequence:page.nextAfterSequence}},{headers:{"Cache-Control":"no-store"}});
  }

  if (liveChatTransferHistoryMatch && request.method === "GET") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const liveChatId = liveChatTransferHistoryMatch[1];
    const chat = await database.prepare(
      "SELECT conversation_id AS conversationId, assigned_agent_principal_id AS assignedAgentPrincipalId FROM support_live_chat_requests WHERE live_chat_id=? LIMIT 1",
    ).bind(liveChatId).first<{ conversationId: string; assignedAgentPrincipalId: string | null }>();
    if (!chat) throw new HttpError(404, "live_chat_not_found", "The live chat was not found.");
    const elevated = context.roles.some(role => ["supervisor", "admin"].includes(role));
    if (!elevated && chat.assignedAgentPrincipalId !== context.principalId) {
      throw new HttpError(403, "live_chat_history_forbidden", "Only the assigned agent or an elevated support user can view transfer history.");
    }
    const history = await database.prepare(
      `SELECT a.audit_event_id AS eventId, a.actor_principal_id AS actorPrincipalId,
              actor.display_name AS actorName,
              json_extract(a.details_json, '$.previous_agent_principal_id') AS previousAgentPrincipalId,
              previous.display_name AS previousAgentName,
              json_extract(a.details_json, '$.agent_principal_id') AS assignedAgentPrincipalId,
              assigned.display_name AS assignedAgentName,
              a.created_at AS createdAt
         FROM support_audit_events a
         LEFT JOIN support_principals actor ON actor.principal_id=a.actor_principal_id
         LEFT JOIN support_principals previous ON previous.principal_id=json_extract(a.details_json, '$.previous_agent_principal_id')
         LEFT JOIN support_principals assigned ON assigned.principal_id=json_extract(a.details_json, '$.agent_principal_id')
        WHERE a.target_type='live_chat' AND a.target_id=? AND a.action='live_chat.transferred'
        ORDER BY a.created_at DESC LIMIT 50`,
    ).bind(liveChatId).all<{
      eventId: string; actorPrincipalId: string; actorName: string | null;
      previousAgentPrincipalId: string | null; previousAgentName: string | null;
      assignedAgentPrincipalId: string | null; assignedAgentName: string | null; createdAt: string;
    }>();
    if (!history.success) throw new HttpError(503, "live_chat_history_unavailable", "Transfer history could not be loaded.");
    return jsonResponse({ data: { items: history.results } }, { headers: { "Cache-Control": "no-store" } });
  }

  if (ticketAssignmentTargets && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const agents = await listSupervisorAgentPresence(database);
    return jsonResponse({ data: { items: agents.filter(agent => agent.openTickets < agent.maxActiveTickets).map(agent => ({
      principalId: agent.principalId, displayName: agent.displayName, roles: agent.roles,
      effectiveAvailable: agent.effectiveAvailable, openTickets: agent.openTickets,
      maxActiveTickets: agent.maxActiveTickets, capacityRemaining: agent.maxActiveTickets - agent.openTickets,
      activeLiveChats: agent.activeLiveChats, workload: agent.openTickets + agent.activeLiveChats,
    })).sort((a,b) => Number(a.effectiveAvailable !== b.effectiveAvailable) * (a.effectiveAvailable ? -1 : 1) ||
      a.workload - b.workload || a.displayName.localeCompare(b.displayName)) } });
  }

  if (ticketTransferTargets && request.method === "GET") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const agents = await listSupervisorAgentPresence(database);
    const items = agents
      .filter(agent => agent.principalId !== context.principalId && agent.effectiveAvailable && agent.openTickets < agent.maxActiveTickets)
      .map(agent => ({
        principalId: agent.principalId, displayName: agent.displayName, roles: agent.roles,
        openTickets: agent.openTickets, maxActiveTickets: agent.maxActiveTickets,
        capacityRemaining: agent.maxActiveTickets - agent.openTickets,
        activeLiveChats: agent.activeLiveChats,
        workload: agent.openTickets + agent.activeLiveChats,
      }))
      .sort((a,b) => a.workload - b.workload || a.displayName.localeCompare(b.displayName));
    return jsonResponse({ data: { items } }, { headers: { "Cache-Control": "no-store" } });
  }

  if (ticketAssignmentHistoryMatch && request.method === "GET") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const ticketId = ticketAssignmentHistoryMatch[1];
    const exists = await database.prepare("SELECT 1 AS found FROM support_tickets WHERE ticket_id=? LIMIT 1")
      .bind(ticketId).first<{found:number}>();
    if (!exists) throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
    const history = await database.prepare(
      `SELECT a.assignment_id AS assignmentId, a.assignment_type AS assignmentType,
              a.assigned_at AS assignedAt, a.ended_at AS endedAt,
              agent.display_name AS agentName, actor.display_name AS assignedByName
         FROM support_ticket_assignments a
         JOIN support_principals agent ON agent.principal_id=a.agent_principal_id
         LEFT JOIN support_principals actor ON actor.principal_id=a.assigned_by_principal_id
        WHERE a.ticket_id=? ORDER BY a.assigned_at DESC LIMIT 50`,
    ).bind(ticketId).all();
    if (!history.success) throw new HttpError(503, "ticket_assignment_history_unavailable", "Assignment history could not be loaded.");
    return jsonResponse({ data: { items: history.results } }, { headers: { "Cache-Control": "no-store" } });
  }

  if (liveChatTransferTargets && request.method === "GET") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const agents = await listSupervisorAgentPresence(database);
    const items = agents
      .filter(agent => agent.principalId !== context.principalId && agent.effectiveAvailable && agent.activeLiveChats < 3)
      .map(agent => ({
        principalId: agent.principalId,
        displayName: agent.displayName,
        roles: agent.roles,
        activeLiveChats: agent.activeLiveChats,
        capacityRemaining: 3 - agent.activeLiveChats,
      }));
    return jsonResponse({ data: { items } });
  }

  if (liveChatActionMatch && request.method === "POST") {
    const [, liveChatId, action] = liveChatActionMatch;
    if (action === "end" && context.principalType === "customer") {
      requireAnyRole(context as never, ["customer"]);
      return jsonResponse({ data: await endCustomerLiveChat(database, { liveChatId, customerPrincipalId: context.principalId }) });
    }
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const now = new Date().toISOString();
    if (action === "accept") {
      const presence = await readAgentPresence(database, context.principalId);
      if (!presence.effectiveAvailable) throw new HttpError(409, "agent_not_available", "Turn on availability and check your daily schedule before accepting a live chat.");
      return jsonResponse({ data: await acceptLiveChat(database, { liveChatId, agentPrincipalId: context.principalId }, new Date(now)) });
    }
    if (action === "transfer") {
      const body = await readJson<{ agentPrincipalId?: string }>(request, 4096);
      if (!body.agentPrincipalId) throw new HttpError(400, "transfer_target_required", "Choose an agent to receive this live chat.");
      const elevated = context.roles.some(role => role === "supervisor" || role === "admin");
      return jsonResponse({ data: await transferLiveChat(database, {
        liveChatId, targetAgentPrincipalId: body.agentPrincipalId,
        actorPrincipalId: context.principalId, canTransferAny: elevated,
      }) });
    }
    if (action === "decline") {
      const elevated = context.roles.some(role => role === "supervisor" || role === "admin");
      const declined = await declineLiveChat(database, { liveChatId, agentPrincipalId: context.principalId, canDeclineAny: elevated }, new Date(now));
      const rerouted = await routeWaitingLiveChat(database, liveChatId, new Date(now));
      return jsonResponse({ data: { ...declined, status: rerouted.status, assignedAgentPrincipalId: rerouted.assignedAgentPrincipalId } });
    }
    const elevated = context.roles.some(role => role === "supervisor" || role === "admin");
    const result = await endLiveChat(database, { liveChatId, actorPrincipalId: context.principalId, canEndAny: elevated }, new Date(now));
    return jsonResponse({ data: result });
  }

  if (presenceMatch && (request.method === "GET" || request.method === "PUT" || request.method === "POST")) {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    if (request.method === "GET") return jsonResponse({ data: await readAgentPresence(database, context.principalId) });
    if (request.method === "POST") {
      const before = await readAgentPresence(database, context.principalId);
      const data = await touchAgentPresence(database, context.principalId);
      if (data.effectiveAvailable && !before.effectiveAvailable) {
        try { await dispatchWaitingLiveChats(database, new Date(), 40); }
        catch (error) { console.error("Live-chat queue dispatch failed after agent presence recovery.", error instanceof Error ? error.message : "unknown_error"); }
        try { await dispatchWaitingSupportTickets(database); }
        catch (error) { console.error("Ticket queue dispatch failed after agent presence recovery.", error instanceof Error ? error.message : "unknown_error"); }
      }
      return jsonResponse({ data });
    }
    const body = await readJson<{ isAvailable?: boolean; dailyAvailableFrom?: string | null; dailyAvailableUntil?: string | null; timezone?: string }>(request, 4096);
    if (typeof body.isAvailable !== "boolean") throw new HttpError(400, "availability_required", "Choose whether you are available.");
    const data = await updateAgentPresence(database, context.principalId, { isAvailable: body.isAvailable, dailyAvailableFrom: body.dailyAvailableFrom, dailyAvailableUntil: body.dailyAvailableUntil, timezone: body.timezone });
    if (data.effectiveAvailable) {
      try { await dispatchWaitingLiveChats(database, new Date(), 40); }
      catch (error) { console.error("Live-chat queue dispatch failed after an agent became available.", error instanceof Error ? error.message : "unknown_error"); }
      try { await dispatchWaitingSupportTickets(database); }
      catch (error) { console.error("Ticket queue dispatch failed after an agent became available.", error instanceof Error ? error.message : "unknown_error"); }
    }
    return jsonResponse({ data });
  }

  if (pushConfig && request.method === "GET") {
    return jsonResponse({ data: { enabled: Boolean(env.WEB_PUSH_VAPID_PUBLIC_KEY && env.WEB_PUSH_VAPID_PRIVATE_KEY && env.WEB_PUSH_SUBJECT), publicKey: env.WEB_PUSH_VAPID_PUBLIC_KEY ?? null } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (pushSubscriptions && request.method === "POST") {
    requireAnyRole(context as never, ["customer", "agent", "supervisor", "admin"]);
    const body = await readJson<{ endpoint?: string; keys?: { p256dh?: string; auth?: string }; expirationTime?: number | null }>(request, 8192);
    const data = await upsertPushSubscription(database, context.principalId, { endpoint: body.endpoint, p256dh: body.keys?.p256dh, auth: body.keys?.auth, expirationTime: body.expirationTime, userAgent: request.headers.get("user-agent") });
    return jsonResponse({ data }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }
  if (pushSubscriptions && request.method === "DELETE") {
    requireAnyRole(context as never, ["customer", "agent", "supervisor", "admin"]);
    const body = await readJson<{ endpoint?: string }>(request, 4096);
    if (!body.endpoint) throw new HttpError(400, "push_endpoint_required", "A push subscription endpoint is required.");
    const data = await revokePushSubscription(database, context.principalId, body.endpoint);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (conversationAttachmentPolicyMatch && request.method === "GET") {
    const conversationId = conversationAttachmentPolicyMatch[1];
    const access = await canReadConversation(database, conversationId, context.principalId, context.roles);
    if (!access.participant && !access.internal) throw new HttpError(403, "attachment_policy_forbidden", "You cannot read attachment settings for this conversation.");
    const owner = await database.prepare(
      "SELECT principal_id AS customerPrincipalId FROM support_conversations WHERE conversation_id=? LIMIT 1",
    ).bind(conversationId).first<{customerPrincipalId:string|null}>();
    if (!owner) throw new HttpError(404, "conversation_not_found", "The conversation was not found.");
    const policy = owner.customerPrincipalId
      ? (await listWordPressCustomerOrders(database, env, owner.customerPrincipalId)).attachmentPolicy
      : DEFAULT_SUPPORT_ATTACHMENT_POLICY;
    return jsonResponse({ data: policy }, { headers: { "Cache-Control": "no-store" } });
  }

  if (conversationAttachmentMatch && request.method === "POST") {
    const conversationId = conversationAttachmentMatch[1];
    const access = await canReadConversation(database, conversationId, context.principalId, context.roles);
    if (!access.participant && !access.internal) throw new HttpError(403, "attachment_upload_forbidden", "You cannot upload files to this conversation.");
    const target = await database.prepare(
      "SELECT c.conversation_type AS conversationType,c.status AS conversationStatus,c.principal_id AS customerPrincipalId,t.ticket_id AS ticketId,t.status AS ticketStatus FROM support_conversations c LEFT JOIN support_tickets t ON t.human_conversation_id=c.conversation_id WHERE c.conversation_id=? LIMIT 1",
    ).bind(conversationId).first<{conversationType:string;conversationStatus:string;customerPrincipalId:string|null;ticketId:string|null;ticketStatus:string|null}>();
    if (!target || target.conversationType !== "human") throw new HttpError(404, "conversation_not_found", "The human support conversation was not found.");
    if (!["active","paused"].includes(target.conversationStatus) || (target.ticketStatus !== null && ["closed","archived","converted"].includes(target.ticketStatus))) {
      throw new HttpError(409, "conversation_not_writable", "Files cannot be added to a closed conversation.");
    }
    const contentLength = Number(request.headers.get("content-length") ?? 0);
    if (contentLength > 11 * 1024 * 1024) throw new HttpError(413, "attachment_size_invalid", "Attachments must be 10 MB or smaller.");
    let form: FormData;
    try { form = await request.formData(); } catch { throw new HttpError(400, "attachment_form_invalid", "Choose a valid file to upload."); }
    const file = form.get("file");
    if (typeof File === "undefined" || !(file instanceof File)) throw new HttpError(400, "attachment_file_required", "Choose a file to upload.");
    const attachmentPolicy = target.customerPrincipalId
      ? (await listWordPressCustomerOrders(database, env, target.customerPrincipalId)).attachmentPolicy
      : DEFAULT_SUPPORT_ATTACHMENT_POLICY;
    const uploaded = await uploadSupportAttachment(env, { database, conversationId, ticketId: target.ticketId, principalId: context.principalId, file, policy: attachmentPolicy });
    return jsonResponse({ data: uploaded }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }

  if (attachmentDownloadMatch && request.method === "GET") {
    const attachmentId = attachmentDownloadMatch[1];
    const attachment = await database.prepare(
      "SELECT a.conversation_id AS conversationId,a.status,m.visibility AS visibility FROM support_attachments a LEFT JOIN support_messages m ON m.message_id=a.message_id WHERE a.attachment_id=? LIMIT 1",
    ).bind(attachmentId).first<{conversationId:string;status:string;visibility:string|null}>();
    if (!attachment || attachment.status !== "attached") throw new HttpError(404, "attachment_not_found", "The attachment was not found.");
    const access = await canReadConversation(database, attachment.conversationId, context.principalId, context.roles);
    if ((!access.participant && !access.internal) || (attachment.visibility === "internal" && !access.internal)) throw new HttpError(403, "attachment_download_forbidden", "You cannot access this attachment.");
    return readSupportAttachment(env, database, attachmentId);
  }

  if (customerNotifications && request.method === "GET") {
    if (context.principalType === "customer") {
      requireAnyRole(context as never, ["customer"]);
      const data = await listCustomerNotifications(database, context.principalId, Number(url.searchParams.get("limit") ?? 30), url.searchParams.get("cursor") ?? undefined);
      return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
    }
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const data = await listStaffNotifications(database, context.principalId, Number(url.searchParams.get("limit") ?? 30), url.searchParams.get("cursor") ?? undefined);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (customerNotifications && request.method === "POST") {
    if (context.principalType === "customer") {
      requireAnyRole(context as never, ["customer"]);
      const data = await markAllCustomerNotificationsRead(database, context.principalId);
      return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
    }
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const data = await markAllStaffNotificationsRead(database, context.principalId);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }
  if (customerNotificationRead && request.method === "POST") {
    if (context.principalType === "customer") {
      requireAnyRole(context as never, ["customer"]);
      const data = await markCustomerNotificationRead(database, context.principalId, customerNotificationRead[1]);
      return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
    }
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const data = await markStaffNotificationRead(database, context.principalId, customerNotificationRead[1]);
    return jsonResponse({ data }, { headers: { "Cache-Control": "no-store" } });
  }


  if (adminTicketTags && request.method === "GET") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const includeArchived = context.roles.includes("admin") && url.searchParams.get("includeArchived") === "true";
    return jsonResponse({ data: { items: await listSupportTicketTags(database, includeArchived) } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminTicketTags && request.method === "POST") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{name?:unknown;color?:unknown}>(request, 2048);
    return jsonResponse({ data: await createSupportTicketTag(database, { name: body.name, color: body.color, actorPrincipalId: context.principalId }) }, { status: 201, headers: { "Cache-Control": "no-store" } });
  }
  if (adminTicketTagMatch && request.method === "PUT") {
    requireAnyRole(context as never, ["admin"]);
    const body = await readJson<{name?:unknown;color?:unknown;expectedVersion?:unknown}>(request, 2048);
    return jsonResponse({ data: await updateSupportTicketTag(database, { tagId: adminTicketTagMatch[1], name: body.name, color: body.color, expectedVersion: body.expectedVersion, actorPrincipalId: context.principalId }) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (adminTicketTagMatch && request.method === "DELETE") {
    requireAnyRole(context as never, ["admin"]);
    return jsonResponse({ data: await archiveSupportTicketTag(database, adminTicketTagMatch[1], context.principalId) }, { headers: { "Cache-Control": "no-store" } });
  }
  if (ticketTagsMatch && request.method === "GET") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const ticket = await database.prepare("SELECT assigned_agent_principal_id AS assignedAgentPrincipalId FROM support_tickets WHERE ticket_id=?")
      .bind(ticketTagsMatch[1]).first<{assignedAgentPrincipalId:string|null}>();
    if (!ticket) throw new HttpError(404, "ticket_not_found", "The ticket was not found.");
    const elevated = context.roles.some(role => ["supervisor", "admin"].includes(role));
    if (!elevated && ticket.assignedAgentPrincipalId !== context.principalId) throw new HttpError(403, "ticket_assignment_required", "Only the assigned agent or an elevated support user can view ticket tags.");
    return jsonResponse({ data: { items: await getSupportTicketTags(database, ticketTagsMatch[1]) } }, { headers: { "Cache-Control": "no-store" } });
  }
  if (ticketTagsMatch && request.method === "PUT") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const body = await readJson<{tagIds?:unknown}>(request, 4096);
    const elevated = context.roles.some(role => ["supervisor", "admin"].includes(role));
    return jsonResponse({ data: await setSupportTicketTags(database, { ticketId: ticketTagsMatch[1], tagIds: body.tagIds, actorPrincipalId: context.principalId, canManageAny: elevated }) }, { headers: { "Cache-Control": "no-store" } });
  }

  if (ticketListMatch && request.method === "POST") {
    requireAnyRole(context as never, ["customer"]);
    const body = await readJson<{subject?:string;category?:string;initialConcern?:string;priority?:"low"|"normal"|"high"|"urgent";originAiConversationId?:string;relatedOrderIds?:unknown}>(request, 24_000);
    if (typeof body.subject !== "string" || typeof body.initialConcern !== "string") throw new HttpError(400, "ticket_fields_required", "A subject and initial concern are required.");
    const subjectLength = body.subject.trim().length;
    const concernLength = body.initialConcern.trim().length;
    if (subjectLength < 5 || subjectLength > 200) {
      throw new HttpError(400, "invalid_ticket_content", "Ticket subject must be between 5 and 200 characters.");
    }
    if (!body.originAiConversationId && concernLength < 10) {
      throw new HttpError(400, "invalid_ticket_content", "Ticket description must contain at least 10 characters.");
    }
    const idempotencyKey = request.headers.get("idempotency-key") ?? "";
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) {
      throw new HttpError(400, "idempotency_key_required", "A valid Idempotency-Key header is required to create a ticket.");
    }
    const relatedOrderIds = body.relatedOrderIds === undefined ? [] : body.relatedOrderIds;
    if (!Array.isArray(relatedOrderIds) || relatedOrderIds.length > 30 ||
        relatedOrderIds.some(id => typeof id !== "string" || !/^[1-9][0-9]{0,17}$/.test(id)) ||
        new Set(relatedOrderIds).size !== relatedOrderIds.length) {
      throw new HttpError(400, "invalid_ticket_orders", "Select up to 30 valid related orders.");
    }

    // Category labels and order IDs are both re-resolved from the authenticated
    // WordPress account on submit; neither submitted labels nor IDs are trusted.
    const storeSupportData = await listWordPressCustomerOrders(database, env, context.principalId);
    const requestedCategory = typeof body.category === "string" && body.category.trim()
      ? body.category.trim()
      : (storeSupportData.categories.find(category => category.value.includes("order")) ?? storeSupportData.categories[0])?.value;
    const selectedCategory = storeSupportData.categories.find(category => category.value === requestedCategory);
    if (!selectedCategory) {
      throw new HttpError(400, "invalid_ticket_category", "Choose a category configured by your support team.");
    }

    const ordersById = new Map(storeSupportData.items.map(order => [order.id, order]));
    const relatedOrders = relatedOrderIds
      .map(id => ordersById.get(id as string))
      .filter((order): order is NonNullable<typeof order> => Boolean(order));
    if (relatedOrders.length !== relatedOrderIds.length) {
      throw new HttpError(400, "ticket_order_not_owned", "One or more selected orders are not available on your store account.");
    }

    const created = await createSupportTicket(database, { customerPrincipalId: context.principalId, subject: body.subject, category: selectedCategory.label, relatedOrders, initialConcern: body.initialConcern, priority: body.priority, originAiConversationId: body.originAiConversationId, idempotencyKey });
    return jsonResponse({ data: created }, { status: created.created ? 201 : 200 });
  }
  if (ticketListMatch && request.method === "GET") return listTickets(database, context, url);
  if (ticketDetailMatch && request.method === "GET") {
    return ticketDetail(database, context, ticketDetailMatch[1]);
  }

  if (messageMatch && request.method === "GET") {
    const conversationId = messageMatch[1];
    const access = await canReadConversation(database, conversationId, context.principalId, context.roles);
    const rawAfter = url.searchParams.get("after");
    const rawBefore = url.searchParams.get("before");
    const rawLimit = url.searchParams.get("limit");
    if (rawAfter !== null && rawBefore !== null) {
      throw new HttpError(400, "invalid_message_cursor", "Use either an after or before message cursor, not both.");
    }
    const afterSequence = rawAfter === null ? undefined : Number(rawAfter);
    const beforeSequence = rawBefore === null ? undefined : Number(rawBefore);
    const limit = rawLimit === null ? 50 : Number(rawLimit);
    const page = await listSupportMessages(database, {
      conversationId, ...(afterSequence === undefined ? {} : { afterSequence }),
      ...(beforeSequence === undefined ? {} : { beforeSequence }), limit, includeInternal: access.internal,
    });
    return jsonResponse({ data: page });
  }

  if (messageMatch && request.method === "POST") {
    const conversationId = messageMatch[1];
    await canReadConversation(database, conversationId, context.principalId, context.roles);
    const body = await readJson<{
      content?: string;
      clientMessageId?: string;
      messageKind?: "message" | "internal_note";
      attachmentIds?: string[];
    }>(request, 24_000);
    const clientMessageId = body.clientMessageId ?? request.headers.get("idempotency-key") ?? undefined;
    const attachmentIds = body.attachmentIds ?? [];
    if (!Array.isArray(attachmentIds) || attachmentIds.length > 5 || new Set(attachmentIds).size !== attachmentIds.length || attachmentIds.some(id => typeof id !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(id))) {
      throw new HttpError(400, "invalid_attachment_ids", "Choose up to five valid attachments.");
    }
    if ((typeof body.content !== "string" || !body.content.trim()) && attachmentIds.length === 0) {
      throw new HttpError(400, "message_content_required", "A message must contain text or an attachment.");
    }
    if (typeof body.content !== "string") body.content = "";
    if (body.messageKind !== undefined && !["message", "internal_note"].includes(body.messageKind)) {
      throw new HttpError(400, "invalid_message_kind", "This message type is not supported.");
    }

    const target = await database.prepare(
      `SELECT c.conversation_type AS conversationType,
              c.principal_id AS ownerPrincipalId,
              c.status AS conversationStatus,
              t.ticket_id AS ticketId,
              t.status AS ticketStatus,
              r.status AS liveChatStatus,
              r.assigned_agent_principal_id AS liveChatAgentId
         FROM support_conversations c
         LEFT JOIN support_tickets t ON t.human_conversation_id = c.conversation_id
         LEFT JOIN support_live_chat_requests r ON r.conversation_id = c.conversation_id
        WHERE c.conversation_id = ? LIMIT 1`,
    ).bind(conversationId).first<{
      conversationType: "ai" | "human";
      ownerPrincipalId: string | null;
      conversationStatus: string;
      ticketId: string | null;
      ticketStatus: string | null;
      liveChatStatus: string | null;
      liveChatAgentId: string | null;
    }>();
    if (!target) throw new HttpError(404, "conversation_not_found", "The conversation was not found.");
    if (!["active", "paused"].includes(target.conversationStatus) ||
        (target.ticketStatus !== null && ["closed", "archived", "converted"].includes(target.ticketStatus))) {
      throw new HttpError(409, "conversation_not_writable", "This conversation is no longer accepting messages.");
    }

    let senderType: "customer" | "agent";
    let visibility: "public" | "internal" = "public";
    let messageKind: "message" | "internal_note" = "message";
    if (context.principalType === "customer") {
      requireAnyRole(context as never, ["customer"]);
      if (target.ownerPrincipalId !== context.principalId) {
        throw new HttpError(403, "conversation_access_denied", "You cannot send messages to this conversation.");
      }
      if (target.conversationType === "human" && !target.ticketId && target.liveChatStatus !== "accepted") {
        throw new HttpError(409, "ticket_context_missing", "The support ticket or active live-chat context is unavailable.");
      }
      if (body.messageKind === "internal_note") {
        throw new HttpError(403, "internal_note_forbidden", "Customers cannot create internal notes.");
      }
      senderType = "customer";
    } else {
      requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
      if (target.conversationType !== "human" || (!target.ticketId && !(target.liveChatStatus === "accepted" && target.liveChatAgentId === context.principalId))) {
        throw new HttpError(403, "agent_conversation_write_denied", "Agents can only reply to assigned human tickets or live chats.");
      }
      const access = await canReadConversation(database, conversationId, context.principalId, context.roles);
      if (!access.internal) {
        throw new HttpError(403, "ticket_assignment_required", "Only the assigned agent or an elevated support user can reply.");
      }
      senderType = "agent";
      if (body.messageKind === "internal_note") {
        visibility = "internal";
        messageKind = "internal_note";
      }
    }

    if (attachmentIds.length) {
      if (target.conversationType !== "human") throw new HttpError(400, "attachments_human_only", "Files can only be attached to human support conversations.");
      const existingMessage = clientMessageId ? await database.prepare("SELECT message_id FROM support_messages WHERE conversation_id=? AND client_message_id=? LIMIT 1").bind(conversationId,clientMessageId).first<{message_id:string}>() : null;
      const placeholders = attachmentIds.map(() => "?").join(",");
      const sql = "SELECT attachment_id FROM support_attachments WHERE attachment_id IN ("+placeholders+") AND conversation_id=? AND uploaded_by_principal_id=? AND ((status='staged' AND expires_at>?) OR (status='attached' AND message_id=?))";
      const valid = await database.prepare(sql).bind(...attachmentIds,conversationId,context.principalId,new Date().toISOString(),existingMessage?.message_id??"").all<{attachment_id:string}>();
      if (!valid.success || valid.results.length !== attachmentIds.length) throw new HttpError(409, "attachment_not_available", "One or more attachments are expired, already used, or do not belong to you.");
    }
    const saved = await appendSupportMessage(database, {
      conversationId,
      ticketId: target.ticketId,
      senderPrincipalId: context.principalId,
      senderType,
      messageKind,
      visibility,
      content: body.content,
      clientMessageId,
    });
    if (attachmentIds.length) {
      const placeholders = attachmentIds.map(() => "?").join(",");
      const sql = "UPDATE support_attachments SET message_id=?,ticket_id=?,status='attached',attached_at=?,expires_at=NULL WHERE attachment_id IN ("+placeholders+") AND conversation_id=? AND uploaded_by_principal_id=? AND status='staged'";
      const linked = await database.prepare(sql).bind(saved.messageId,target.ticketId,new Date().toISOString(),...attachmentIds,conversationId,context.principalId).run();
      if (!linked.success || (!saved.duplicate && (linked.meta.changes ?? 0) !== attachmentIds.length)) throw new HttpError(503, "attachment_link_failed", "The message was saved, but its attachments could not be linked. Retry the same message.");
    }
    if(senderType==="customer"&&target.ticketId){
      const waiting=await database.prepare("SELECT status,sla_paused_at AS pausedAt FROM support_tickets WHERE ticket_id=?").bind(target.ticketId).first<{status:string;pausedAt:string|null}>();
      if(waiting?.status==="waiting_customer"&&waiting.pausedAt){
        await setSupportTicketSlaPause(database,{ticketId:target.ticketId,actorPrincipalId:context.principalId,paused:false});
      }
    }
    return jsonResponse({ data: saved }, { status: saved.duplicate ? 200 : 201 });
  }

  if (readMatch && request.method === "POST") {
    const conversationId = readMatch[1];
    const access = await canReadConversation(database, conversationId, context.principalId, context.roles);
    if (!access.participant) {
      throw new HttpError(403, "read_receipt_participant_required", "Only active conversation participants can update a read receipt.");
    }
    const body = await readJson<{ throughSequence?: number }>(request, 4096);
    const result = await markSupportConversationRead(
      database, conversationId, context.principalId, body.throughSequence as number,
    );
    return jsonResponse({ data: result });
  }

  if (ticketPriorityMatch && request.method === "PUT") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const body = await readJson<{ priority?: unknown }>(request, 2048);
    if (typeof body.priority !== "string" || !["low","normal","high","urgent"].includes(body.priority)) {
      throw new HttpError(400, "invalid_ticket_priority", "Choose low, normal, high or urgent priority.");
    }
    const elevated = context.roles.some(role => role === "supervisor" || role === "admin");
    const result = await updateSupportTicketPriority(database, {
      ticketId: ticketPriorityMatch[1], priority: body.priority as "low"|"normal"|"high"|"urgent",
      actorPrincipalId: context.principalId, canUpdateAny: elevated,
    });
    return jsonResponse({ data: result }, { headers: { "Cache-Control": "no-store" } });
  }

  if (ticketSlaPauseMatch && request.method === "POST") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const elevated=context.roles.some(role=>role==="supervisor"||role==="admin");
    if(!elevated){
      const assigned=await database.prepare("SELECT ticket_id FROM support_tickets WHERE ticket_id=? AND assigned_agent_principal_id=? LIMIT 1").bind(ticketSlaPauseMatch[1],context.principalId).first();
      if(!assigned)throw new HttpError(403,"ticket_assignment_required","Only the assigned agent or an elevated support user can change the ticket SLA state.");
    }
    const body=await readJson<{paused?:boolean}>(request,4096);
    if(typeof body.paused!=="boolean")throw new HttpError(400,"sla_pause_state_required","Specify whether the SLA should be paused.");
    const result=await setSupportTicketSlaPause(database,{ticketId:ticketSlaPauseMatch[1],actorPrincipalId:context.principalId,paused:body.paused});
    return jsonResponse({data:result},{headers:{"Cache-Control":"no-store"}});
  }

  if (ticketRetentionMatch && request.method === "POST") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const body = await readJson<{ onHold?: boolean; reason?: string }>(request, 4096);
    if (typeof body.onHold !== "boolean") throw new HttpError(400, "retention_hold_state_required", "Specify whether the retention hold should be enabled.");
    const result = await setSupportTicketRetentionHold(database, {
      ticketId: ticketRetentionMatch[1], actorPrincipalId: context.principalId,
      onHold: body.onHold, reason: body.reason,
    });
    return jsonResponse({ data: result });
  }

  if (ticketArchiveMatch && request.method === "POST") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const result = await archiveSupportTicket(database, { ticketId: ticketArchiveMatch[1], actorPrincipalId: context.principalId });
    return jsonResponse({ data: result });
  }

  if (ticketReopenMatch && request.method === "POST") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const result = await reopenSupportTicket(database, {
      ticketId: ticketReopenMatch[1],
      actorPrincipalId: context.principalId,
      canReopenAny: context.roles.some((role) => role === "supervisor" || role === "admin"),
    });
    return jsonResponse({ data: result });
  }

  if (ticketCloseMatch && request.method === "POST") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const result = await closeSupportTicket(database, {
      ticketId: ticketCloseMatch[1],
      actorPrincipalId: context.principalId,
      canCloseAny: context.roles.some((role) => role === "supervisor" || role === "admin"),
    });
    return jsonResponse({ data: result });
  }

  if (ticketClaimMatch && request.method === "POST") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const presence = await readAgentPresence(database, context.principalId);
    if (!presence.effectiveAvailable) {
      throw new HttpError(409, "ticket_claim_unavailable", "Turn on availability and check your daily schedule before claiming a ticket.");
    }
    try {
      const result = await assignSupportTicket(database, {
        ticketId: ticketClaimMatch[1],
        agentPrincipalId: context.principalId,
        actorPrincipalId: context.principalId,
        onlyIfUnassigned: true,
        requireEffectiveAvailability: true,
        assignmentType: "claim",
      });
      return jsonResponse({ data: result }, { status: 201 });
    } catch (error) {
      if (error instanceof HttpError && error.code === "agent_not_available") {
        throw new HttpError(409, "ticket_claim_unavailable", "Turn on availability and check your daily schedule before claiming a ticket.");
      }
      throw error;
    }
  }

  if (ticketTransferMatch && request.method === "POST") {
    requireAnyRole(context as never, ["agent", "supervisor", "admin"]);
    const body = await readJson<{ agentPrincipalId?: string | null }>(request, 4096);
    if (body.agentPrincipalId === undefined ||
        (body.agentPrincipalId !== null && typeof body.agentPrincipalId !== "string")) {
      throw new HttpError(400, "transfer_target_required", "Specify a target agent or null to return the ticket to the unassigned queue.");
    }
    const result = await transferSupportTicket(database, {
      ticketId: ticketTransferMatch[1],
      targetAgentPrincipalId: body.agentPrincipalId,
      actorPrincipalId: context.principalId,
      canTransferAny: context.roles.some(role => role === "supervisor" || role === "admin"),
    });
    return jsonResponse({ data: result }, { status: 200 });
  }

  if (assignmentMatch && request.method === "POST") {
    requireAnyRole(context as never, ["supervisor", "admin"]);
    const body = await readJson<{
      agentPrincipalId?: string;
      assignmentType?: "manual" | "automatic" | "claim" | "transfer" | "restore";
    }>(request, 4096);
    if (!body.agentPrincipalId) throw new HttpError(400, "assignment_target_required", "An agent must be selected.");
    const result = await assignSupportTicket(database, {
      ticketId: assignmentMatch[1],
      agentPrincipalId: body.agentPrincipalId,
      actorPrincipalId: context.principalId,
      assignmentType: body.assignmentType ?? "manual",
    });
    return jsonResponse({ data: result }, { status: 201 });
  }

  throw new HttpError(405, "method_not_allowed", "This method is not supported for this endpoint.");
}
