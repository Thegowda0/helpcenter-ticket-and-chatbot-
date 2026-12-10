import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyMigrations } from "../../src/db/migrations.ts";
import { migrations } from "../../src/db/registry.ts";
import { scanPendingSupportAttachments } from "../../src/support/attachment-scanner.ts";
import { uploadSupportAttachment, readSupportAttachment } from "../../src/support/attachments.ts";
import { SQLiteD1 } from "../../tests/sqlite-d1.ts";
import { handleScannerRequest } from "./src/index.ts";
import { createGateway, pingClamd, scanWithClamd } from "../clamav-gateway/server.mjs";

const enabled = process.env.CLAMD_INTEGRATION === "1";
const gatewayToken = "helpcenter-e2e-gateway-test-token";
const gatewayHost = "attachment-gateway.e2e.invalid";
let gateway;
let gatewayPort;
let fetchSpy;
const originalFetch = globalThis.fetch.bind(globalThis);

describe.skipIf(!enabled)("end-to-end private attachment scanner pipeline", () => {
  beforeAll(async () => {
    const clamd = {
      host: process.env.CLAMD_HOST ?? "127.0.0.1",
      port: Number(process.env.CLAMD_PORT ?? 3310),
      timeoutMs: 30_000,
    };
    await expect(pingClamd(clamd)).resolves.toBe(true);

    gateway = createGateway({
      token: gatewayToken,
      scan: (bytes) => scanWithClamd(bytes, clamd),
    });
    await new Promise((resolve, reject) => {
      gateway.once("error", reject);
      gateway.listen(0, "127.0.0.1", resolve);
    });
    gatewayPort = gateway.address().port;

    // The private Worker requires HTTPS. This test-only hostname maps to the
    // local ephemeral listener; bytes still traverse the real gateway and clamd.
    fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation((input, init) => {
      const requested = input instanceof Request ? new URL(input.url) : new URL(String(input));
      if (requested.hostname === gatewayHost) {
        requested.protocol = "http:";
        requested.hostname = "127.0.0.1";
        requested.port = String(gatewayPort);
        return originalFetch(requested, init);
      }
      return originalFetch(input, init);
    });
  }, 45_000);

  afterAll(async () => {
    fetchSpy?.mockRestore();
    if (gateway?.listening) await new Promise((resolve) => gateway.close(resolve));
  });

  it("scans R2 uploads through both private Workers and ClamAV, then enforces download verdicts", async () => {
    const sqlite = new SQLiteD1();
    try {
      const db = sqlite;
      const now = new Date();
      const at = now.toISOString();
      await applyMigrations(db, migrations);
      await db.prepare(
        "INSERT INTO support_principals(principal_id,principal_type,status,created_at,updated_at) VALUES ('customer','customer','active',?,?)",
      ).bind(at, at).run();
      await db.prepare(
        "INSERT INTO support_conversations(conversation_id,principal_id,conversation_type,status,title,created_at,updated_at) VALUES ('e2e-conv','customer','human','active','Scanner E2E',?,?)",
      ).bind(at, at).run();

      const objects = new Map();
      const bucket = {
        async put(key, value) {
          objects.set(key, new Uint8Array(value).slice());
        },
        async get(key) {
          const value = objects.get(key);
          if (!value) return null;
          const copy = value.slice();
          return {
            body: new Blob([copy]).stream(),
            arrayBuffer: async () => copy.buffer.slice(copy.byteOffset, copy.byteOffset + copy.byteLength),
          };
        },
        async delete(key) {
          objects.delete(key);
        },
      };
      const scannerWorkerEnv = {
        CLAMAV_GATEWAY_URL: "https://" + gatewayHost + "/configured-base-path",
        SCANNER_GATEWAY_TOKEN: gatewayToken,
      };
      const env = {
        DB: db,
        SUPPORT_ATTACHMENTS: bucket,
        ATTACHMENT_SCANNER: {
          async fetch(url, init) {
            return handleScannerRequest(new Request(String(url), init), scannerWorkerEnv);
          },
        },
      };

      const cleanBytes = new TextEncoder().encode("HelpCenter clean attachment integration fixture");
      const eicarBytes = new TextEncoder().encode(
        "X5O!P%@AP[4\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*",
      );
      const cleanUpload = await uploadSupportAttachment(env, {
        database: db, conversationId: "e2e-conv", ticketId: null, principalId: "customer",
        file: new File([cleanBytes], "clean.txt", { type: "text/plain" }),
        policy: { maxFileSizeMb: 10, allowedExtensions: ["txt"] },
      }, now);
      const rejectedUpload = await uploadSupportAttachment(env, {
        database: db, conversationId: "e2e-conv", ticketId: null, principalId: "customer",
        file: new File([eicarBytes], "test-signature.txt", { type: "text/plain" }),
        policy: { maxFileSizeMb: 10, allowedExtensions: ["txt"] },
      }, now);

      await db.prepare("UPDATE support_attachments SET status='attached' WHERE attachment_id IN (?,?)")
        .bind(cleanUpload.attachmentId, rejectedUpload.attachmentId).run();

      const result = await scanPendingSupportAttachments(env, 10, new Date(Date.now() + 1000));
      expect(result).toMatchObject({
        examined: 2, clean: 1, rejected: 1, failed: 0, scannerConfigured: true,
      });
      expect(fetchSpy).toHaveBeenCalled();

      const states = await db.prepare(
        "SELECT attachment_id AS attachmentId,scan_status AS scanStatus FROM support_attachments WHERE attachment_id IN (?,?)",
      ).bind(cleanUpload.attachmentId, rejectedUpload.attachmentId).all();
      expect(states.results).toEqual(expect.arrayContaining([
        { attachmentId: cleanUpload.attachmentId, scanStatus: "clean" },
        { attachmentId: rejectedUpload.attachmentId, scanStatus: "rejected" },
      ]));

      const events = await db.prepare(
        "SELECT attachment_id AS attachmentId,outcome FROM support_attachment_scan_events WHERE attachment_id IN (?,?)",
      ).bind(cleanUpload.attachmentId, rejectedUpload.attachmentId).all();
      expect(events.results).toEqual(expect.arrayContaining([
        { attachmentId: cleanUpload.attachmentId, outcome: "clean" },
        { attachmentId: rejectedUpload.attachmentId, outcome: "rejected" },
      ]));

      const cleanResponse = await readSupportAttachment(env, db, cleanUpload.attachmentId);
      expect(cleanResponse.status).toBe(200);
      expect(await cleanResponse.text()).toBe(new TextDecoder().decode(cleanBytes));
      await expect(readSupportAttachment(env, db, rejectedUpload.attachmentId))
        .rejects.toMatchObject({ status: 423, code: "attachment_scan_rejected" });
    } finally {
      sqlite.close();
    }
  }, 90_000);
});
