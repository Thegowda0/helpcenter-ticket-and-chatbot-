import { HttpError } from "../http/errors";
import { listTeamMessageAttachments, normalizeTeamAttachmentIds } from "./team-attachments";

const ID_RE = /^[A-Za-z0-9._:-]{1,128}$/;
const CLIENT_ID_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const MAX_GROUP_MEMBERS = 50;
const MAX_MESSAGE_LENGTH = 8000;
const TEAM_MESSAGE_EDIT_WINDOW_MS = 15 * 60 * 1000;
const TEAM_REACTION_EMOJIS = new Set(["👍", "❤️", "😂", "👀", "🎉", "✅", "🙏"]);

type TeamConversationType = "direct" | "group";
type TeamMemberRole = "owner" | "moderator" | "member";

function safeName(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/[\u0000-\u001f\u007f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, 100)
    : "";
}

function safeBody(value: unknown): string {
  return typeof value === "string"
    ? value.replace(/\u0000/g, "").replace(/\r\n?/g, "\n").trim()
    : "";
}

async function activeStaffIds(database: D1Database, principalIds: string[]): Promise<string[]> {
  const unique = [...new Set(principalIds)];
  if (!unique.length || unique.length > MAX_GROUP_MEMBERS) return [];
  const placeholders = unique.map(() => "?").join(",");
  const rows = await database.prepare(
    `SELECT p.principal_id AS principalId
       FROM support_principals p
      WHERE p.principal_id IN (${placeholders})
        AND p.status='active'
        AND p.principal_type IN ('agent','admin')
        AND EXISTS (
          SELECT 1 FROM principal_roles r
           WHERE r.principal_id=p.principal_id AND r.revoked_at IS NULL
             AND r.role IN ('agent','supervisor','admin')
        )`,
  ).bind(...unique).all<{ principalId: string }>();
  if (!rows.success) throw new HttpError(503, "team_staff_unavailable", "Active staff accounts could not be checked.");
  return rows.results.map(row => row.principalId);
}

async function requireActiveStaff(database: D1Database, principalId: string): Promise<void> {
  const found = await activeStaffIds(database, [principalId]);
  if (!found.includes(principalId)) throw new HttpError(403, "team_staff_access_required", "Only active HelpCenter staff can use Team conversations.");
}

async function assertTeamMembership(database: D1Database, conversationId: string, principalId: string) {
  const row = await database.prepare(
    `SELECT c.conversation_id AS conversationId,c.conversation_type AS conversationType,
            c.name,c.status,c.created_by_principal_id AS createdByPrincipalId,
            m.member_role AS memberRole,m.last_read_sequence AS lastReadSequence,
            c.last_message_sequence AS lastMessageSequence
       FROM support_team_conversations c
       JOIN support_team_members m ON m.conversation_id=c.conversation_id
      WHERE c.conversation_id=? AND m.principal_id=? AND m.left_at IS NULL
      LIMIT 1`,
  ).bind(conversationId, principalId).first<{
    conversationId: string; conversationType: TeamConversationType; name: string | null;
    status: string; createdByPrincipalId: string; memberRole: TeamMemberRole;
    lastReadSequence: number; lastMessageSequence: number;
  }>();
  if (!row || row.status !== "active") throw new HttpError(404, "team_conversation_not_found", "The Team conversation was not found.");
  return row;
}

function canManageMembership(memberRole: TeamMemberRole, elevated: boolean): boolean {
  return elevated || memberRole === "owner" || memberRole === "moderator";
}

export async function updateTeamPresence(database: D1Database, input: {
  principalId: string; clientId?: unknown; active?: unknown;
  conversationId?: unknown; isTyping?: unknown;
}, now = new Date()) {
  const clientId = typeof input.clientId === "string" ? input.clientId.trim() : "";
  if (!CLIENT_ID_RE.test(clientId)) {
    throw new HttpError(400,"team_presence_client_invalid","The Team browser session identifier is invalid.");
  }
  if (typeof input.active !== "boolean") {
    throw new HttpError(400,"team_presence_active_invalid","Team presence must specify whether this browser session is active.");
  }
  if (input.isTyping !== undefined && typeof input.isTyping !== "boolean") {
    throw new HttpError(400,"team_presence_typing_invalid","Typing status must be a boolean value.");
  }
  const conversationId = input.conversationId === undefined || input.conversationId === null
    ? "" : typeof input.conversationId === "string" ? input.conversationId.trim() : "";
  if (input.conversationId !== undefined && input.conversationId !== null &&
      (typeof input.conversationId !== "string" || (conversationId !== "" && !ID_RE.test(conversationId)))) {
    throw new HttpError(400,"team_presence_conversation_invalid","The Team conversation identifier is invalid.");
  }
  if (!input.active) {
    const result = await database.prepare(
      "DELETE FROM support_team_presence WHERE principal_id=? AND client_id=?",
    ).bind(input.principalId,clientId).run();
    if (!result.success) throw new HttpError(503,"team_presence_clear_failed","Team presence could not be cleared.");
    return {active:false,conversationId:null,isTyping:false};
  }
  await requireActiveStaff(database,input.principalId);
  if (conversationId) await assertTeamMembership(database,conversationId,input.principalId);
  const isTyping = input.isTyping === true;
  if (isTyping && !conversationId) {
    throw new HttpError(400,"team_presence_typing_conversation_required","Typing status requires an open Team conversation.");
  }
  const at = now.toISOString();
  const typingUntil = isTyping ? new Date(now.getTime()+15_000).toISOString() : null;
  const staleBefore = new Date(now.getTime()-120_000).toISOString();
  const results = await database.batch([
    database.prepare(
      `INSERT INTO support_team_presence
        (principal_id,client_id,conversation_id,last_seen_at,typing_until_at)
       VALUES (?,?,?,?,?)
       ON CONFLICT(principal_id,client_id) DO UPDATE SET
         conversation_id=excluded.conversation_id,
         last_seen_at=excluded.last_seen_at,
         typing_until_at=excluded.typing_until_at`,
    ).bind(input.principalId,clientId,conversationId || null,at,typingUntil),
    database.prepare(
      "DELETE FROM support_team_presence WHERE principal_id=? AND last_seen_at<? AND client_id<>?",
    ).bind(input.principalId,staleBefore,clientId),
  ]);
  if (results.some(result=>!result.success)) {
    throw new HttpError(503,"team_presence_update_failed","Team presence could not be updated.");
  }
  return {active:true,conversationId:conversationId || null,isTyping,lastSeenAt:at};
}

export async function createTeamDirectConversation(database: D1Database, input: {
  actorPrincipalId: string; targetPrincipalId?: unknown;
}, now = new Date()) {
  const targetPrincipalId = typeof input.targetPrincipalId === "string" ? input.targetPrincipalId.trim() : "";
  if (!ID_RE.test(targetPrincipalId) || targetPrincipalId === input.actorPrincipalId) {
    throw new HttpError(400, "team_direct_target_invalid", "Choose another active HelpCenter staff member.");
  }
  await requireActiveStaff(database, input.actorPrincipalId);
  await requireActiveStaff(database, targetPrincipalId);
  const directKey = JSON.stringify([input.actorPrincipalId, targetPrincipalId].sort());
  const existing = await database.prepare(
    "SELECT conversation_id AS conversationId FROM support_team_conversations WHERE direct_key=? AND status='active' LIMIT 1",
  ).bind(directKey).first<{ conversationId: string }>();
  if (existing) return { conversationId: existing.conversationId, conversationType: "direct" as const, created: false };

  const conversationId = crypto.randomUUID();
  const at = now.toISOString();
  try {
    const result = await database.batch([
      database.prepare(
        `INSERT INTO support_team_conversations
          (conversation_id,conversation_type,name,direct_key,status,created_by_principal_id,
           last_message_sequence,message_count,last_message_at,last_message_preview,created_at,updated_at)
         VALUES (?,'direct',NULL,?,'active',?,0,0,?,'',?,?)`,
      ).bind(conversationId, directKey, input.actorPrincipalId, at, at, at),
      database.prepare(
        `INSERT INTO support_team_members
          (conversation_id,principal_id,member_role,added_by_principal_id,joined_at,last_read_sequence)
         VALUES (?,?,'member',?,?,0),(?,?,'member',?,?,0)`,
      ).bind(conversationId, input.actorPrincipalId, input.actorPrincipalId, at,
        conversationId, targetPrincipalId, input.actorPrincipalId, at),
    ]);
    if (result.some(item => !item.success)) throw new Error("team_direct_create_failed");
    return { conversationId, conversationType: "direct" as const, created: true };
  } catch {
    const raced = await database.prepare(
      "SELECT conversation_id AS conversationId FROM support_team_conversations WHERE direct_key=? AND status='active' LIMIT 1",
    ).bind(directKey).first<{ conversationId: string }>();
    if (raced) return { conversationId: raced.conversationId, conversationType: "direct" as const, created: false };
    throw new HttpError(503, "team_direct_create_failed", "The direct conversation could not be created.");
  }
}

export async function createTeamGroup(database: D1Database, input: {
  actorPrincipalId: string; name?: unknown; memberPrincipalIds?: unknown;
}, now = new Date()) {
  await requireActiveStaff(database, input.actorPrincipalId);
  const name = safeName(input.name);
  if (!name || name.length < 2) throw new HttpError(400, "team_group_name_invalid", "Group spaces need a name between 2 and 100 characters.");
  const requested = Array.isArray(input.memberPrincipalIds)
    ? input.memberPrincipalIds.filter((value): value is string => typeof value === "string").map(value => value.trim())
    : [];
  if (requested.length > MAX_GROUP_MEMBERS - 1) throw new HttpError(400, "team_group_size_exceeded", "A group space can contain at most 50 staff members.");
  const members = [...new Set([input.actorPrincipalId, ...requested])];
  const active = await activeStaffIds(database, members);
  if (active.length !== members.length) throw new HttpError(400, "team_group_member_invalid", "One or more selected people are not active HelpCenter staff.");
  const conversationId = crypto.randomUUID();
  const at = now.toISOString();
  const statements: D1PreparedStatement[] = [
    database.prepare(
      `INSERT INTO support_team_conversations
        (conversation_id,conversation_type,name,direct_key,status,created_by_principal_id,
         last_message_sequence,message_count,last_message_at,last_message_preview,created_at,updated_at)
       VALUES (?,'group',?,NULL,'active',?,0,0,?,'',?,?)`,
    ).bind(conversationId, name, input.actorPrincipalId, at, at, at),
  ];
  for (const principalId of members) {
    statements.push(database.prepare(
      `INSERT INTO support_team_members
        (conversation_id,principal_id,member_role,added_by_principal_id,joined_at,last_read_sequence)
       VALUES (?,?,?, ?,?,0)`,
    ).bind(conversationId, principalId, principalId === input.actorPrincipalId ? "owner" : "member",
      input.actorPrincipalId, at));
    if (principalId !== input.actorPrincipalId) {
      statements.push(database.prepare(
        `INSERT INTO support_team_member_events
          (event_id,conversation_id,actor_principal_id,target_principal_id,event_type,created_at)
         VALUES (?,?,?,?,'added',?)`,
      ).bind(crypto.randomUUID(), conversationId, input.actorPrincipalId, principalId, at));
    }
  }
  const result = await database.batch(statements);
  if (result.some(item => !item.success)) throw new HttpError(503, "team_group_create_failed", "The group space could not be created.");
  return { conversationId, conversationType: "group" as const, name, memberCount: members.length };
}

export async function listTeamConversations(database: D1Database, input: {
  principalId: string; type?: string; search?: string; limit?: number;
}, now = new Date()) {
  const type = input.type ?? "all";
  if (!["all", "direct", "group", "mentions", "saved"].includes(type)) {
    throw new HttpError(400, "team_conversation_filter_invalid", "Choose All, Direct messages, Groups, Mentions or Saved.");
  }
  const search = (input.search ?? "").trim().slice(0, 100);
  const limit = Math.max(1, Math.min(60, Math.floor(input.limit ?? 50)));
  const nowIso = now.toISOString();
  const rows = await database.prepare(
    `SELECT c.conversation_id AS conversationId,c.conversation_type AS conversationType,
            c.name,c.message_count AS messageCount,c.last_message_sequence AS lastMessageSequence,
            c.last_message_at AS lastMessageAt,c.last_message_preview AS lastMessagePreview,
            mine.member_role AS memberRole,mine.last_read_sequence AS lastReadSequence,
            EXISTS (SELECT 1 FROM support_team_saved_conversations saved
              WHERE saved.conversation_id=c.conversation_id AND saved.principal_id=mine.principal_id) AS isSaved,
            EXISTS (SELECT 1 FROM support_team_notification_preferences pref
              WHERE pref.conversation_id=c.conversation_id AND pref.principal_id=mine.principal_id
                AND (pref.muted_until_at IS NULL OR pref.muted_until_at>?)) AS isMuted,
            (SELECT COUNT(*) FROM support_team_members m2
              WHERE m2.conversation_id=c.conversation_id AND m2.left_at IS NULL) AS memberCount,
            (SELECT p.display_name FROM support_team_members m2
              JOIN support_principals p ON p.principal_id=m2.principal_id
             WHERE m2.conversation_id=c.conversation_id AND m2.left_at IS NULL
               AND m2.principal_id<>? ORDER BY p.display_name COLLATE NOCASE LIMIT 1) AS otherMemberName,
            (SELECT COUNT(*) FROM support_team_messages msg
              WHERE msg.conversation_id=c.conversation_id AND msg.sequence>mine.last_read_sequence
                AND msg.sender_principal_id<>?) AS unreadCount,
            (SELECT COUNT(*) FROM support_team_mentions mention
              JOIN support_team_messages msg ON msg.message_id=mention.message_id
             WHERE mention.conversation_id=c.conversation_id AND mention.principal_id=?
               AND msg.sequence>mine.last_read_sequence) AS mentionCount
       FROM support_team_conversations c
       JOIN support_team_members mine ON mine.conversation_id=c.conversation_id
      WHERE mine.principal_id=? AND mine.left_at IS NULL AND c.status='active'
        AND (?='all'
          OR (? IN ('direct','group') AND c.conversation_type=?)
          OR (?='mentions' AND EXISTS (
            SELECT 1 FROM support_team_mentions m
            JOIN support_team_messages msg ON msg.message_id=m.message_id
            WHERE m.conversation_id=c.conversation_id AND m.principal_id=?
              AND msg.sequence>mine.last_read_sequence
          ))
          OR (?='saved' AND EXISTS (
            SELECT 1 FROM support_team_saved_conversations saved
            WHERE saved.conversation_id=c.conversation_id AND saved.principal_id=mine.principal_id
          )))
        AND (?='' OR COALESCE(c.name,'') LIKE '%'||?||'%' OR EXISTS (
          SELECT 1 FROM support_team_members sm JOIN support_principals p ON p.principal_id=sm.principal_id
           WHERE sm.conversation_id=c.conversation_id AND sm.left_at IS NULL
             AND sm.principal_id<>? AND (p.display_name LIKE '%'||?||'%' OR p.email_normalized LIKE '%'||?||'%')
        ))
      ORDER BY c.last_message_at DESC,c.conversation_id DESC LIMIT ?`,
  ).bind(
    nowIso, input.principalId, input.principalId, input.principalId, input.principalId,
    type, type, type, type, input.principalId, type,
    search, search, input.principalId, search, search, limit,
  ).all<{
    conversationId: string; conversationType: TeamConversationType; name: string | null;
    messageCount: number; lastMessageSequence: number; lastMessageAt: string; lastMessagePreview: string;
    memberRole: TeamMemberRole; lastReadSequence: number; memberCount: number; otherMemberName: string | null;
    unreadCount: number; mentionCount: number; isSaved: number; isMuted: number;
  }>();
  if (!rows.success) throw new HttpError(503, "team_conversation_list_unavailable", "Team conversations could not be loaded.");
  return { items: rows.results };
}

export async function getTeamConversation(database: D1Database, conversationId: string, principalId: string, limit = 50, aroundSequence = 0, now = new Date()) {
  const member = await assertTeamMembership(database, conversationId, principalId);
  const members = await database.prepare(
    `SELECT m.principal_id AS principalId,p.display_name AS displayName,p.email_normalized AS email,
            m.member_role AS memberRole,m.joined_at AS joinedAt,
            m.last_read_sequence AS lastReadSequence,
            CASE WHEN EXISTS (
              SELECT 1 FROM support_team_presence presence
               WHERE presence.principal_id=m.principal_id AND presence.last_seen_at>=?
            ) THEN 1 ELSE 0 END AS isOnline,
            CASE WHEN EXISTS (
              SELECT 1 FROM support_team_presence presence
               WHERE presence.principal_id=m.principal_id AND presence.conversation_id=?
                 AND presence.typing_until_at>? AND presence.last_seen_at>=?
            ) THEN 1 ELSE 0 END AS isTyping
       FROM support_team_members m
       JOIN support_principals p ON p.principal_id=m.principal_id
      WHERE m.conversation_id=? AND m.left_at IS NULL
      ORDER BY CASE m.member_role WHEN 'owner' THEN 0 WHEN 'moderator' THEN 1 ELSE 2 END,
               p.display_name COLLATE NOCASE,p.principal_id`,
  ).bind(
    new Date(now.getTime()-45_000).toISOString(),conversationId,now.toISOString(),
    new Date(now.getTime()-45_000).toISOString(),conversationId,
  ).all<{
    principalId: string; displayName: string | null; email: string | null;
    memberRole: TeamMemberRole; joinedAt: string; lastReadSequence: number;
    isOnline: number; isTyping: number;
  }>();
  if (!members.success) throw new HttpError(503, "team_members_unavailable", "Conversation members could not be loaded.");
  const bounded = Math.max(1, Math.min(100, Math.floor(limit) || 50));
  const around = aroundSequence ?? 0;
  if (around !== 0 && (!Number.isSafeInteger(around) || around < 1)) {
    throw new HttpError(400, "team_message_sequence_invalid", "The requested message position is invalid.");
  }
  const rows = await database.prepare(
    `SELECT msg.message_id AS messageId,msg.sequence,msg.sender_principal_id AS senderPrincipalId,
            sender.display_name AS senderName,msg.body,msg.reply_to_message_id AS replyToMessageId,
            parent.sequence AS replyToSequence,parent.body AS replyToBody,
            parent_sender.display_name AS replyToSenderName,
            (SELECT COUNT(*) FROM support_team_messages replies
              WHERE replies.reply_to_message_id=msg.message_id AND replies.deleted_at IS NULL) AS replyCount,
            msg.created_at AS createdAt,msg.edited_at AS editedAt,
            COALESCE((SELECT json_group_array(mention.principal_id) FROM support_team_mentions mention
                       WHERE mention.message_id=msg.message_id),'[]') AS mentionsJson
       FROM support_team_messages msg
       JOIN support_principals sender ON sender.principal_id=msg.sender_principal_id
       LEFT JOIN support_team_messages parent ON parent.message_id=msg.reply_to_message_id
         AND parent.conversation_id=msg.conversation_id
       LEFT JOIN support_principals parent_sender ON parent_sender.principal_id=parent.sender_principal_id
      WHERE msg.conversation_id=? AND msg.deleted_at IS NULL
        AND (?=0 OR (msg.sequence >= CASE WHEN ? > 30 THEN ? - 30 ELSE 1 END
                     AND msg.sequence <= ? + 30))
      ORDER BY CASE WHEN ? > 0 THEN msg.sequence END ASC,
               CASE WHEN ? = 0 THEN msg.sequence END DESC
      LIMIT ?`,
  ).bind(conversationId, around, around, around, around, around, around, bounded).all<{
    messageId: string; sequence: number; senderPrincipalId: string; senderName: string | null;
    body: string; replyToMessageId: string | null; replyToSequence: number | null;
    replyToBody: string | null; replyToSenderName: string | null; replyCount: number;
    createdAt: string; editedAt: string | null; mentionsJson: string;
  }>();
  if (!rows.success) throw new HttpError(503, "team_messages_unavailable", "Team messages could not be loaded.");
  const orderedRows = around > 0 ? rows.results : [...rows.results].reverse();
  const messages = orderedRows.map(row => ({
    messageId: row.messageId, sequence: row.sequence,
    senderPrincipalId: row.senderPrincipalId, senderName: row.senderName ?? "HelpCenter staff",
    body: row.body, replyToMessageId: row.replyToMessageId,
    replyContext: row.replyToMessageId && row.replyToSequence !== null ? {
      messageId: row.replyToMessageId, sequence: row.replyToSequence,
      senderName: row.replyToSenderName ?? "HelpCenter staff", body: row.replyToBody ?? "Message unavailable",
    } : null,
    replyCount: row.replyCount,
    createdAt: row.createdAt, editedAt: row.editedAt,
    mentions: JSON.parse(row.mentionsJson) as string[],
    seenBy: [] as string[],
    reactions: [] as Array<{ emoji: string; count: number; reactedByMe: boolean }>,
    attachments: [] as Array<{ attachmentId:string; fileName:string; contentType:string; byteSize:number; scanStatus:string; available:boolean; downloadUrl:string|null }>,
  }));
  // Read receipts are returned only for messages authored by the current viewer.
  // A member's read cursor is conversation-scoped, so it covers every message
  // at or below that sequence and automatically excludes members who have left.
  for (const message of messages) {
    if (message.senderPrincipalId !== principalId) continue;
    message.seenBy = members.results
      .filter(reader => reader.principalId !== principalId && reader.lastReadSequence >= message.sequence)
      .map(reader => reader.displayName ?? "HelpCenter staff");
  }
  if (messages.length) {
    const messageIds = messages.map(message => message.messageId);
    const reactions = await database.prepare(
      `SELECT message_id AS messageId,emoji,COUNT(*) AS reactionCount,
              MAX(CASE WHEN principal_id=? THEN 1 ELSE 0 END) AS reactedByMe
         FROM support_team_reactions
        WHERE message_id IN (SELECT value FROM json_each(?))
        GROUP BY message_id,emoji ORDER BY emoji`,
    ).bind(principalId, JSON.stringify(messageIds)).all<{
      messageId: string; emoji: string; reactionCount: number; reactedByMe: number;
    }>();
    if (!reactions.success) throw new HttpError(503, "team_reactions_unavailable", "Team reactions could not be loaded.");
    const byMessage = new Map<string, Array<{ emoji: string; count: number; reactedByMe: boolean }>>();
    for (const reaction of reactions.results) {
      const items = byMessage.get(reaction.messageId) ?? [];
      items.push({ emoji: reaction.emoji, count: reaction.reactionCount, reactedByMe: reaction.reactedByMe === 1 });
      byMessage.set(reaction.messageId, items);
    }
    for (const message of messages) message.reactions = byMessage.get(message.messageId) ?? [];
  }
  const pins = await database.prepare(
    `SELECT pin.message_id AS messageId,msg.sequence,msg.body,msg.created_at AS createdAt,
            msg.sender_principal_id AS senderPrincipalId,sender.display_name AS senderName,
            pin.pinned_by_principal_id AS pinnedByPrincipalId,pinner.display_name AS pinnedByName,
            pin.pinned_at AS pinnedAt
       FROM support_team_message_pins pin
       JOIN support_team_messages msg ON msg.message_id=pin.message_id
       JOIN support_principals sender ON sender.principal_id=msg.sender_principal_id
       JOIN support_principals pinner ON pinner.principal_id=pin.pinned_by_principal_id
      WHERE pin.conversation_id=? AND msg.deleted_at IS NULL
      ORDER BY pin.pinned_at DESC,pin.message_id DESC LIMIT 10`,
  ).bind(conversationId).all<{
    messageId:string;sequence:number;body:string;createdAt:string;senderPrincipalId:string;
    senderName:string|null;pinnedByPrincipalId:string;pinnedByName:string|null;pinnedAt:string;
  }>();
  if (!pins.success) throw new HttpError(503,"team_pins_unavailable","Pinned messages could not be loaded.");
  const pinnedIds = new Set(pins.results.map(pin => pin.messageId));
  for (const message of messages) (message as typeof message & {isPinned:boolean}).isPinned = pinnedIds.has(message.messageId);
  const saved = await database.prepare(
    "SELECT 1 AS saved FROM support_team_saved_conversations WHERE conversation_id=? AND principal_id=? LIMIT 1",
  ).bind(conversationId,principalId).first<{saved:number}>();
  const muted = await database.prepare(
    "SELECT 1 AS muted FROM support_team_notification_preferences WHERE conversation_id=? AND principal_id=? AND (muted_until_at IS NULL OR muted_until_at>?) LIMIT 1",
  ).bind(conversationId,principalId,now.toISOString()).first<{muted:number}>();
  const attachmentsByMessage = await listTeamMessageAttachments(
    database, messages.map(message => message.messageId), principalId,
  );
  for (const message of messages) {
    message.attachments = (attachmentsByMessage.get(message.messageId) ?? []).map(attachment => ({
      attachmentId: attachment.attachmentId,
      fileName: attachment.fileName,
      contentType: attachment.contentType,
      byteSize: attachment.byteSize,
      scanStatus: attachment.scanStatus,
      available: attachment.status === "attached" && attachment.scanStatus === "clean",
      downloadUrl: attachment.scanStatus === "clean" ? "/v1/agent/team/attachments/" + attachment.attachmentId : null,
    }));
  }
  const latest = messages.at(-1)?.sequence ?? 0;
  return {
    conversation: {
      conversationId: member.conversationId, conversationType: member.conversationType,
      name: member.name, memberRole: member.memberRole,
      lastReadSequence: member.lastReadSequence, lastMessageSequence: member.lastMessageSequence,
      isSaved: Boolean(saved),
      isMuted: Boolean(muted),
    },
    pinnedMessages: pins.results.map(pin => ({
      messageId:pin.messageId,sequence:pin.sequence,body:pin.body,createdAt:pin.createdAt,
      senderPrincipalId:pin.senderPrincipalId,senderName:pin.senderName ?? "HelpCenter staff",
      pinnedByPrincipalId:pin.pinnedByPrincipalId,pinnedByName:pin.pinnedByName ?? "HelpCenter staff",
      pinnedAt:pin.pinnedAt,
    })),
    members: members.results.map(row => ({
       ...row,displayName:row.displayName ?? "HelpCenter staff",
       isOnline:row.isOnline===1,isTyping:row.isTyping===1,
     })),
    messages,
    hasMore: around > 0
      ? (orderedRows[0]?.sequence ?? 0) > 1
      : rows.results.length === bounded && (rows.results[0]?.sequence ?? 0) > 1,
    nextBeforeSequence: around > 0
      ? orderedRows[0]?.sequence ?? null
      : rows.results.length === bounded ? rows.results[0]?.sequence ?? null : null,
    hasMoreAfter: around > 0 && (orderedRows.at(-1)?.sequence ?? 0) < member.lastMessageSequence,
    latestSequence: member.lastMessageSequence || latest,
  };
}


function validateTeamSearchDate(value: unknown, endOfDay: boolean, field: string): string {
  if (value === undefined || value === null || value === "") return "";
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new HttpError(400, "team_message_search_date_invalid", `The ${field} date must use YYYY-MM-DD format.`);
  }
  const date = new Date(value + "T00:00:00.000Z");
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, "team_message_search_date_invalid", `The ${field} date is not valid.`);
  }
  return endOfDay ? value + "T23:59:59.999Z" : value + "T00:00:00.000Z";
}

function teamSearchExcerpt(body: string, query: string): string {
  const compact = body.replace(/\s+/g, " ").trim();
  if (!query) return compact.slice(0, 260);
  const index = compact.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  if (index < 0) return compact.slice(0, 260);
  const start = Math.max(0, index - 90);
  const end = Math.min(compact.length, index + query.length + 130);
  return (start > 0 ? "…" : "") + compact.slice(start, end) + (end < compact.length ? "…" : "");
}

export async function searchTeamMessages(database: D1Database, input: {
  principalId: string;
  query?: unknown;
  conversationId?: unknown;
  senderPrincipalId?: unknown;
  from?: unknown;
  to?: unknown;
  attachmentsOnly?: boolean;
  before?: unknown;
  beforeMessageId?: unknown;
  limit?: number;
}) {
  const query = typeof input.query === "string" ? input.query.trim() : "";
  if (query.length === 1 || query.length > 100) {
    throw new HttpError(400, "team_message_search_query_invalid", "Enter at least two characters, up to 100 characters.");
  }
  const conversationId = typeof input.conversationId === "string" ? input.conversationId.trim() : "";
  const senderPrincipalId = typeof input.senderPrincipalId === "string" ? input.senderPrincipalId.trim() : "";
  if (conversationId && !ID_RE.test(conversationId)) {
    throw new HttpError(400, "team_message_search_conversation_invalid", "The conversation filter is invalid.");
  }
  if (senderPrincipalId && !ID_RE.test(senderPrincipalId)) {
    throw new HttpError(400, "team_message_search_sender_invalid", "The sender filter is invalid.");
  }
  const from = validateTeamSearchDate(input.from, false, "Start");
  const to = validateTeamSearchDate(input.to, true, "End");
  if (from && to && from > to) {
    throw new HttpError(400, "team_message_search_date_range_invalid", "The end date must be on or after the start date.");
  }
  const attachmentsOnly = input.attachmentsOnly === true;
  if (!query && !conversationId && !senderPrincipalId && !from && !to && !attachmentsOnly) {
    throw new HttpError(400, "team_message_search_filter_required", "Enter a phrase or choose at least one search filter.");
  }
  const before = typeof input.before === "string" ? input.before : "";
  const beforeMessageId = typeof input.beforeMessageId === "string" ? input.beforeMessageId : "";
  if (Boolean(before) !== Boolean(beforeMessageId)) {
    throw new HttpError(400, "team_message_search_cursor_invalid", "The search continuation token is invalid.");
  }
  if (before) {
    const timestamp = Date.parse(before);
    if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString() !== before || !ID_RE.test(beforeMessageId)) {
      throw new HttpError(400, "team_message_search_cursor_invalid", "The search continuation token is invalid.");
    }
  }
  const requestedLimit = Number.isFinite(input.limit) ? Math.floor(input.limit as number) : 25;
  const bounded = Math.max(1, Math.min(50, requestedLimit || 25));
  const rows = await database.prepare(
    `SELECT msg.message_id AS messageId,msg.sequence,msg.conversation_id AS conversationId,
            msg.sender_principal_id AS senderPrincipalId,sender.display_name AS senderName,
            msg.body,msg.created_at AS createdAt,c.conversation_type AS conversationType,
            CASE WHEN c.conversation_type='group' THEN c.name ELSE COALESCE((
              SELECT p2.display_name FROM support_team_members m2
              JOIN support_principals p2 ON p2.principal_id=m2.principal_id
              WHERE m2.conversation_id=c.conversation_id AND m2.left_at IS NULL
                AND m2.principal_id<>? ORDER BY p2.display_name COLLATE NOCASE LIMIT 1
            ),'Direct message') END AS conversationLabel,
            COALESCE((SELECT json_group_array(json_object(
              'attachmentId',a.attachment_id,'fileName',a.file_name,
              'contentType',a.content_type,'byteSize',a.byte_size,'scanStatus',a.scan_status
            )) FROM support_team_attachments a
              WHERE a.message_id=msg.message_id AND a.status='attached'),'[]') AS attachmentsJson
       FROM support_team_messages msg
       JOIN support_team_conversations c ON c.conversation_id=msg.conversation_id
       JOIN support_team_members mine ON mine.conversation_id=msg.conversation_id
         AND mine.principal_id=? AND mine.left_at IS NULL
       JOIN support_principals sender ON sender.principal_id=msg.sender_principal_id
      WHERE c.status='active' AND msg.deleted_at IS NULL
        AND (?='' OR msg.conversation_id=?)
        AND (?='' OR msg.sender_principal_id=?)
        AND (?='' OR msg.created_at>=?)
        AND (?='' OR msg.created_at<=?)
        AND (?=0 OR EXISTS (
          SELECT 1 FROM support_team_attachments ax
           WHERE ax.message_id=msg.message_id AND ax.status='attached'
        ))
        AND (?='' OR instr(lower(msg.body),lower(?))>0
          OR instr(lower(COALESCE(sender.display_name,'')),lower(?))>0
          OR EXISTS (SELECT 1 FROM support_team_attachments aq
            WHERE aq.message_id=msg.message_id AND aq.status='attached'
              AND instr(lower(aq.file_name),lower(?))>0))
        AND (?='' OR msg.created_at<? OR (msg.created_at=? AND msg.message_id<?))
      ORDER BY msg.created_at DESC,msg.message_id DESC
      LIMIT ?`,
  ).bind(
    input.principalId, input.principalId,
    conversationId, conversationId,
    senderPrincipalId, senderPrincipalId,
    from, from, to, to,
    attachmentsOnly ? 1 : 0,
    query, query, query, query,
    before, before, before, beforeMessageId,
    bounded + 1,
  ).all<{
    messageId: string; sequence: number; conversationId: string; senderPrincipalId: string;
    senderName: string | null; body: string; createdAt: string; conversationType: TeamConversationType;
    conversationLabel: string; attachmentsJson: string;
  }>();
  if (!rows.success) throw new HttpError(503, "team_message_search_unavailable", "Team message search could not be completed.");
  const hasMore = rows.results.length > bounded;
  const selected = rows.results.slice(0, bounded);
  const items = selected.map(row => {
    let attachments: Array<{ attachmentId: string; fileName: string; contentType: string; byteSize: number; scanStatus: string }> = [];
    try { attachments = JSON.parse(row.attachmentsJson) as typeof attachments; } catch { attachments = []; }
    return {
      messageId: row.messageId, sequence: row.sequence, conversationId: row.conversationId,
      conversationType: row.conversationType, conversationLabel: row.conversationLabel,
      senderPrincipalId: row.senderPrincipalId, senderName: row.senderName ?? "HelpCenter staff",
      body: row.body, excerpt: teamSearchExcerpt(row.body, query), createdAt: row.createdAt,
      attachments,
    };
  });
  const last = selected.at(-1);
  return {
    items, hasMore,
    nextCursor: hasMore && last ? { before: last.createdAt, beforeMessageId: last.messageId } : null,
  };
}

export async function listTeamStaff(database: D1Database, search = "") {
  const query = search.trim().slice(0, 100);
  const rows = await database.prepare(
    `SELECT p.principal_id AS principalId,p.display_name AS displayName,p.email_normalized AS email
       FROM support_principals p
      WHERE p.status='active' AND p.principal_type IN ('agent','admin')
        AND EXISTS (SELECT 1 FROM principal_roles r WHERE r.principal_id=p.principal_id
          AND r.revoked_at IS NULL AND r.role IN ('agent','supervisor','admin'))
        AND (?='' OR p.display_name LIKE '%'||?||'%' OR p.email_normalized LIKE '%'||?||'%')
      ORDER BY p.display_name COLLATE NOCASE,p.principal_id LIMIT 100`,
  ).bind(query, query, query).all<{ principalId: string; displayName: string | null; email: string | null }>();
  if (!rows.success) throw new HttpError(503, "team_staff_list_unavailable", "Staff directory could not be loaded.");
  return { items: rows.results.map(row => ({ ...row, displayName: row.displayName ?? "HelpCenter staff" })) };
}

export async function sendTeamMessage(database: D1Database, input: {
  conversationId: string; senderPrincipalId: string; body?: unknown;
  clientMessageId?: unknown; mentionPrincipalIds?: unknown; replyToMessageId?: unknown; attachmentIds?: unknown;
}, now = new Date()) {
  const member = await assertTeamMembership(database, input.conversationId, input.senderPrincipalId);
  const body = safeBody(input.body);
  if (!body || body.length > MAX_MESSAGE_LENGTH) {
    throw new HttpError(400, "team_message_body_invalid", "Team messages must contain between 1 and 8,000 characters.");
  }
  const clientMessageId = typeof input.clientMessageId === "string" ? input.clientMessageId.trim() : "";
  if (!CLIENT_ID_RE.test(clientMessageId)) {
    throw new HttpError(400, "team_message_idempotency_required", "A unique client message ID is required.");
  }
  const existing = await database.prepare(
    "SELECT message_id AS messageId,sequence FROM support_team_messages WHERE conversation_id=? AND sender_principal_id=? AND client_message_id=? LIMIT 1",
  ).bind(input.conversationId, input.senderPrincipalId, clientMessageId).first<{ messageId: string; sequence: number }>();
  if (existing) return { ...existing, duplicate: true };

  const attachmentIds = normalizeTeamAttachmentIds(input.attachmentIds);
  const at = now.toISOString();
  if (attachmentIds.length) {
    const ready = await database.prepare(
      `SELECT COUNT(*) AS total FROM support_team_attachments
        WHERE attachment_id IN (SELECT value FROM json_each(?))
          AND conversation_id=? AND uploaded_by_principal_id=?
          AND status='staged' AND scan_status IN ('pending','clean')
          AND expires_at>?`,
    ).bind(JSON.stringify(attachmentIds),input.conversationId,input.senderPrincipalId,at)
      .first<{total:number}>();
    if ((ready?.total ?? 0) !== attachmentIds.length) {
      throw new HttpError(409,"team_attachment_not_ready","One or more files are expired, unavailable, or do not belong to this conversation.");
    }
  }

  const replyToMessageId = typeof input.replyToMessageId === "string" ? input.replyToMessageId.trim() : null;
  if (replyToMessageId) {
    const reply = await database.prepare(
      "SELECT message_id FROM support_team_messages WHERE message_id=? AND conversation_id=? AND deleted_at IS NULL LIMIT 1",
    ).bind(replyToMessageId, input.conversationId).first<{ message_id: string }>();
    if (!reply) throw new HttpError(400, "team_reply_target_invalid", "The message being replied to is not in this conversation.");
  }
  const rawMentions = Array.isArray(input.mentionPrincipalIds)
    ? input.mentionPrincipalIds.filter((id): id is string => typeof id === "string").map(id => id.trim())
    : [];
  if (rawMentions.length > 20) throw new HttpError(400, "team_mentions_exceeded", "A message can mention up to 20 colleagues.");
  const mentions = [...new Set(rawMentions)].filter(id => id !== input.senderPrincipalId);
  if (mentions.length) {
    const active = await activeStaffIds(database, mentions);
    if (active.length !== mentions.length) throw new HttpError(400, "team_mention_target_invalid", "One or more mentioned colleagues are not active staff.");
    const placeholders = mentions.map(() => "?").join(",");
    const inConversation = await database.prepare(
      `SELECT principal_id AS principalId FROM support_team_members
        WHERE conversation_id=? AND left_at IS NULL AND principal_id IN (${placeholders})`,
    ).bind(input.conversationId, ...mentions).all<{ principalId: string }>();
    if (!inConversation.success || inConversation.results.length !== mentions.length) {
      throw new HttpError(400, "team_mention_target_not_member", "You can only mention members of this conversation.");
    }
  }
  const messageId = crypto.randomUUID();
  const preview = body.replace(/\s+/g, " ").slice(0, 240);
  const statements: D1PreparedStatement[] = [
    database.prepare(
      `UPDATE support_team_conversations
          SET last_message_sequence=last_message_sequence+1,message_count=message_count+1,
              last_message_at=?,last_message_preview=?,updated_at=?
        WHERE conversation_id=? AND status='active'
          AND EXISTS (SELECT 1 FROM support_team_members
            WHERE conversation_id=? AND principal_id=? AND left_at IS NULL)
          AND (SELECT COUNT(*) FROM support_team_attachments a
            WHERE a.attachment_id IN (SELECT value FROM json_each(?))
              AND a.conversation_id=? AND a.uploaded_by_principal_id=?
              AND a.status='staged' AND a.scan_status IN ('pending','clean')
              AND a.expires_at>?)=?`,
    ).bind(at, preview, at, input.conversationId, input.conversationId, input.senderPrincipalId,
      JSON.stringify(attachmentIds),input.conversationId,input.senderPrincipalId,at,attachmentIds.length),
    database.prepare(
      `INSERT INTO support_team_messages
        (message_id,conversation_id,sequence,sender_principal_id,client_message_id,body,reply_to_message_id,created_at)
       SELECT ?,conversation_id,last_message_sequence,?,?,?,?,?
         FROM support_team_conversations c
        WHERE conversation_id=? AND status='active'
          AND EXISTS (SELECT 1 FROM support_team_members
            WHERE conversation_id=c.conversation_id AND principal_id=? AND left_at IS NULL)
          AND (SELECT COUNT(*) FROM support_team_attachments a
            WHERE a.attachment_id IN (SELECT value FROM json_each(?))
              AND a.conversation_id=? AND a.uploaded_by_principal_id=?
              AND a.status='staged' AND a.scan_status IN ('pending','clean')
              AND a.expires_at>?)=?`,
    ).bind(messageId, input.senderPrincipalId, clientMessageId, body, replyToMessageId, at,
      input.conversationId,input.senderPrincipalId,JSON.stringify(attachmentIds),
      input.conversationId,input.senderPrincipalId,at,attachmentIds.length),
  ];
  if (attachmentIds.length) {
    statements.push(database.prepare(
      `UPDATE support_team_attachments
          SET message_id=?,status='attached',attached_at=?,expires_at=NULL
        WHERE attachment_id IN (SELECT value FROM json_each(?))
          AND conversation_id=? AND uploaded_by_principal_id=?
          AND status='staged' AND scan_status IN ('pending','clean') AND expires_at>?
          AND EXISTS (SELECT 1 FROM support_team_messages WHERE message_id=? AND conversation_id=?)`,
    ).bind(messageId,at,JSON.stringify(attachmentIds),input.conversationId,input.senderPrincipalId,at,messageId,input.conversationId));
  }
  for (const principalId of mentions) {
    statements.push(database.prepare(
      `INSERT INTO support_team_mentions (message_id,conversation_id,principal_id,created_at)
       VALUES (?,?,?,?)`,
    ).bind(messageId, input.conversationId, principalId, at));
  }
  const outboxPayload = JSON.stringify({
    team_conversation_id: input.conversationId, message_id: messageId,
    sender_principal_id: input.senderPrincipalId, sequence_hint: null,
  });
  statements.push(database.prepare(
    `INSERT INTO support_outbox
      (event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at)
     SELECT ?,'conversation',?,'team.message.created',?,?,'pending',0,?,?
      WHERE EXISTS (SELECT 1 FROM support_team_messages WHERE message_id=?)
     ON CONFLICT(event_key) DO NOTHING`,
  ).bind(crypto.randomUUID(), input.conversationId, "team.message.created:" + input.conversationId + ":" + messageId,
    outboxPayload, at, at, messageId));

  try {
    const result = await database.batch(statements);
    if (result.some(item => !item.success) || result[1]?.meta?.changes !== 1 ||
        (attachmentIds.length && result[2]?.meta?.changes !== attachmentIds.length)) throw new Error("team_message_save_failed");
    const saved = await database.prepare(
      "SELECT sequence FROM support_team_messages WHERE message_id=? LIMIT 1",
    ).bind(messageId).first<{ sequence: number }>();
    if (!saved) throw new Error("team_message_sequence_missing");
    return { messageId, sequence: saved.sequence, duplicate: false };
  } catch (error) {
    const duplicate = await database.prepare(
      "SELECT message_id AS messageId,sequence FROM support_team_messages WHERE conversation_id=? AND sender_principal_id=? AND client_message_id=? LIMIT 1",
    ).bind(input.conversationId, input.senderPrincipalId, clientMessageId).first<{ messageId: string; sequence: number }>();
    if (duplicate) return { ...duplicate, duplicate: true };
    throw new HttpError(503, "team_message_save_failed", "The Team message could not be saved. Please retry.");
  }
}

async function getActiveTeamMessage(database: D1Database, messageId: string, principalId: string) {
  const row = await database.prepare(
    `SELECT msg.message_id AS messageId,msg.conversation_id AS conversationId,
            msg.sender_principal_id AS senderPrincipalId,msg.body,msg.created_at AS createdAt,
            msg.deleted_at AS deletedAt
       FROM support_team_messages msg
       JOIN support_team_conversations c ON c.conversation_id=msg.conversation_id
       JOIN support_team_members m ON m.conversation_id=c.conversation_id
      WHERE msg.message_id=? AND m.principal_id=? AND m.left_at IS NULL AND c.status='active'
      LIMIT 1`,
  ).bind(messageId, principalId).first<{
    messageId: string; conversationId: string; senderPrincipalId: string;
    body: string; createdAt: string; deletedAt: string | null;
  }>();
  if (!row) throw new HttpError(404, "team_message_not_found", "The Team message was not found.");
  return row;
}

export async function editTeamMessage(database: D1Database, input: {
  messageId: string; actorPrincipalId: string; body?: unknown;
}, now = new Date()) {
  const row = await getActiveTeamMessage(database, input.messageId, input.actorPrincipalId);
  if (row.senderPrincipalId !== input.actorPrincipalId) {
    throw new HttpError(403, "team_message_edit_forbidden", "You can edit only your own Team messages.");
  }
  if (row.deletedAt) throw new HttpError(409, "team_message_deleted", "A deleted message cannot be edited.");
  const body = safeBody(input.body);
  if (!body || body.length > MAX_MESSAGE_LENGTH) {
    throw new HttpError(400, "team_message_body_invalid", "Team messages must contain between 1 and 8,000 characters.");
  }
  const cutoff = new Date(now.getTime() - TEAM_MESSAGE_EDIT_WINDOW_MS).toISOString();
  if (row.createdAt < cutoff || row.createdAt > now.toISOString()) {
    throw new HttpError(409, "team_message_edit_window_expired", "Messages can be edited for 15 minutes after they are sent.");
  }
  const at = now.toISOString();
  const preview = body.replace(/\\s+/g, " ").slice(0, 240);
  const result = await database.batch([
    database.prepare(
      `UPDATE support_team_messages SET body=?,edited_at=?
        WHERE message_id=? AND sender_principal_id=? AND deleted_at IS NULL
          AND created_at>=? AND created_at<=?
          AND EXISTS (SELECT 1 FROM support_team_members m
            JOIN support_team_conversations c ON c.conversation_id=m.conversation_id
            WHERE m.conversation_id=support_team_messages.conversation_id
              AND m.principal_id=? AND m.left_at IS NULL AND c.status='active')`,
    ).bind(body, at, input.messageId, input.actorPrincipalId, cutoff, at, input.actorPrincipalId),
    database.prepare(
      `UPDATE support_team_conversations SET last_message_preview=?
        WHERE conversation_id=? AND last_message_sequence=(
          SELECT sequence FROM support_team_messages WHERE message_id=? AND edited_at=? AND deleted_at IS NULL
        )`,
    ).bind(preview, row.conversationId, input.messageId, at),
  ]);
  if (result.some(item => !item.success) || result[0]?.meta?.changes !== 1) {
    throw new HttpError(409, "team_message_edit_conflict", "The message could not be edited. Refresh and try again.");
  }
  return { messageId: input.messageId, editedAt: at, body };
}

export async function deleteTeamMessage(database: D1Database, input: {
  messageId: string; actorPrincipalId: string;
}, now = new Date()) {
  const row = await getActiveTeamMessage(database, input.messageId, input.actorPrincipalId);
  if (row.senderPrincipalId !== input.actorPrincipalId) {
    throw new HttpError(403, "team_message_delete_forbidden", "You can delete only your own Team messages.");
  }
  if (row.deletedAt) return { messageId: input.messageId, deleted: true, duplicate: true };
  const cutoff = new Date(now.getTime() - TEAM_MESSAGE_EDIT_WINDOW_MS).toISOString();
  const at = now.toISOString();
  if (row.createdAt < cutoff || row.createdAt > at) {
    throw new HttpError(409, "team_message_delete_window_expired", "Messages can be deleted for 15 minutes after they are sent.");
  }
  const result = await database.batch([
    database.prepare(
      `UPDATE support_team_messages SET deleted_at=?,body='Message deleted'
        WHERE message_id=? AND sender_principal_id=? AND deleted_at IS NULL
          AND created_at>=? AND created_at<=?
          AND EXISTS (SELECT 1 FROM support_team_members m
            JOIN support_team_conversations c ON c.conversation_id=m.conversation_id
            WHERE m.conversation_id=support_team_messages.conversation_id
              AND m.principal_id=? AND m.left_at IS NULL AND c.status='active')`,
    ).bind(at, input.messageId, input.actorPrincipalId, cutoff, at, input.actorPrincipalId),
    database.prepare(
      `DELETE FROM support_team_mentions WHERE message_id=? AND EXISTS
        (SELECT 1 FROM support_team_messages WHERE message_id=? AND deleted_at=?)`,
    ).bind(input.messageId, input.messageId, at),
    database.prepare(
      `DELETE FROM support_team_reactions WHERE message_id=? AND EXISTS
        (SELECT 1 FROM support_team_messages WHERE message_id=? AND deleted_at=?)`,
    ).bind(input.messageId, input.messageId, at),
    database.prepare(
      `DELETE FROM support_team_message_pins WHERE message_id=?
        AND EXISTS (SELECT 1 FROM support_team_messages WHERE message_id=? AND deleted_at=?)`,
    ).bind(input.messageId,input.messageId,at),
    database.prepare(
      `UPDATE support_team_attachments SET status='deleted',deleted_at=?
        WHERE message_id=? AND status='attached'
          AND EXISTS (SELECT 1 FROM support_team_messages WHERE message_id=? AND deleted_at=?)`,
    ).bind(at,input.messageId,input.messageId,at),
    database.prepare(
      `UPDATE support_team_conversations
          SET message_count=CASE WHEN message_count>0 THEN message_count-1 ELSE 0 END,
              last_message_preview=CASE WHEN last_message_sequence=(
                SELECT sequence FROM support_team_messages WHERE message_id=?
              ) THEN COALESCE((
                SELECT substr(replace(body,char(10),' '),1,240) FROM support_team_messages
                 WHERE conversation_id=? AND deleted_at IS NULL ORDER BY sequence DESC LIMIT 1
              ),'') ELSE last_message_preview END,
              last_message_at=CASE WHEN last_message_sequence=(
                SELECT sequence FROM support_team_messages WHERE message_id=?
              ) THEN COALESCE((
                SELECT created_at FROM support_team_messages
                 WHERE conversation_id=? AND deleted_at IS NULL ORDER BY sequence DESC LIMIT 1
              ),created_at) ELSE last_message_at END
        WHERE conversation_id=? AND EXISTS (
          SELECT 1 FROM support_team_messages WHERE message_id=? AND deleted_at=?
        )`,
    ).bind(input.messageId, row.conversationId, input.messageId, row.conversationId,
      row.conversationId, input.messageId, at),
  ]);
  if (result.some(item => !item.success) || result[0]?.meta?.changes !== 1) {
    throw new HttpError(409, "team_message_delete_conflict", "The message could not be deleted. Refresh and try again.");
  }
  return { messageId: input.messageId, deleted: true, duplicate: false };
}

function validateTeamReactionEmoji(value: unknown): string {
  const emoji = typeof value === "string" ? value.trim() : "";
  if (!TEAM_REACTION_EMOJIS.has(emoji)) {
    throw new HttpError(400, "team_reaction_emoji_invalid", "Choose one of the supported Team reaction emojis.");
  }
  return emoji;
}

export async function addTeamMessageReaction(database: D1Database, input: {
  messageId: string; principalId: string; emoji?: unknown;
}, now = new Date()) {
  const emoji = validateTeamReactionEmoji(input.emoji);
  await getActiveTeamMessage(database, input.messageId, input.principalId);
  const result = await database.prepare(
    `INSERT INTO support_team_reactions (message_id,principal_id,emoji,created_at)
      SELECT msg.message_id,?,?,? FROM support_team_messages msg
      JOIN support_team_conversations c ON c.conversation_id=msg.conversation_id
      JOIN support_team_members m ON m.conversation_id=c.conversation_id
     WHERE msg.message_id=? AND msg.deleted_at IS NULL
       AND c.status='active' AND m.principal_id=? AND m.left_at IS NULL
     ON CONFLICT(message_id,principal_id,emoji) DO NOTHING`,
  ).bind(input.principalId, emoji, now.toISOString(), input.messageId, input.principalId).run();
  if (!result.success) throw new HttpError(503, "team_reaction_save_failed", "The reaction could not be saved.");
  return { messageId: input.messageId, emoji, added: result.meta.changes === 1 };
}

export async function removeTeamMessageReaction(database: D1Database, input: {
  messageId: string; principalId: string; emoji?: unknown;
}) {
  const emoji = validateTeamReactionEmoji(input.emoji);
  await getActiveTeamMessage(database, input.messageId, input.principalId);
  const result = await database.prepare(
    `DELETE FROM support_team_reactions
      WHERE message_id=? AND principal_id=? AND emoji=?
        AND EXISTS (SELECT 1 FROM support_team_messages msg
          JOIN support_team_conversations c ON c.conversation_id=msg.conversation_id
          JOIN support_team_members m ON m.conversation_id=c.conversation_id
          WHERE msg.message_id=support_team_reactions.message_id AND msg.deleted_at IS NULL
            AND c.status='active' AND m.principal_id=? AND m.left_at IS NULL)`,
  ).bind(input.messageId, input.principalId, emoji, input.principalId).run();
  if (!result.success) throw new HttpError(503, "team_reaction_remove_failed", "The reaction could not be removed.");
  return { messageId: input.messageId, emoji, removed: result.meta.changes === 1 };
}



export async function getTeamMessageThread(database: D1Database, messageId: string, principalId: string, limit = 30, beforeSequence = 0) {
  const root = await getActiveTeamMessage(database,messageId,principalId);
  if (beforeSequence !== 0 && (!Number.isSafeInteger(beforeSequence) || beforeSequence < 1)) {
    throw new HttpError(400,"team_thread_cursor_invalid","The thread continuation position is invalid.");
  }
  const parent = await database.prepare(
    `SELECT msg.message_id AS messageId,msg.sequence,msg.sender_principal_id AS senderPrincipalId,
            sender.display_name AS senderName,msg.body,msg.created_at AS createdAt,msg.edited_at AS editedAt,
            msg.deleted_at AS deletedAt
       FROM support_team_messages msg
       JOIN support_principals sender ON sender.principal_id=msg.sender_principal_id
      WHERE msg.message_id=? AND msg.conversation_id=?
        AND EXISTS (SELECT 1 FROM support_team_members member
          JOIN support_team_conversations c ON c.conversation_id=member.conversation_id
          WHERE member.conversation_id=msg.conversation_id AND member.principal_id=?
            AND member.left_at IS NULL AND c.status='active')
      LIMIT 1`,
  ).bind(messageId,root.conversationId,principalId).first<{
    messageId:string;sequence:number;senderPrincipalId:string;senderName:string|null;
    body:string;createdAt:string;editedAt:string|null;deletedAt:string|null;
  }>();
  if (!parent) throw new HttpError(404,"team_message_not_found","The Team message was not found.");
  const bounded = Math.max(1,Math.min(100,Math.floor(limit)||30));
  const count = await database.prepare(
    `SELECT COUNT(*) AS total FROM support_team_messages reply
      WHERE reply.conversation_id=? AND reply.reply_to_message_id=? AND reply.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM support_team_members member
          JOIN support_team_conversations c ON c.conversation_id=member.conversation_id
          WHERE member.conversation_id=reply.conversation_id AND member.principal_id=?
            AND member.left_at IS NULL AND c.status='active')`,
  ).bind(root.conversationId,messageId,principalId).first<{total:number}>();
  const rows = await database.prepare(
    `SELECT reply.message_id AS messageId,reply.sequence,reply.sender_principal_id AS senderPrincipalId,
            sender.display_name AS senderName,reply.body,reply.created_at AS createdAt,
            reply.edited_at AS editedAt
       FROM support_team_messages reply
       JOIN support_principals sender ON sender.principal_id=reply.sender_principal_id
      WHERE reply.conversation_id=? AND reply.reply_to_message_id=? AND reply.deleted_at IS NULL
        AND (?=0 OR reply.sequence<?)
        AND EXISTS (SELECT 1 FROM support_team_members member
          JOIN support_team_conversations c ON c.conversation_id=member.conversation_id
          WHERE member.conversation_id=reply.conversation_id AND member.principal_id=?
            AND member.left_at IS NULL AND c.status='active')
      ORDER BY reply.sequence DESC LIMIT ?`,
  ).bind(root.conversationId,messageId,beforeSequence,beforeSequence,principalId,bounded+1).all<{
    messageId:string;sequence:number;senderPrincipalId:string;senderName:string|null;
    body:string;createdAt:string;editedAt:string|null;
  }>();
  if (!rows.success || !count) throw new HttpError(503,"team_thread_unavailable","The message thread could not be loaded.");
  const hasMore = rows.results.length > bounded;
  const replies = rows.results.slice(0,bounded).reverse().map(row=>({
    ...row,senderName:row.senderName ?? "HelpCenter staff",
  }));
  const attachmentIds = [parent.messageId,...replies.map(reply=>reply.messageId)];
  const attachments = await listTeamMessageAttachments(database,attachmentIds,principalId);
  const withFiles = (id:string) => (attachments.get(id) ?? []).map(file=>({
    attachmentId:file.attachmentId,fileName:file.fileName,byteSize:file.byteSize,
    scanStatus:file.scanStatus,available:file.status==="attached" && file.scanStatus==="clean",
    downloadUrl:file.status==="attached" && file.scanStatus==="clean"
      ? "/v1/agent/team/attachments/"+file.attachmentId : null,
  }));
  return {
    conversationId:root.conversationId,
    parent:{...parent,senderName:parent.senderName ?? "HelpCenter staff",attachments:withFiles(parent.messageId)},
    replies:replies.map(reply=>({...reply,attachments:withFiles(reply.messageId)})),
    replyCount:count.total,
    hasMore,
    nextBeforeSequence:hasMore ? rows.results[bounded-1]?.sequence ?? null : null,
  };
}

const MAX_PINNED_TEAM_MESSAGES = 10;

export async function pinTeamMessage(database: D1Database, input: {
  messageId: string; principalId: string;
}, now = new Date()) {
  const message = await getActiveTeamMessage(database,input.messageId,input.principalId);
  if (message.deletedAt) throw new HttpError(404,"team_message_not_found","The Team message was not found.");
  const existing = await database.prepare(
    "SELECT 1 AS pinned FROM support_team_message_pins WHERE conversation_id=? AND message_id=? LIMIT 1",
  ).bind(message.conversationId,input.messageId).first<{pinned:number}>();
  if (existing) return {messageId:input.messageId,conversationId:message.conversationId,pinned:true,duplicate:true};
  const result = await database.prepare(
    `INSERT INTO support_team_message_pins (conversation_id,message_id,pinned_by_principal_id,pinned_at)
      SELECT msg.conversation_id,msg.message_id,?,?
        FROM support_team_messages msg
        JOIN support_team_conversations c ON c.conversation_id=msg.conversation_id
        JOIN support_team_members m ON m.conversation_id=c.conversation_id
       WHERE msg.message_id=? AND msg.deleted_at IS NULL AND c.status='active'
         AND m.principal_id=? AND m.left_at IS NULL
         AND (SELECT COUNT(*) FROM support_team_message_pins pin
               WHERE pin.conversation_id=msg.conversation_id) < ?
      ON CONFLICT(conversation_id,message_id) DO NOTHING`,
  ).bind(input.principalId,now.toISOString(),input.messageId,input.principalId,MAX_PINNED_TEAM_MESSAGES).run();
  if (!result.success) throw new HttpError(503,"team_pin_save_failed","The message could not be pinned.");
  if (result.meta.changes !== 1) {
    const count = await database.prepare(
      "SELECT COUNT(*) AS total FROM support_team_message_pins WHERE conversation_id=?",
    ).bind(message.conversationId).first<{total:number}>();
    if ((count?.total ?? 0) >= MAX_PINNED_TEAM_MESSAGES) {
      throw new HttpError(409,"team_pin_limit_reached","A conversation can have up to 10 pinned messages. Unpin one before adding another.");
    }
    const raced = await database.prepare(
      "SELECT 1 AS pinned FROM support_team_message_pins WHERE conversation_id=? AND message_id=? LIMIT 1",
    ).bind(message.conversationId,input.messageId).first<{pinned:number}>();
    if (raced) return {messageId:input.messageId,conversationId:message.conversationId,pinned:true,duplicate:true};
    throw new HttpError(409,"team_pin_conflict","The message could not be pinned. Refresh and try again.");
  }
  return {messageId:input.messageId,conversationId:message.conversationId,pinned:true,duplicate:false};
}

export async function unpinTeamMessage(database: D1Database, input: {
  messageId: string; principalId: string;
}) {
  const message = await getActiveTeamMessage(database,input.messageId,input.principalId);
  if (message.deletedAt) throw new HttpError(404,"team_message_not_found","The Team message was not found.");
  const result = await database.prepare(
    `DELETE FROM support_team_message_pins
      WHERE conversation_id=? AND message_id=? AND EXISTS (
        SELECT 1 FROM support_team_members m
        JOIN support_team_conversations c ON c.conversation_id=m.conversation_id
        WHERE m.conversation_id=? AND m.principal_id=? AND m.left_at IS NULL AND c.status='active'
      )`,
  ).bind(message.conversationId,input.messageId,message.conversationId,input.principalId).run();
  if (!result.success) throw new HttpError(503,"team_pin_remove_failed","The pin could not be removed.");
  return {messageId:input.messageId,conversationId:message.conversationId,pinned:false,removed:result.meta.changes===1};
}

export async function setTeamConversationSaved(database: D1Database, input: {
  conversationId: string; principalId: string; saved: boolean;
}, now = new Date()) {
  await assertTeamMembership(database,input.conversationId,input.principalId);
  if (input.saved) {
    const result = await database.prepare(
      `INSERT INTO support_team_saved_conversations (conversation_id,principal_id,saved_at)
        SELECT c.conversation_id,?,? FROM support_team_conversations c
         JOIN support_team_members m ON m.conversation_id=c.conversation_id
        WHERE c.conversation_id=? AND c.status='active'
          AND m.principal_id=? AND m.left_at IS NULL
        ON CONFLICT(conversation_id,principal_id) DO NOTHING`,
    ).bind(input.principalId,now.toISOString(),input.conversationId,input.principalId).run();
    if (!result.success) throw new HttpError(503,"team_conversation_save_failed","The conversation could not be saved.");
  } else {
    const result = await database.prepare(
      `DELETE FROM support_team_saved_conversations
        WHERE conversation_id=? AND principal_id=? AND EXISTS (
          SELECT 1 FROM support_team_members m
          JOIN support_team_conversations c ON c.conversation_id=m.conversation_id
          WHERE m.conversation_id=? AND m.principal_id=? AND m.left_at IS NULL AND c.status='active'
        )`,
    ).bind(input.conversationId,input.principalId,input.conversationId,input.principalId).run();
    if (!result.success) throw new HttpError(503,"team_conversation_unsave_failed","The saved conversation could not be removed.");
  }
  return {conversationId:input.conversationId,saved:input.saved};
}

export async function setTeamConversationMuted(database: D1Database, input: {
  conversationId: string; principalId: string; muted: boolean; durationMinutes?: unknown;
}, now = new Date()) {
  await assertTeamMembership(database,input.conversationId,input.principalId);
  if (typeof input.muted !== "boolean") {
    throw new HttpError(400,"team_notification_preference_invalid","Choose whether Team notifications should be muted.");
  }
  let mutedUntilAt: string | null = null;
  if (input.muted) {
    const duration = input.durationMinutes === undefined || input.durationMinutes === null
      ? 0 : Number(input.durationMinutes);
    if (!Number.isInteger(duration) || ![0,60,480,1440,10080].includes(duration)) {
      throw new HttpError(400,"team_notification_duration_invalid","Choose 1 hour, 8 hours, 24 hours, 7 days or until manually unmuted.");
    }
    mutedUntilAt = duration === 0 ? null : new Date(now.getTime()+duration*60_000).toISOString();
    const result = await database.prepare(
      `INSERT INTO support_team_notification_preferences
        (conversation_id,principal_id,muted_until_at,updated_at)
       SELECT c.conversation_id,?,?,? FROM support_team_conversations c
        JOIN support_team_members m ON m.conversation_id=c.conversation_id
       WHERE c.conversation_id=? AND c.status='active'
         AND m.principal_id=? AND m.left_at IS NULL
       ON CONFLICT(conversation_id,principal_id) DO UPDATE SET
         muted_until_at=excluded.muted_until_at,updated_at=excluded.updated_at`,
    ).bind(input.principalId,mutedUntilAt,now.toISOString(),input.conversationId,input.principalId).run();
    if (!result.success) throw new HttpError(503,"team_notification_preference_save_failed","The notification preference could not be saved.");
  } else {
    const result = await database.prepare(
      `DELETE FROM support_team_notification_preferences
        WHERE conversation_id=? AND principal_id=?
          AND EXISTS (SELECT 1 FROM support_team_members m
            JOIN support_team_conversations c ON c.conversation_id=m.conversation_id
            WHERE m.conversation_id=? AND m.principal_id=? AND m.left_at IS NULL AND c.status='active')`,
    ).bind(input.conversationId,input.principalId,input.conversationId,input.principalId).run();
    if (!result.success) throw new HttpError(503,"team_notification_preference_remove_failed","The notification preference could not be removed.");
  }
  return {conversationId:input.conversationId,muted:input.muted,mutedUntilAt:input.muted ? mutedUntilAt : null};
}

export type TeamNotificationMode = "all" | "mentions" | "off";

export interface TeamNotificationSettings {
  notifyMode: TeamNotificationMode;
  desktopAlertsEnabled: boolean;
  soundAlertsEnabled: boolean;
}

const DEFAULT_TEAM_NOTIFICATION_SETTINGS: TeamNotificationSettings = {
  notifyMode: "all", desktopAlertsEnabled: true, soundAlertsEnabled: true,
};

export async function getTeamNotificationSettings(database: D1Database, principalId: string): Promise<TeamNotificationSettings> {
  const row = await database.prepare(
    `SELECT notify_mode AS notifyMode,desktop_alerts_enabled AS desktopAlertsEnabled,
            sound_alerts_enabled AS soundAlertsEnabled
       FROM support_team_notification_settings WHERE principal_id=? LIMIT 1`,
  ).bind(principalId).first<{
    notifyMode: TeamNotificationMode; desktopAlertsEnabled: number; soundAlertsEnabled: number;
  }>();
  if (!row) return {...DEFAULT_TEAM_NOTIFICATION_SETTINGS};
  return {
    notifyMode: row.notifyMode,
    desktopAlertsEnabled: row.desktopAlertsEnabled === 1,
    soundAlertsEnabled: row.soundAlertsEnabled === 1,
  };
}

export async function updateTeamNotificationSettings(database: D1Database, input: {
  principalId: string; notifyMode?: unknown; desktopAlertsEnabled?: unknown; soundAlertsEnabled?: unknown;
}, now = new Date()): Promise<TeamNotificationSettings> {
  const current = await getTeamNotificationSettings(database,input.principalId);
  const notifyMode = input.notifyMode === undefined ? current.notifyMode : input.notifyMode;
  const desktopAlertsEnabled = input.desktopAlertsEnabled === undefined ? current.desktopAlertsEnabled : input.desktopAlertsEnabled;
  const soundAlertsEnabled = input.soundAlertsEnabled === undefined ? current.soundAlertsEnabled : input.soundAlertsEnabled;
  if (notifyMode !== "all" && notifyMode !== "mentions" && notifyMode !== "off") {
    throw new HttpError(400,"team_notification_mode_invalid","Choose all messages, @mentions only or notifications off.");
  }
  if (typeof desktopAlertsEnabled !== "boolean" || typeof soundAlertsEnabled !== "boolean") {
    throw new HttpError(400,"team_notification_channel_invalid","Desktop and sound notification settings must be enabled or disabled.");
  }
  const result = await database.prepare(
    `INSERT INTO support_team_notification_settings
      (principal_id,notify_mode,desktop_alerts_enabled,sound_alerts_enabled,updated_at)
     VALUES (?,?,?,?,?)
     ON CONFLICT(principal_id) DO UPDATE SET
       notify_mode=excluded.notify_mode,
       desktop_alerts_enabled=excluded.desktop_alerts_enabled,
       sound_alerts_enabled=excluded.sound_alerts_enabled,
       updated_at=excluded.updated_at`,
  ).bind(input.principalId,notifyMode,desktopAlertsEnabled?1:0,soundAlertsEnabled?1:0,now.toISOString()).run();
  if (!result.success) throw new HttpError(503,"team_notification_settings_save_failed","Your Team notification settings could not be saved.");
  return {notifyMode,desktopAlertsEnabled,soundAlertsEnabled};
}

export async function markTeamConversationRead(database: D1Database, conversationId: string, principalId: string, now = new Date()) {
  const result = await database.prepare(
    `UPDATE support_team_members
        SET last_read_sequence=(SELECT last_message_sequence FROM support_team_conversations WHERE conversation_id=?)
      WHERE conversation_id=? AND principal_id=? AND left_at IS NULL
        AND EXISTS (SELECT 1 FROM support_team_conversations c WHERE c.conversation_id=? AND c.status='active')`,
  ).bind(conversationId, conversationId, principalId, conversationId).run();
  if (!result.success || result.meta.changes !== 1) throw new HttpError(404, "team_conversation_not_found", "The Team conversation was not found.");
  return { conversationId, read: true, readAt: now.toISOString() };
}

export async function addTeamMember(database: D1Database, input: {
  conversationId: string; actorPrincipalId: string; targetPrincipalId?: unknown; elevated: boolean;
}, now = new Date()) {
  const actor = await assertTeamMembership(database, input.conversationId, input.actorPrincipalId);
  if (actor.conversationType !== "group") throw new HttpError(409, "team_direct_membership_locked", "Direct message membership cannot be changed.");
  if (!canManageMembership(actor.memberRole, input.elevated)) throw new HttpError(403, "team_group_manage_forbidden", "Only group owners, moderators or administrators can add members.");
  const target = typeof input.targetPrincipalId === "string" ? input.targetPrincipalId.trim() : "";
  if (!ID_RE.test(target)) throw new HttpError(400, "team_group_member_invalid", "Choose an active HelpCenter staff member.");
  await requireActiveStaff(database, target);
  if (target === input.actorPrincipalId) throw new HttpError(409, "team_group_member_exists", "You are already a member of this group space.");
  const existingMember = await database.prepare(
    "SELECT left_at AS leftAt FROM support_team_members WHERE conversation_id=? AND principal_id=? LIMIT 1",
  ).bind(input.conversationId, target).first<{ leftAt: string | null }>();
  if (existingMember?.leftAt === null) throw new HttpError(409, "team_group_member_exists", "That colleague is already a member of this group space.");
  const at = now.toISOString();
  const result = await database.batch([
    database.prepare(
      `INSERT INTO support_team_members
        (conversation_id,principal_id,member_role,added_by_principal_id,joined_at,left_at,last_read_sequence)
       VALUES (?,?,'member',?,?,NULL,0)
       ON CONFLICT(conversation_id,principal_id) DO UPDATE SET
         member_role='member',added_by_principal_id=excluded.added_by_principal_id,
         joined_at=excluded.joined_at,left_at=NULL,last_read_sequence=0`,
    ).bind(input.conversationId, target, input.actorPrincipalId, at),
    database.prepare(
      `INSERT INTO support_team_member_events
        (event_id,conversation_id,actor_principal_id,target_principal_id,event_type,created_at)
       VALUES (?,?,?,?,'added',?)`,
    ).bind(crypto.randomUUID(), input.conversationId, input.actorPrincipalId, target, at),
  ]);
  if (result.some(item => !item.success)) throw new HttpError(503, "team_group_member_add_failed", "The colleague could not be added.");
  return { conversationId: input.conversationId, principalId: target, added: true };
}

export async function transferTeamOwnership(database: D1Database, input: {
  conversationId: string; actorPrincipalId: string; targetPrincipalId?: unknown; elevated: boolean;
}, now = new Date()) {
  const actor = await assertTeamMembership(database, input.conversationId, input.actorPrincipalId);
  if (actor.conversationType !== "group") throw new HttpError(409, "team_direct_membership_locked", "Direct message ownership cannot be changed.");
  const owner = await database.prepare(
    "SELECT principal_id AS principalId FROM support_team_members WHERE conversation_id=? AND member_role='owner' AND left_at IS NULL LIMIT 1",
  ).bind(input.conversationId).first<{ principalId: string }>();
  if (!owner) throw new HttpError(409, "team_group_owner_missing", "This group has no active owner. Ask an administrator to resolve the membership.");
  if (owner.principalId !== input.actorPrincipalId && !input.elevated) {
    throw new HttpError(403, "team_group_manage_forbidden", "Only the current group owner or an administrator can transfer ownership.");
  }
  const targetPrincipalId = typeof input.targetPrincipalId === "string" ? input.targetPrincipalId.trim() : "";
  if (!ID_RE.test(targetPrincipalId) || targetPrincipalId === owner.principalId) {
    throw new HttpError(400, "team_group_owner_target_invalid", "Choose another active member of this group.");
  }
  const target = await database.prepare(
    "SELECT member_role AS memberRole FROM support_team_members WHERE conversation_id=? AND principal_id=? AND left_at IS NULL LIMIT 1",
  ).bind(input.conversationId, targetPrincipalId).first<{ memberRole: TeamMemberRole }>();
  if (!target) throw new HttpError(404, "team_group_member_not_found", "The new owner must already be a member of this group.");
  if (target.memberRole === "owner") throw new HttpError(409, "team_group_owner_target_invalid", "That colleague already owns this group.");
  const at = now.toISOString();
  const result = await database.batch([
    database.prepare(
      `UPDATE support_team_members SET member_role='moderator'
        WHERE conversation_id=? AND principal_id=? AND member_role='owner' AND left_at IS NULL
          AND EXISTS (SELECT 1 FROM support_team_members
            WHERE conversation_id=? AND principal_id=? AND left_at IS NULL)`,
    ).bind(input.conversationId, owner.principalId, input.conversationId, targetPrincipalId),
    database.prepare(
      `UPDATE support_team_members SET member_role='owner'
        WHERE conversation_id=? AND principal_id=? AND left_at IS NULL
          AND EXISTS (SELECT 1 FROM support_team_members
            WHERE conversation_id=? AND principal_id=? AND member_role='moderator' AND left_at IS NULL)`,
    ).bind(input.conversationId, targetPrincipalId, input.conversationId, owner.principalId),
    database.prepare(
      `INSERT INTO support_team_member_events
        (event_id,conversation_id,actor_principal_id,target_principal_id,event_type,created_at)
       VALUES (?,?,?,?,'role_changed',?),(?,?,?,?,'role_changed',?)`,
    ).bind(
      crypto.randomUUID(), input.conversationId, input.actorPrincipalId, owner.principalId, at,
      crypto.randomUUID(), input.conversationId, input.actorPrincipalId, targetPrincipalId, at,
    ),
  ]);
  if (result.some(item => !item.success) || result[0]?.meta?.changes !== 1 || result[1]?.meta?.changes !== 1) {
    throw new HttpError(409, "team_group_owner_transfer_conflict", "Group ownership changed before this transfer could be completed.");
  }
  return { conversationId: input.conversationId, previousOwnerPrincipalId: owner.principalId, ownerPrincipalId: targetPrincipalId };
}

export async function removeTeamMember(database: D1Database, input: {
  conversationId: string; actorPrincipalId: string; targetPrincipalId: string; elevated: boolean;
}, now = new Date()) {
  const actor = await assertTeamMembership(database, input.conversationId, input.actorPrincipalId);
  if (actor.conversationType !== "group") throw new HttpError(409, "team_direct_membership_locked", "Direct message membership cannot be changed.");
  const selfLeave = input.actorPrincipalId === input.targetPrincipalId;
  if (!selfLeave && !canManageMembership(actor.memberRole, input.elevated)) {
    throw new HttpError(403, "team_group_manage_forbidden", "Only group owners, moderators or administrators can remove members.");
  }
  const target = await database.prepare(
    "SELECT member_role AS memberRole FROM support_team_members WHERE conversation_id=? AND principal_id=? AND left_at IS NULL LIMIT 1",
  ).bind(input.conversationId, input.targetPrincipalId).first<{ memberRole: TeamMemberRole }>();
  if (!target) throw new HttpError(404, "team_group_member_not_found", "The group member was not found.");
  if (target.memberRole === "owner") {
    throw new HttpError(409, "team_group_owner_leave_forbidden", "Transfer group ownership before removing the owner.");
  }
  const at = now.toISOString();
  const eventType = selfLeave ? "left" : "removed";
  const result = await database.batch([
    database.prepare(
      "UPDATE support_team_members SET left_at=? WHERE conversation_id=? AND principal_id=? AND left_at IS NULL",
    ).bind(at, input.conversationId, input.targetPrincipalId),
    database.prepare(
      `INSERT INTO support_team_member_events
        (event_id,conversation_id,actor_principal_id,target_principal_id,event_type,created_at)
       VALUES (?,?,?,?,?,?)`,
    ).bind(crypto.randomUUID(), input.conversationId, input.actorPrincipalId, input.targetPrincipalId, eventType, at),
  ]);
  if (result.some(item => !item.success)) throw new HttpError(503, "team_group_member_remove_failed", "The colleague could not be removed.");
  return { conversationId: input.conversationId, principalId: input.targetPrincipalId, removed: true };
}
