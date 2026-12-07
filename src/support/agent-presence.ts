import { HttpError } from "../http/errors";

export interface AgentPresence {
  principalId: string;
  isAvailable: boolean;
  effectiveAvailable: boolean;
  lastSeenAt: string;
  dailyAvailableFrom: string | null;
  dailyAvailableUntil: string | null;
  timezone: string;
  updatedAt: string;
}

/** Agents must renew their presence lease at least once every two minutes. */
export const AGENT_PRESENCE_LEASE_SECONDS = 120;

export function isAgentPresenceLeaseFresh(lastSeenAt: string | null, now = new Date()): boolean {
  if (!lastSeenAt) return false;
  const seenAt = Date.parse(lastSeenAt);
  return Number.isFinite(seenAt) && seenAt <= now.getTime() + 30_000 &&
    now.getTime() - seenAt <= AGENT_PRESENCE_LEASE_SECONDS * 1000;
}

function validClock(value: unknown): value is string {
  return typeof value === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function validTimezone(value: unknown): boolean {
  if (typeof value !== "string" || value.length > 80) return false;
  try { new Intl.DateTimeFormat("en-US", { timeZone: value }).format(new Date()); return true; }
  catch { return false; }
}

function localClock(now: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: timezone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(now);
  return (parts.find(p => p.type === "hour")?.value ?? "00") + ":" + (parts.find(p => p.type === "minute")?.value ?? "00");
}

export function isWithinAgentSchedule(now: Date, from: string | null, until: string | null, timezone: string): boolean {
  if (!from || !until || from === until) return true;
  const clock = localClock(now, timezone);
  return from < until ? clock >= from && clock < until : clock >= from || clock < until;
}

export async function readAgentPresence(database: D1Database, principalId: string, now = new Date()): Promise<AgentPresence> {
  const row = await database.prepare("SELECT principal_id AS principalId, is_available AS isAvailable, last_seen_at AS lastSeenAt, cooldown_until AS cooldownUntil, force_logged_out AS forceLoggedOut, daily_available_from AS dailyAvailableFrom, daily_available_until AS dailyAvailableUntil, timezone, updated_at AS updatedAt FROM support_agent_presence WHERE principal_id = ? LIMIT 1").bind(principalId).first<{ principalId: string; isAvailable: number; lastSeenAt: string; cooldownUntil: string | null; forceLoggedOut: number; dailyAvailableFrom: string | null; dailyAvailableUntil: string | null; timezone: string; updatedAt: string }>();
  if (!row) return { principalId, isAvailable: false, effectiveAvailable: false, lastSeenAt: now.toISOString(), dailyAvailableFrom: null, dailyAvailableUntil: null, timezone: "UTC", updatedAt: now.toISOString() };
  const cooling = Boolean(row.cooldownUntil && Date.parse(row.cooldownUntil) > now.getTime());
  return { principalId: row.principalId, isAvailable: row.isAvailable === 1, effectiveAvailable: row.isAvailable === 1 && row.forceLoggedOut === 0 && !cooling && isAgentPresenceLeaseFresh(row.lastSeenAt, now) && isWithinAgentSchedule(now, row.dailyAvailableFrom, row.dailyAvailableUntil, row.timezone), lastSeenAt: row.lastSeenAt, dailyAvailableFrom: row.dailyAvailableFrom, dailyAvailableUntil: row.dailyAvailableUntil, timezone: row.timezone, updatedAt: row.updatedAt };
}

/**
 * Renews the authenticated staff member's online lease without changing their
 * manual availability, schedule, cooldown, or forced-logout settings.
 */
export async function touchAgentPresence(database: D1Database, principalId: string, now = new Date()): Promise<AgentPresence> {
  const timestamp = now.toISOString();
  const saved = await database.prepare(`
    INSERT INTO support_agent_presence
      (principal_id, is_available, last_seen_at, cooldown_until, force_logged_out,
       daily_available_from, daily_available_until, updated_at, timezone)
    VALUES (?, 0, ?, NULL, 0, NULL, NULL, ?, 'UTC')
    ON CONFLICT(principal_id) DO UPDATE SET last_seen_at = excluded.last_seen_at
  `).bind(principalId, timestamp, timestamp).run();
  if (!saved.success) throw new HttpError(503, "agent_presence_heartbeat_failed", "Agent presence could not be renewed.");
  return readAgentPresence(database, principalId, now);
}

export async function updateAgentPresence(database: D1Database, principalId: string, input: { isAvailable: boolean; dailyAvailableFrom?: string | null; dailyAvailableUntil?: string | null; timezone?: string }, now = new Date()): Promise<AgentPresence> {
  const from = input.dailyAvailableFrom ?? null;
  const until = input.dailyAvailableUntil ?? null;
  const timezone = input.timezone ?? "UTC";
  if (typeof input.isAvailable !== "boolean" || (from !== null && !validClock(from)) || (until !== null && !validClock(until)) || ((from === null) !== (until === null)) || !validTimezone(timezone)) throw new HttpError(400, "invalid_agent_presence", "Availability, paired daily schedule times, or timezone are invalid.");
  const agent = await database.prepare("SELECT p.principal_id FROM support_principals p JOIN principal_roles r ON r.principal_id = p.principal_id WHERE p.principal_id = ? AND p.status = 'active' AND p.principal_type IN ('agent', 'admin') AND r.role IN ('agent', 'supervisor', 'admin') AND r.revoked_at IS NULL LIMIT 1").bind(principalId).first<{ principal_id: string }>();
  if (!agent) throw new HttpError(403, "agent_presence_forbidden", "Only active support staff can update agent availability.");
  const timestamp = now.toISOString();
  const saved = await database.prepare("INSERT INTO support_agent_presence (principal_id, is_available, last_seen_at, cooldown_until, force_logged_out, daily_available_from, daily_available_until, updated_at, timezone) VALUES (?, ?, ?, NULL, 0, ?, ?, ?, ?) ON CONFLICT(principal_id) DO UPDATE SET is_available = excluded.is_available, last_seen_at = excluded.last_seen_at, force_logged_out = 0, daily_available_from = excluded.daily_available_from, daily_available_until = excluded.daily_available_until, timezone = excluded.timezone, updated_at = excluded.updated_at").bind(principalId, input.isAvailable ? 1 : 0, timestamp, from, until, timestamp, timezone).run();
  if (!saved.success) throw new HttpError(503, "agent_presence_save_failed", "Agent availability could not be saved.");
  return readAgentPresence(database, principalId, now);
}

export interface SupervisorAgentPresence {
  principalId: string; displayName: string; roles: string[];
  isAvailable: boolean; effectiveAvailable: boolean; lastSeenAt: string | null;
  dailyAvailableFrom: string | null; dailyAvailableUntil: string | null;
  timezone: string; activeLiveChats: number; openTickets: number; maxActiveTickets: number; updatedAt: string | null;
}

export async function listSupervisorAgentPresence(database: D1Database, now = new Date()): Promise<SupervisorAgentPresence[]> {
  const result = await database.prepare(`
    SELECT p.principal_id AS principalId,
      COALESCE(NULLIF(p.display_name, ''), 'Unnamed agent') AS displayName,
      (SELECT group_concat(pr.role, ',') FROM principal_roles pr
        WHERE pr.principal_id = p.principal_id AND pr.revoked_at IS NULL
          AND pr.role IN ('agent','supervisor','admin')) AS roles,
      ap.is_available AS isAvailable, ap.last_seen_at AS lastSeenAt,
      ap.cooldown_until AS cooldownUntil, ap.force_logged_out AS forceLoggedOut,
      ap.daily_available_from AS dailyAvailableFrom,
      ap.daily_available_until AS dailyAvailableUntil,
      COALESCE(ap.timezone, 'UTC') AS timezone, ap.updated_at AS updatedAt,
      (SELECT COUNT(*) FROM support_live_chat_requests lc
        WHERE lc.assigned_agent_principal_id = p.principal_id AND lc.status = 'accepted') AS activeLiveChats,
      (SELECT COUNT(*) FROM support_tickets t
        WHERE t.assigned_agent_principal_id = p.principal_id
          AND t.status NOT IN ('closed','archived','converted')) AS openTickets,
      COALESCE((SELECT s.max_active_tickets FROM support_agent_ticket_settings s
        WHERE s.principal_id = p.principal_id), 1) AS maxActiveTickets
    FROM support_principals p LEFT JOIN support_agent_presence ap ON ap.principal_id = p.principal_id
    WHERE p.status = 'active' AND p.principal_type IN ('agent','admin')
      AND EXISTS (SELECT 1 FROM principal_roles pr
        WHERE pr.principal_id = p.principal_id AND pr.revoked_at IS NULL
          AND pr.role IN ('agent','supervisor','admin'))
    ORDER BY displayName COLLATE NOCASE ASC, p.principal_id ASC LIMIT 200
  `).all<{
    principalId:string; displayName:string; roles:string|null; isAvailable:number|null;
    lastSeenAt:string|null; cooldownUntil:string|null; forceLoggedOut:number|null;
    dailyAvailableFrom:string|null; dailyAvailableUntil:string|null; timezone:string;
    updatedAt:string|null; activeLiveChats:number; openTickets:number; maxActiveTickets:number;
  }>();
  if (!result.success) throw new HttpError(503, "agent_presence_list_unavailable", "Agent presence could not be loaded.");
  return result.results.map(row => {
    const manual = row.isAvailable === 1;
    const cooling = Boolean(row.cooldownUntil && Date.parse(row.cooldownUntil) > now.getTime());
    return {
      principalId: row.principalId, displayName: row.displayName,
      roles: row.roles ? row.roles.split(",").sort() : [],
      isAvailable: manual,
      effectiveAvailable: manual && row.forceLoggedOut !== 1 && !cooling && isAgentPresenceLeaseFresh(row.lastSeenAt, now) && isWithinAgentSchedule(now, row.dailyAvailableFrom, row.dailyAvailableUntil, row.timezone),
      lastSeenAt: row.lastSeenAt, dailyAvailableFrom: row.dailyAvailableFrom,
      dailyAvailableUntil: row.dailyAvailableUntil, timezone: row.timezone,
      activeLiveChats: Number(row.activeLiveChats || 0), openTickets: Number(row.openTickets || 0),
      maxActiveTickets: Number(row.maxActiveTickets || 1),
      updatedAt: row.updatedAt,
    };
  });
}
