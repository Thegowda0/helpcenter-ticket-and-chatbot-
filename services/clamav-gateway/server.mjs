import { createServer } from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import net from "node:net";

const MAX_BYTES = 10 * 1024 * 1024;
const sha256Pattern = /^[a-f0-9]{64}$/i;

function equalToken(actual, expected) {
  const a = Buffer.from(actual ?? "");
  const b = Buffer.from(expected ?? "");
  return a.length === b.length && timingSafeEqual(a, b);
}

export function scanWithClamd(bytes, { host = process.env.CLAMD_HOST ?? "clamav", port = Number(process.env.CLAMD_PORT ?? 3310), timeoutMs = 60_000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let response = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(new Error("clamd_timeout")));
    socket.on("error", (error) => finish(error));
    socket.on("data", (chunk) => {
      response += chunk.toString("utf8");
      if (response.length > 4096) return finish(new Error("clamd_invalid_response"));
      if (response.includes("\0")) {
        const verdict = response.slice(0, response.indexOf("\0")).trim();
        if (verdict.endsWith("OK")) finish(null, "clean");
        else if (verdict.includes(" FOUND")) finish(null, "rejected");
        else finish(new Error("clamd_scan_error"));
      }
    });
    socket.on("connect", () => {
      socket.write("zINSTREAM\0");
      for (let offset = 0; offset < bytes.length; offset += 64 * 1024) {
        const chunk = bytes.subarray(offset, Math.min(offset + 64 * 1024, bytes.length));
        const size = Buffer.alloc(4);
        size.writeUInt32BE(chunk.length);
        socket.write(size);
        socket.write(chunk);
      }
      socket.write(Buffer.alloc(4));
    });
  });
}

export function pingClamd({ host = process.env.CLAMD_HOST ?? "clamav", port = Number(process.env.CLAMD_PORT ?? 3310), timeoutMs = 3000 } = {}) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    let response = "";
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      error ? reject(error) : resolve(value);
    };
    socket.setTimeout(timeoutMs, () => finish(new Error("clamd_ping_timeout")));
    socket.on("error", (error) => finish(error));
    socket.on("data", (chunk) => {
      response += chunk.toString("utf8");
      if (response.includes("\0")) {\n        const pong = response.slice(0, response.indexOf("\0")).trim();\n        finish(pong === "PONG" ? null : new Error("clamd_ping_failed"), pong === "PONG");\n      }
    });
    socket.on("connect", () => socket.write("zPING\0"));
  });
}

export function createGateway({ token = process.env.SCANNER_GATEWAY_TOKEN, scan = scanWithClamd, ready = pingClamd } = {}) {
  if (!token) throw new Error("SCANNER_GATEWAY_TOKEN_required");
  return createServer(async (req, res) => {
    const send = (status, body) => {
      res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" });
      res.end(JSON.stringify(body));
    };
    if (req.method === "GET" && req.url === "/healthz") return send(200, { status: "ok" });
    if (req.method === "GET" && req.url === "/readyz") {
      try {
        await ready();
        return send(200, { status: "ready" });
      } catch {
        return send(503, { status: "not_ready" });
      }
    }
    if (req.method !== "POST" || req.url !== "/v1/scan") return send(404, { error: "not_found" });
    const authorization = req.headers.authorization ?? "";
    if (!equalToken(authorization.startsWith("Bearer ") ? authorization.slice(7) : "", token)) return send(401, { error: "unauthorized" });

    const declaredLength = Number(req.headers["x-content-length"] ?? req.headers["content-length"]);
    const expectedHash = String(req.headers["x-content-sha256"] ?? "");
    if (!Number.isSafeInteger(declaredLength) || declaredLength < 1 || declaredLength > MAX_BYTES || !sha256Pattern.test(expectedHash)) {
      req.resume();
      return send(400, { error: "invalid_scan_request" });
    }
    const chunks = [];
    let received = 0;
    req.on("data", (chunk) => {
      received += chunk.length;
      if (received > MAX_BYTES || received > declaredLength) {
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", async () => {
      if (received !== declaredLength) return send(400, { error: "content_length_mismatch" });
      const bytes = Buffer.concat(chunks);
      const actualHash = createHash("sha256").update(bytes).digest("hex");
      if (actualHash !== expectedHash.toLowerCase()) return send(400, { error: "content_hash_mismatch" });
      try {
        const verdict = await scan(bytes);
        if (verdict !== "clean" && verdict !== "rejected") return send(503, { error: "scanner_unavailable" });
        return send(200, { verdict, sha256: actualHash });
      } catch {
        return send(503, { error: "scanner_unavailable" });
      }
    });
  });
}

if (process.env.NODE_ENV !== "test" && import.meta.url === `file://${process.argv[1]}`) {
  const server = createGateway();
  const port = Number(process.env.PORT ?? 8080);
  server.listen(port, "0.0.0.0", () => process.stdout.write(`clamav gateway listening on ${port}\\n`));
}
