import { describe, expect, it, vi } from "vitest";
import { flushSupportOutbox } from "../src/support/outbox-publisher";

interface Delivery {
  principal_id: string;
  status: "pending" | "delivered" | "dead";
  attempts: number;
  available_at: string;
}

function makeDatabase(now: Date, transfer = false, ticketCreated = false, ticketAssigned = false, declined = false, expired = false, lifecycle?: { type: string; payload: Record<string, unknown>; aggregateType?: "ticket" | "conversation" }) {
  const outbox = {
    event_id: "event-1",
    aggregate_type: lifecycle?.aggregateType ?? (ticketCreated || ticketAssigned ? "ticket" as const : "conversation" as const),
    aggregate_id: lifecycle?.aggregateType === "ticket" || ticketCreated || ticketAssigned ? "ticket-1" : "conversation-1",
    event_type: lifecycle?.type ?? (ticketCreated ? "ticket.created" : ticketAssigned ? "ticket.assigned" : transfer ? "live_chat.transferred" : declined ? "live_chat.declined" : expired ? "live_chat.expired" : "message.created"),
    payload_json: JSON.stringify(lifecycle?.payload ?? (ticketCreated
      ? { ticket_id: "ticket-1", human_conversation_id: "conversation-1" }
      : ticketAssigned
        ? { ticket_id: "ticket-1", previous_agent_principal_id: "agent-a", agent_principal_id: "agent-b" }
        : transfer
          ? { conversation_id: "conversation-1", live_chat_id: "chat-1", previous_agent_principal_id: "agent-a", agent_principal_id: "agent-b", transferred_by_principal_id: "supervisor-1" }
          : declined
            ? { conversation_id: "conversation-1", live_chat_id: "chat-1", declined_by_principal_id: "agent-a" }
            : expired
              ? { conversation_id: "conversation-1", live_chat_id: "chat-1", reason: "queue_timeout" }
              : { message_id: "message-1", conversation_id: "conversation-1" })),
    created_at: now.toISOString(),
    attempts: 0,
    status: "pending" as "pending" | "processing" | "delivered" | "dead",
    available_at: now.toISOString(),
    lease_owner: null as string | null,
  };
  const deliveries: Delivery[] = [];

  function statement(sql: string, values: unknown[] = []) {
    const item = {
      bind(...args: unknown[]) {
        return statement(sql, args);
      },
      async first<T>() {
        if (sql.includes("SELECT COALESCE(")) {
          return (outbox.event_type === "team.message.created" ? null : { conversationId: "conversation-1" }) as T;
        }
        if (sql.includes("SELECT visibility FROM support_messages")) return { visibility: "public" } as T;
        return null;
      },
      async all<T>() {
        if (sql.includes("UPDATE support_outbox") && sql.includes("RETURNING event_id")) {
          const [owner, _lease, dueAt] = values as [string, string, string, string, number];
          if (outbox.status === "pending" && outbox.available_at <= dueAt) {
            outbox.status = "processing";
            outbox.lease_owner = owner;
            outbox.attempts++;
            return { success: true, results: [{ ...outbox }] as T[] };
          }
          return { success: true, results: [] as T[] };
        }
        if (sql.includes("FROM support_team_members") && sql.includes("support_principals")) {
          return { success: true, results: [
            { principal_id: "agent-b", principal_type: "agent" },
            { principal_id: "agent-c", principal_type: "agent" },
          ] as T[] };
        }
        if (sql.includes("FROM support_conversation_participants")) {
          return { success: true, results: [
            { principal_id: "principal-a", principal_type: "customer" },
            { principal_id: "principal-b", principal_type: "agent" },
          ] as T[] };
        }
        if (sql.includes("FROM support_principals p") && sql.includes("principal_roles pr")) {
          if (outbox.event_type === "live_chat.ended" && JSON.parse(outbox.payload_json).assigned_agent_principal_id !== null) {
            return { success: true, results: [
              { principal_id: "unrelated-staff", principal_type: "agent" },
            ] as T[] };
          }
          return { success: true, results: [
            { principal_id: "agent-a", principal_type: "agent" },
            { principal_id: "agent-b", principal_type: "agent" },
            { principal_id: "supervisor-1", principal_type: "agent" },
          ] as T[] };
        }
        if (sql.includes("FROM support_principals") && sql.includes("principal_id IN")) {
          return { success: true, results: [
            { principal_id: "agent-a", principal_type: "agent" },
            { principal_id: "agent-b", principal_type: "agent" },
            { principal_id: "supervisor-1", principal_type: "agent" },
          ] as T[] };
        }
        if (sql.includes("FROM support_outbox_deliveries") && sql.includes("GROUP BY status")) {
          const grouped = new Map<string, Delivery[]>();
          for (const delivery of deliveries) grouped.set(delivery.status, [...(grouped.get(delivery.status) ?? []), delivery]);
          return { success: true, results: [...grouped.entries()].map(([status, rows]) => ({
            status, count: rows.length,
            next_at: status === "pending" ? rows.map((row) => row.available_at).sort()[0] : null,
          })) as T[] };
        }
        if (sql.includes("FROM support_outbox_deliveries") && sql.includes("ORDER BY principal_id")) {
          const [eventId, dueAt] = values as [string, string];
          return { success: true, results: deliveries
            .filter((delivery) => eventId === outbox.event_id && delivery.status === "pending" && delivery.available_at <= dueAt)
            .map(({ principal_id, attempts }) => ({ principal_id, attempts })) as T[] };
        }
        return { success: true, results: [] as T[] };
      },
      async run() {
        if (sql.includes("INSERT OR IGNORE INTO support_outbox_deliveries")) {
          const [eventId, principalId, availableAt] = values as [string, string, string];
          if (!deliveries.some((row) => row.principal_id === principalId)) {
            deliveries.push({ principal_id: principalId, status: "pending", attempts: 0, available_at: availableAt });
          }
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE support_outbox_deliveries") && sql.includes("SET status = 'delivered'")) {
          const [deliveredAt, _eventId, principalId] = values as [string, string, string];
          const row = deliveries.find((item) => item.principal_id === principalId);
          if (row) row.status = "delivered";
          return { success: true, meta: { changes: 1, deliveredAt } };
        }
        if (sql.includes("UPDATE support_outbox_deliveries") && sql.includes("SET attempts = ?")) {
          const [attempts, status, availableAt, _error, _eventId, principalId] = values as [number, Delivery["status"], string, string, string, string];
          const row = deliveries.find((item) => item.principal_id === principalId);
          if (row) Object.assign(row, { attempts, status, available_at: availableAt });
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE support_outbox") && sql.includes("SET lease_expires_at")) {
          return { success: true, meta: { changes: outbox.lease_owner ? 1 : 0 } };
        }
        if (sql.includes("UPDATE support_outbox") && sql.includes("SET status = 'pending'")) {
          const [availableAt, _eventId, owner] = values as [string, string, string];
          if (outbox.lease_owner === owner) {
            outbox.status = "pending";
            outbox.available_at = availableAt;
            outbox.lease_owner = null;
          }
          return { success: true, meta: { changes: 1 } };
        }
        if (sql.includes("UPDATE support_outbox") && sql.includes("SET status = ?")) {
          const [status, _status2, _deliveredAt, _status3, _eventId, owner] = values as [typeof outbox.status, string, string, string, string, string];
          if (outbox.lease_owner === owner) {
            outbox.status = status;
            outbox.lease_owner = null;
          }
          return { success: true, meta: { changes: 1 } };
        }
        return { success: true, meta: { changes: 1 } };
      },
    };
    return item;
  }

  const database = {
    prepare(sql: string) { return statement(sql); },
    async batch(statements: Array<{ run(): Promise<unknown> }>) {
      const results = [];
      for (const item of statements) results.push(await item.run());
      return results;
    },
  };
  return { database: database as unknown as D1Database, deliveries, outbox };
}

describe("recipient-scoped realtime outbox delivery", () => {
  it("fans out metadata-only Team notifications to active members, excluding the sender", async () => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { database, deliveries, outbox } = makeDatabase(now, false, false, false, false, false, {
      type: "team.message.created",
      aggregateType: "conversation",
      payload: {
        team_conversation_id: "team-conversation-1",
        message_id: "team-message-1",
        sender_principal_id: "agent-a",
        body: "This private message must never enter the outbox payload.",
      },
    });
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    const result = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now, fetcher },
    );
    expect(result).toMatchObject({ claimed:1, delivered:1, retried:0, dead:0 });
    expect(deliveries.map(row => row.principal_id).sort()).toEqual(["agent-b","agent-c"]);
    expect(deliveries.every(row => row.status==="delivered")).toBe(true);
    expect(outbox.status).toBe("delivered");
    const payloads = (fetcher.mock.calls as unknown as Array<[RequestInfo | URL,RequestInit]>)
      .map(call => JSON.parse(String(call[1]?.body)) as Array<{data:{data:Record<string,unknown>}}>)
      .flat().map(item => item.data.data);
    expect(payloads.every(payload => payload.eventType==="team.message.created" &&
      payload.teamConversationId==="team-conversation-1" &&
      payload.messageId==="team-message-1" &&
      payload.actorPrincipalId==="agent-a")).toBe(true);
    expect(JSON.stringify(payloads)).not.toContain("This private message must never enter");
    expect(JSON.stringify(outbox.payload_json)).not.toContain("This private message must never enter");
  });

  it("does not republish to successful recipients when another recipient fails", async () => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { database, deliveries, outbox } = makeDatabase(now);
    let publishCount = 0;
    const fetcher = vi.fn(async () => {
      publishCount++;
      return publishCount === 2
        ? new Response("temporary failure", { status: 503 })
        : new Response(null, { status: 201 });
    });

    const first = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now, fetcher },
    );
    expect(first).toMatchObject({ claimed: 1, delivered: 0, retried: 1, dead: 0 });
    expect(deliveries.find((row) => row.principal_id === "principal-a")?.status).toBe("delivered");
    expect(deliveries.find((row) => row.principal_id === "principal-b")?.status).toBe("pending");
    expect(outbox.status).toBe("pending");

    const second = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now: new Date(now.getTime() + 6_000), fetcher },
    );
    expect(second).toMatchObject({ claimed: 1, delivered: 1, retried: 0, dead: 0 });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(deliveries.every((row) => row.status === "delivered")).toBe(true);
    expect(outbox.status).toBe("delivered");
  });

  it("notifies both agents and the transfer actor after participant handover", async () => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { database, deliveries, outbox } = makeDatabase(now, true);
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    const result = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now, fetcher },
    );
    expect(result).toMatchObject({ claimed: 1, delivered: 1, retried: 0, dead: 0 });
    expect(deliveries.map(row => row.principal_id).sort()).toEqual([
      "agent-a", "agent-b", "principal-a", "principal-b", "supervisor-1",
    ]);
    expect(deliveries.every(row => row.status === "delivered")).toBe(true);
    expect(outbox.status).toBe("delivered");
  });
  it("notifies the staff inbox when a ticket is created without an assigned agent", async () => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { database, deliveries, outbox } = makeDatabase(now, false, true);
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    const result = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now, fetcher },
    );
    expect(result).toMatchObject({ claimed: 1, delivered: 1, retried: 0, dead: 0 });
    expect(deliveries.map(row => row.principal_id).sort()).toEqual([
      "agent-a", "agent-b", "principal-a", "principal-b", "supervisor-1",
    ]);
    expect(deliveries.every(row => row.status === "delivered")).toBe(true);
    expect(outbox.status).toBe("delivered");
  });

  it("notifies the available staff inbox when a live chat is declined back to waiting", async () => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { database, deliveries, outbox } = makeDatabase(now, false, false, false, true);
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    const result = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now, fetcher },
    );
    expect(result).toMatchObject({ claimed: 1, delivered: 1, retried: 0, dead: 0 });
    expect(deliveries.map(row => row.principal_id).sort()).toEqual([
      "agent-a", "agent-b", "principal-a", "principal-b", "supervisor-1",
    ]);
    expect(deliveries.every(row => row.status === "delivered")).toBe(true);
    expect(outbox.status).toBe("delivered");
  });

  it("notifies the staff inbox when a waiting live chat expires", async () => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { database, deliveries, outbox } = makeDatabase(now, false, false, false, false, true);
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    const result = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now, fetcher },
    );
    expect(result).toMatchObject({ claimed: 1, delivered: 1, retried: 0, dead: 0 });
    expect(deliveries.map(row => row.principal_id).sort()).toEqual([
      "agent-a", "agent-b", "principal-a", "principal-b", "supervisor-1",
    ]);
    expect(deliveries.every(row => row.status === "delivered")).toBe(true);
    expect(outbox.status).toBe("delivered");
  });

  it.each([
    ["ticket.closed", "ticket", { ticket_id: "ticket-1", conversation_id: "conversation-1", assigned_agent_principal_id: "agent-a", closed_by_principal_id: "supervisor-1" }],
    ["ticket.reopened", "ticket", { ticket_id: "ticket-1", conversation_id: "conversation-1", assigned_agent_principal_id: "agent-a", reopened_by_principal_id: "supervisor-1" }],
    ["ticket.archived", "ticket", { ticket_id: "ticket-1", conversation_id: "conversation-1", assigned_agent_principal_id: "agent-a", archived_by_principal_id: "supervisor-1" }],
    ["live_chat.ended", "conversation", { conversation_id: "conversation-1", assigned_agent_principal_id: "agent-a", ended_by_principal_id: "supervisor-1" }],
  ] as const)("notifies the customer and relevant staff for %s", async (eventType, aggregateType, payload) => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { database, deliveries, outbox } = makeDatabase(now, false, false, false, false, false, {
      type: eventType,
      aggregateType,
      payload,
    });
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    const result = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now, fetcher },
    );
    expect(result).toMatchObject({ claimed: 1, delivered: 1, retried: 0, dead: 0 });
    expect(deliveries.map(row => row.principal_id).sort()).toEqual([
      "agent-a", "agent-b", "principal-a", "principal-b", "supervisor-1",
    ]);
    expect(deliveries.every(row => row.status === "delivered")).toBe(true);
    expect(outbox.status).toBe("delivered");
    const published = (fetcher.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit]>).map(call => JSON.parse(String(call[1]?.body)) as Array<{ data: { data: { actorPrincipalId?: string } } }>);
    expect(published.flat().every(message => message.data.data.actorPrincipalId === "supervisor-1")).toBe(true);
  });

  it("notifies both the former and receiving agents after ticket reassignment", async () => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { database, deliveries, outbox } = makeDatabase(now, false, false, true);
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    const result = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now, fetcher },
    );
    expect(result).toMatchObject({ claimed: 1, delivered: 1, retried: 0, dead: 0 });
    expect(deliveries.map(row => row.principal_id).sort()).toEqual([
      "agent-a", "agent-b", "principal-a", "principal-b", "supervisor-1",
    ]);
    expect(deliveries.every(row => row.status === "delivered")).toBe(true);
    expect(outbox.status).toBe("delivered");
  });
  it("notifies the staff inbox when a customer cancels a waiting live chat", async () => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { database, deliveries, outbox } = makeDatabase(now, false, false, false, false, false, {
      type: "live_chat.ended",
      aggregateType: "conversation",
      payload: { conversation_id: "conversation-1", live_chat_id: "chat-1", ended_by_principal_id: "customer-1", assigned_agent_principal_id: null },
    });
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    const result = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now, fetcher },
    );
    expect(result).toMatchObject({ claimed: 1, delivered: 1, retried: 0, dead: 0 });
    expect(deliveries.map(row => row.principal_id).sort()).toEqual([
      "agent-a", "agent-b", "principal-a", "principal-b", "supervisor-1",
    ]);
    expect(deliveries.every(row => row.status === "delivered")).toBe(true);
    expect(outbox.status).toBe("delivered");
    const published = (fetcher.mock.calls as unknown as Array<[RequestInfo | URL, RequestInit]>).map(call => JSON.parse(String(call[1]?.body)) as Array<{ data: { data: { actorPrincipalId?: string } } }>);
    expect(published.flat().every(message => message.data.data.actorPrincipalId === "customer-1")).toBe(true);
  });

  it("does not broadcast an assigned agent-ended chat to the entire staff inbox", async () => {
    const now = new Date("2026-12-05T10:00:00.000Z");
    const { database, deliveries, outbox } = makeDatabase(now, false, false, false, false, false, {
      type: "live_chat.ended",
      aggregateType: "conversation",
      payload: { conversation_id: "conversation-1", live_chat_id: "chat-1", ended_by_principal_id: "agent-a", assigned_agent_principal_id: "agent-a" },
    });
    const fetcher = vi.fn(async () => new Response(null, { status: 201 }));
    const result = await flushSupportOutbox(
      { DB: database, ABLY_API_KEY: "app:secret" },
      { now, fetcher },
    );
    expect(result).toMatchObject({ claimed: 1, delivered: 1, retried: 0, dead: 0 });
    expect(deliveries.map(row => row.principal_id).sort()).toEqual([
      "agent-a", "agent-b", "principal-a", "principal-b", "supervisor-1",
    ]);
    expect(deliveries.some(row => row.principal_id === "unrelated-staff")).toBe(false);
    expect(outbox.status).toBe("delivered");
  });


});
