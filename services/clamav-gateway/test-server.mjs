import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createGateway } from "./server.mjs";

const token = "test-only-secret";
let server;
let base;
before(async () => {
  server = createGateway({ token, scan: async () => "clean" });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(async () => new Promise((resolve) => server.close(resolve)));

async function post(bytes, headers = {}) {
  const hash = createHash("sha256").update(bytes).digest("hex");
  return fetch(`${base}/v1/scan`, { method: "POST", body: bytes, headers: {
    Authorization: `Bearer ${token}`, "Content-Type": "application/octet-stream",
    "X-Content-Length": String(bytes.length), "X-Content-SHA256": hash, ...headers,
  }});
}

test("requires bearer authentication", async () => {
  const response = await fetch(`${base}/v1/scan`, { method: "POST", body: "x" });
  assert.equal(response.status, 401);
});

test("returns a clean verdict with the verified content hash", async () => {
  const bytes = Buffer.from("safe test file");
  const response = await post(bytes);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { verdict: "clean", sha256: createHash("sha256").update(bytes).digest("hex") });
});

test("rejects a mismatched hash before invoking the scanner", async () => {
  const bytes = Buffer.from("tampered");
  const response = await post(bytes, { "X-Content-SHA256": "0".repeat(64) });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, "content_hash_mismatch");
});

test("keeps files quarantined when clamd is unavailable", async () => {
  const unavailable = createGateway({ token, scan: async () => { throw new Error("clamd down"); } });
  await new Promise((resolve) => unavailable.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${unavailable.address().port}/v1/scan`;
  const bytes = Buffer.from("test");
  const response = await fetch(url, { method: "POST", body: bytes, headers: {
    Authorization: `Bearer ${token}`, "Content-Length": String(bytes.length),
    "X-Content-SHA256": createHash("sha256").update(bytes).digest("hex"),
  }});
  assert.equal(response.status, 503);
  await new Promise((resolve) => unavailable.close(resolve));
});

test("readiness endpoint reports unavailable ClamAV", async () => {
  const notReady = createGateway({ token, scan: async () => "clean", ready: async () => { throw new Error("clamd down"); } });
  await new Promise((resolve) => notReady.listen(0, "127.0.0.1", resolve));
  const response = await fetch(`http://127.0.0.1:${notReady.address().port}/readyz`);
  assert.equal(response.status, 503);
  await new Promise((resolve) => notReady.close(resolve));
});

test("readiness endpoint reports a healthy ClamAV connection", async () => {
  const ready = createGateway({ token, scan: async () => "clean", ready: async () => true });
  await new Promise((resolve) => ready.listen(0, "127.0.0.1", resolve));
  const response = await fetch(`http://127.0.0.1:${ready.address().port}/readyz`);
  assert.equal(response.status, 200);
  await new Promise((resolve) => ready.close(resolve));
});
