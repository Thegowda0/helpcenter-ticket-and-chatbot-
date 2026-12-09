import { describe, expect, it } from "vitest";
import { getOutboxOperationsSummary, replayDeadOutboxEvent, retryDeadWebPushDelivery } from "../src/support/outbox-admin";
import { migrations } from "../src/db/registry";
import { applyMigrations } from "../src/db/migrations";

function fakeDatabase() {
  const calls: Array<{ sql: string; values: unknown[] }> = [];
  const database = {
    prepare(sql: string) {
      const statement = {
        values: [] as unknown[],
        bind(...values: unknown[]) { this.values = values; return this; },
        async first() {
          calls.push({ sql, values: this.values });
          if (sql.includes("MIN(available_at)") && sql.includes("available_at <= ?")) return { oldestPendingAt: "2026-12-05T08:30:00.000Z" };
          if (sql.includes("MIN(available_at)")) return { oldestPendingAt: "2026-12-05T09:00:00.000Z" };
          if (sql.includes("MIN(created_at)")) return { oldestPendingAt: "2026-12-05T10:00:00.000Z" };
          if (sql.includes("FROM support_web_push_deliveries")) return { pending: 4, delivered: 9, dead: 2, leased: 1, ready: 3, attempts: 17 };
          if (sql.includes("FROM support_push_subscriptions")) return { active: 5, revoked: 2, expired: 1, repeatedFailures: 1 };
          if (sql.includes("FROM support_outbox_deliveries")) return { pending: 2, delivered: 7, dead: 1, attempts: 13 };
          if (sql.includes("FROM support_outbox WHERE event_id")) return { status: "dead" };
          return { pending: 3, processing: 1, delivered: 7, dead: 1, total: 12 };
        },
        async all() {
          calls.push({ sql, values: this.values });
          if (sql.includes("FROM support_web_push_deliveries d")) {
            return { success: true, results: [{
              eventId: "push-dead", subscriptionId: "sub-dead", deliveryStatus: "dead",
              attempts: 10, availableAt: "2026-12-05T08:30:00.000Z", lastError: "Push service HTTP 410",
              principalType: "customer", eventType: "message.created", aggregateType: "ticket",
              aggregateId: "ticket-1", eventCreatedAt: "2026-12-05T08:00:00.000Z",
              ticketNumber: "T-42", liveChatId: null,
            }] };
          }
          return { success: true, results: [{ eventId: "evt-1", eventType: "message.created", deadRecipients: 1, pendingRecipients: 0 }] };
        },
        async run() {
          calls.push({ sql, values: this.values });
          return { success: true, meta: { changes: 1 } };
        },
      };
      return statement;
    },
    async batch(items: Array<{ run(): Promise<unknown> }>) {
      return Promise.all(items.map((item) => item.run()));
    },
  };
  return { database: database as unknown as D1Database, calls };
}

describe("admin outbox operations", () => {
  it("returns aggregate event and recipient metrics plus recent dead letters", async () => {
    const { database } = fakeDatabase();
    const result = await getOutboxOperationsSummary(database);
    expect(result.events).toMatchObject({ pending: 3, processing: 1, dead: 1 });
    expect(result.recipients).toMatchObject({ pending: 2, delivered: 7, dead: 1 });
    expect(result.oldestPendingAt).toBe("2026-12-05T10:00:00.000Z");
    expect(result.deadLetters).toHaveLength(1);
    expect(result.webPush.deliveries).toMatchObject({ pending: 4, delivered: 9, dead: 2, leased: 1, ready: 3 });
    expect(result.webPush.oldestPendingAt).toBe("2026-12-05T09:00:00.000Z");
    expect(result.webPush.oldestReadyAt).toBe("2026-12-05T08:30:00.000Z");
    expect(result.webPush.subscriptions).toMatchObject({ active: 5, revoked: 2, repeatedFailures: 1 });
    expect(result.webPush.recentFailures).toMatchObject([{
      eventId: "push-dead", subscriptionId: "sub-dead", deliveryStatus: "dead",
      attempts: 10, lastError: "Push service HTTP 410", principalType: "customer",
      eventType: "message.created", ticketNumber: "T-42",
    }]);
    expect(result.webPush.recentFailures[0]).not.toHaveProperty("endpoint");
    expect(result.webPush.recentFailures[0]).not.toHaveProperty("principalId");
  });

  it("lists only dead and retrying push deliveries without exposing endpoints or principal identifiers", async () => {
    const sqlite = new (await import("./sqlite-d1")).SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-09T12:00:00.000Z";
    await sqlite.prepare(
      "INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-1','customer','active',?,?),('agent-1','agent','active',?,?)",
    ).bind(at, at, at, at).run();
    await sqlite.prepare(
      "INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('dead-event','ticket','ticket-1','message.created','dead-key','{}','delivered',0,?,?),('retry-event','ticket','ticket-2','ticket.closed','retry-key','{}','delivered',0,?,?),('delivered-event','ticket','ticket-3','message.created','delivered-key','{}','delivered',0,?,?)",
    ).bind(at, at, at, at, at, at).run();
    await sqlite.prepare(
      "INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('dead-sub','customer-1','https://push.example.test/dead','AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA','BBBBBBBBBBBBBBBBBBBBBB',?,?),('retry-sub','agent-1','https://push.example.test/retry','AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA','BBBBBBBBBBBBBBBBBBBBBB',?,?),('delivered-sub','customer-1','https://push.example.test/delivered','AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA','BBBBBBBBBBBBBBBBBBBBBB',?,?)",
    ).bind(at, at, at, at, at, at).run();
    await sqlite.prepare(
      "INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at,last_error) VALUES ('dead-event','dead-sub','customer-1','dead',10,?,'Push service HTTP 410'),('retry-event','retry-sub','agent-1','pending',2,?,'Temporary upstream failure'),('delivered-event','delivered-sub','customer-1','delivered',0,?,NULL)",
    ).bind(at, at, at).run();

    const result = await getOutboxOperationsSummary(db);
    expect(result.webPush.recentFailures).toHaveLength(2);
    expect(result.webPush.recentFailures.map((item) => item.eventId)).toEqual(["dead-event", "retry-event"]);
    expect(result.webPush.recentFailures[0]).toMatchObject({
      eventId: "dead-event", subscriptionId: "dead-sub", deliveryStatus: "dead",
      principalType: "customer", eventType: "message.created", lastError: "Push service HTTP 410",
    });
    expect(result.webPush.recentFailures[1]).toMatchObject({
      eventId: "retry-event", subscriptionId: "retry-sub", deliveryStatus: "pending",
      principalType: "agent", eventType: "ticket.closed", lastError: "Temporary upstream failure",
    });
    for (const item of result.webPush.recentFailures) {
      expect(item).not.toHaveProperty("endpoint");
      expect(item).not.toHaveProperty("p256dh");
      expect(item).not.toHaveProperty("auth_secret");
      expect(item).not.toHaveProperty("principalId");
    }
    sqlite.close();
  });

  it("retries a dead Web Push delivery only when its subscription is active and audits the action", async () => {
    const sqlite = new (await import("./sqlite-d1")).SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('admin','admin','active',?,?),('customer','customer','active',?,?)").bind(at,at,at,at).run();
    await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('evt','ticket','t','message.created','evt-key','{}','delivered',0,?,?)").bind(at,at).run();
    await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('sub','customer','https://push.example.test/x','AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA','BBBBBBBBBBBBBBBBBBBBBB',?,?)").bind(at,at).run();
    await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at,last_error) VALUES ('evt','sub','customer','dead',10,?,'temporary upstream error')").bind(at).run();
    const { retryDeadWebPushDelivery } = await import("../src/support/outbox-admin");
    const result = await retryDeadWebPushDelivery(db,{eventId:"evt",subscriptionId:"sub",actorPrincipalId:"admin",now:new Date(at)});
    expect(result.status).toBe("pending");
    const row=await sqlite.prepare("SELECT status,attempts,last_error,lease_owner FROM support_web_push_deliveries").first<{status:string;attempts:number;last_error:string|null;lease_owner:string|null}>();
    expect(row).toEqual({status:"pending",attempts:0,last_error:null,lease_owner:null});
    const audit=await sqlite.prepare("SELECT action FROM support_audit_events WHERE target_type='web_push_delivery'").first<{action:string}>();
    expect(audit?.action).toBe("web_push.delivery_retried");
    await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at,revoked_at) VALUES ('sub-revoked','customer','https://push.example.test/revoked','AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA','BBBBBBBBBBBBBBBBBBBBBB',?,?,?)").bind(at,at,at).run();
    await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at) VALUES ('evt','sub-revoked','customer','dead',10,?)").bind(at).run();
    await expect(retryDeadWebPushDelivery(db,{eventId:"evt",subscriptionId:"sub-revoked",actorPrincipalId:"admin",now:new Date(at)})).rejects.toMatchObject({status:409,code:"web_push_subscription_inactive"});
    const revokedDelivery=await sqlite.prepare("SELECT status FROM support_web_push_deliveries WHERE subscription_id='sub-revoked'").first<{status:string}>();
    expect(revokedDelivery?.status).toBe("dead");
    sqlite.close();
  });

  it("refuses manual retry when the browser endpoint now belongs to another principal", async () => {
    const sqlite = new (await import("./sqlite-d1")).SQLiteD1();
    const db = sqlite as unknown as D1Database;
    await applyMigrations(db, migrations);
    const at = "2026-12-05T12:00:00.000Z";
    await sqlite.prepare("INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer-old','customer','active',?,?),('customer-new','customer','active',?,?),('admin','admin','active',?,?)").bind(at,at,at,at,at,at).run();
    await sqlite.prepare("INSERT INTO support_outbox(event_id,aggregate_type,aggregate_id,event_type,event_key,payload_json,status,attempts,available_at,created_at) VALUES ('rebound-event','ticket','t','ticket.closed','rebound-key','{}','delivered',0,?,?)").bind(at,at).run();
    await sqlite.prepare("INSERT INTO support_push_subscriptions(subscription_id,principal_id,endpoint,p256dh,auth_secret,created_at,updated_at) VALUES ('rebound-sub','customer-new','https://push.example.test/rebound','AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA','BBBBBBBBBBBBBBBBBBBBBB',?,?)").bind(at,at).run();
    await sqlite.prepare("INSERT INTO support_web_push_deliveries(event_id,subscription_id,principal_id,status,attempts,available_at) VALUES ('rebound-event','rebound-sub','customer-old','dead',10,?)").bind(at).run();
    await expect(retryDeadWebPushDelivery(db,{eventId:"rebound-event",subscriptionId:"rebound-sub",actorPrincipalId:"admin",now:new Date(at)})).rejects.toMatchObject({status:409,code:"web_push_subscription_inactive"});
    const row=await sqlite.prepare("SELECT status FROM support_web_push_deliveries WHERE event_id='rebound-event'").first<{status:string}>();
    expect(row?.status).toBe("dead");
    sqlite.close();
  });

  it("resets only dead recipient deliveries and the dead parent event for replay", async () => {
    const { database, calls } = fakeDatabase();
    const result = await replayDeadOutboxEvent(database, {
      eventId: "evt-1",
      actorPrincipalId: "admin-1",
      now: new Date("2026-12-05T12:00:00.000Z"),
    });
    expect(result).toMatchObject({ eventId: "evt-1", status: "pending" });
    expect(calls.some((call) => call.sql.includes("UPDATE support_outbox_deliveries") && call.sql.includes("status = 'dead'"))).toBe(true);
    expect(calls.some((call) => call.sql.includes("UPDATE support_outbox") && call.sql.includes("status = 'dead'"))).toBe(true);
    expect(calls.some((call) => call.sql.includes("outbox.dead_letter_replayed"))).toBe(true);
  });
});
