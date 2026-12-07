import { describe, expect, it } from "vitest";
import { isAgentPresenceLeaseFresh, isWithinAgentSchedule, updateAgentPresence } from "../src/support/agent-presence";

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
