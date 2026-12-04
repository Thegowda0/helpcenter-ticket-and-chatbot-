import { describe, expect, it } from "vitest";
import { updateAgentPresence } from "../src/support/agent-presence";

function fakeDb(agentExists = true, saveSuccess = true): D1Database {
  const statement = {
    bind: (..._values: unknown[]) => statement,
    first: async () => agentExists ? { principal_id: "agent_1" } : null,
    run: async () => ({ success: saveSuccess, meta: {} }),
  };
  return { prepare: (_query: string) => statement } as unknown as D1Database;
}

describe("agent presence", () => {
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
});
