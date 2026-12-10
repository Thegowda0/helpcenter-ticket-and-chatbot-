import { afterEach, describe, expect, it } from "vitest";
import { handleRequest } from "../src/app";
import { applyMigrations } from "../src/db/migrations";
import { migrations } from "../src/db/registry";
import { SQLiteD1 } from "./sqlite-d1";

describe("public workspace profile endpoint", () => {
  let database: SQLiteD1 | undefined;
  afterEach(() => database?.close());

  async function setup(): Promise<D1Database> {
    database = new SQLiteD1();
    const db = database as unknown as D1Database;
    await applyMigrations(db, migrations);
    return db;
  }

  it("returns safe HelpCenter defaults without requiring a customer or staff session", async () => {
    const db = await setup();
    const response = await handleRequest(new Request("https://support.test/v1/public/workspace-profile"), { DB: db } as never);
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      data: { organizationName: "HelpCenter", supportEmail: "", supportWebsite: "" },
    });
  });

  it("exposes only the organization name and explicitly public support contacts", async () => {
    const db = await setup();
    const at = "2026-12-09T00:00:00.000Z";
    await database?.prepare(
      "INSERT INTO support_principals (principal_id,principal_type,status,created_at,updated_at) VALUES ('admin-1','admin','active',?,?)",
    ).bind(at, at).run();
    await database?.prepare(
      `INSERT INTO support_workspace_settings
        (setting_id,organization_name,support_email,support_website,timezone,version,updated_by_principal_id,updated_at)
       VALUES ('default','Acme Support','help@acme.example','https://support.acme.example','Asia/Kolkata',3,'admin-1',?)`,
    ).bind(at).run();

    const response = await handleRequest(new Request("https://support.test/v1/public/workspace-profile"), { DB: db } as never);
    const body = await response.json() as { data: Record<string, unknown> };
    expect(response.status).toBe(200);
    expect(body.data).toEqual({
      organizationName: "Acme Support",
      supportEmail: "help@acme.example",
      supportWebsite: "https://support.acme.example",
      supportPhone: "",
      liveChatUrl: "/?view=live-support",
      ticketsEnabled: true,
      showContactFaqs: true,
    });
    expect(body.data).not.toHaveProperty("timezone");
    expect(body.data).not.toHaveProperty("version");
    expect(body.data).not.toHaveProperty("updatedAt");
  });

  it("rejects writes to the public identity endpoint", async () => {
    const db = await setup();
    const response = await handleRequest(new Request("https://support.test/v1/public/workspace-profile", {
      method: "POST", headers: { "Content-Type": "application/json" }, body: "{}",
    }), { DB: db } as never);
    expect(response.status).toBe(405);
    expect(await response.json()).toMatchObject({ error: "method_not_allowed" });
  });
});
