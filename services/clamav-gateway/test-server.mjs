import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import net from "node:net";
import { createGateway, pingClamd, scanWithClamd } from "./server.mjs";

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

test("ClamAV ping uses the null-terminated zPING protocol", async () => {
  let received = Buffer.alloc(0);
  const fakeClamd = net.createServer((socket) => {
    socket.on("data", (chunk) => {
      received = Buffer.concat([received, chunk]);
      if (received.includes(Buffer.from("zPING\0", "utf8"))) socket.write(Buffer.from("PONG\0", "utf8"));
    });
  });
  await new Promise((resolve) => fakeClamd.listen(0, "127.0.0.1", resolve));
  try {
    assert.equal(await pingClamd({ host: "127.0.0.1", port: fakeClamd.address().port }), true);
    assert.deepEqual(received, Buffer.from("zPING\0", "utf8"));
  } finally {
    await new Promise((resolve) => fakeClamd.close(resolve));
  }
});


if (process.env.CLAMD_INTEGRATION === "1") {
  test("real clamd accepts a benign INSTREAM payload and readiness ping", async () => {
    const options = { host: process.env.CLAMD_HOST ?? "127.0.0.1", port: Number(process.env.CLAMD_PORT ?? 3310), timeoutMs: 15000 };
    assert.equal(await pingClamd(options), true);
    assert.equal(await scanWithClamd(Buffer.from("HelpCenter ClamAV integration benign fixture"), options), "clean");
  });

  test("real clamd rejects the standard EICAR antivirus test signature", async () => {
    const options = { host: process.env.CLAMD_HOST ?? "127.0.0.1", port: Number(process.env.CLAMD_PORT ?? 3310), timeoutMs: 30000 };
    const eicar = Buffer.from("X5O!P%@AP[4\\\\PZX54(P^)7CC)7}$EICAR-STANDARD-ANTIVIRUS-TEST-FILE!$H+H*");
    assert.equal(await scanWithClamd(eicar, options), "rejected");
  });
}
