import { describe, expect, it } from "vitest";
import { isAgentPresenceLeaseFresh, isWithinAgentSchedule, touchAgentPresence, updateAgentPresence } from "../src/support/agent-presence";

function fakeDb(agentExists = true, saveSuccess = true): D1Database {
  const statement = {
    bind: (..._values: unknown[]) => statement,
    first: async () => agentExists ? { principal_id: "agent_1" } : null,
    run: async () => ({ success: saveSuccess, meta: {} }),
  };
  return { prepare: (_query: string) => statement } as unknown as D1Database;
}

describe("agent presence", () => {
  it("treats a recent authenticated heartbeat as an active presence lease", () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    expect(isAgentPresenceLeaseFresh("2026-12-07T11:59:00.000Z", now)).toBe(true);
  });
  it("expires an agent presence lease after two minutes", () => {
    const now = new Date("2026-12-07T12:02:01.000Z");
    expect(isAgentPresenceLeaseFresh("2026-12-07T12:00:00.000Z", now)).toBe(false);
  });
  it("does not treat missing, invalid, or materially future heartbeat timestamps as fresh", () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    expect(isAgentPresenceLeaseFresh(null, now)).toBe(false);
    expect(isAgentPresenceLeaseFresh("not-a-date", now)).toBe(false);
    expect(isAgentPresenceLeaseFresh("2026-12-07T12:01:00.000Z", now)).toBe(false);
  });
  it("renews the heartbeat without changing manual availability or admin restrictions", async () => {
    const statements: string[] = [];
    const now = new Date("2026-12-07T12:00:00.000Z");
    const row = {
      principalId: "agent_1", isAvailable: 1, lastSeenAt: now.toISOString(),
      cooldownUntil: null, forceLoggedOut: 0, dailyAvailableFrom: null,
      dailyAvailableUntil: null, timezone: "UTC", updatedAt: now.toISOString(),
    };
    const database = {
      prepare: (query: string) => {
        statements.push(query);
        const statement = {
          bind: (..._values: unknown[]) => statement,
          run: async () => ({ success: true, meta: {} }),
          first: async () => row,
        };
        return statement;
      },
    } as unknown as D1Database;
    const presence = await touchAgentPresence(database, "agent_1", now);
    expect(presence.isAvailable).toBe(true);
    expect(presence.effectiveAvailable).toBe(true);
    expect(statements[0]).toContain("DO UPDATE SET last_seen_at = excluded.last_seen_at");
    expect(statements[0]).not.toMatch(/DO UPDATE SET[^;]*(is_available|force_logged_out|cooldown_until|daily_available_from)/i);
  });
  it("does not let a manual availability update clear administrator forced logout", async () => {
    let savedSql = "";
    const database = {
      prepare: (query: string) => {
        savedSql = query;
        const statement = {
          bind: (..._values: unknown[]) => statement,
          first: async () => ({ principal_id: "agent_1" }),
          run: async () => ({ success: true, meta: {} }),
        };
        return statement;
      },
    } as unknown as D1Database;
    await updateAgentPresence(database, "agent_1", { isAvailable: true }, new Date("2026-12-07T12:00:00.000Z"));
    expect(savedSql).not.toContain("force_logged_out = 0");
  });
  it("rejects an incomplete daily schedule", async () => {
    await expect(updateAgentPresence({} as D1Database, "agent_1", { isAvailable: true, dailyAvailableFrom: "09:00" })).rejects.toMatchObject({ status: 400, code: "invalid_agent_presence" });
  });
  it("rejects an invalid timezone", async () => {
    await expect(updateAgentPresence({} as D1Database, "agent_1", { isAvailable: true, timezone: "Not/A_Timezone" })).rejects.toMatchObject({ status: 400, code: "invalid_agent_presence" });
  });
  it("rejects accounts without an active staff role", async () => {
    await expect(updateAgentPresence(fakeDb(false), "customer_1", { isAvailable: true })).rejects.toMatchObject({ status: 403, code: "agent_presence_forbidden" });
  });
  it("rejects failed writes", async () => {
    await expect(updateAgentPresence(fakeDb(true, false), "agent_1", { isAvailable: true })).rejects.toMatchObject({ status: 503, code: "agent_presence_save_failed" });
  });
  it("treats a missing daily schedule as unrestricted", () => {
    expect(isWithinAgentSchedule(new Date("2026-12-05T12:00:00Z"), null, null, "UTC")).toBe(true);
  });
  it("supports daily schedules that cross midnight", () => {
    expect(isWithinAgentSchedule(new Date("2026-12-05T23:30:00Z"), "22:00", "06:00", "UTC")).toBe(true);
    expect(isWithinAgentSchedule(new Date("2026-12-05T12:00:00Z"), "22:00", "06:00", "UTC")).toBe(false);
  });
  it("uses the configured timezone when evaluating schedules", () => {
    expect(isWithinAgentSchedule(new Date("2026-12-05T04:00:00Z"), "09:00", "18:00", "Asia/Kolkata")).toBe(true);
  });

});
