import assert from "node:assert/strict";
import { createRequire } from "node:module";
import http from "node:http";
import test from "node:test";
import { createRelayClient } from "./relay-client.ts";

const require = createRequire(import.meta.url);
const { createRelayServer } = require("../bin/pi-web-relay.js");

async function listen(server) {
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  return server.address().port;
}

function request(port, path, { method = "GET", headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path, method, headers }, (res) => {
      const chunks = [];
      res.on("data", (chunk) => chunks.push(chunk));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function startTarget() {
  const seen = { aborted: 0, uploads: [] };
  const server = http.createServer((req, res) => {
    const chunks = [];
    res.on("close", () => {
      if (!res.writableFinished) seen.aborted += 1;
    });
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => {
      if (req.url === "/upload") {
        const body = Buffer.concat(chunks);
        seen.uploads.push(body);
        res.writeHead(201, { "Content-Type": "text/plain" });
        res.end(`got ${body.length}`);
        return;
      }
      if (req.url === "/stream") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-cache" });
        let count = 0;
        const timer = setInterval(() => {
          count += 1;
          res.write(`data: ${count}\n\n`);
          if (count === 3) {
            clearInterval(timer);
            res.end();
          }
        }, 20);
        res.on("close", () => clearInterval(timer));
        return;
      }
      if (req.url === "/slow") {
        res.writeHead(200, { "Content-Type": "text/plain" });
        res.write("begin");
        const timer = setTimeout(() => res.end("end"), 500);
        res.on("close", () => clearTimeout(timer));
        return;
      }
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify({
        method: req.method,
        url: req.url,
        forwarded: req.headers["x-test-header"] ?? null,
        bodyLength: Buffer.concat(chunks).length,
      }));
    });
  });
  return { server, seen };
}

test("relay without an access link answers 403 with guidance", async () => {
  const hub = createRelayServer({ secret: "s3cret" });
  const relayPort = await listen(hub.server);
  try {
    const response = await request(relayPort, "/");
    assert.equal(response.status, 403);
    assert.match(response.body.toString("utf8"), /缺少访问密钥/);
  } finally {
    hub.close();
  }
});

test("relay rejects a wrong server secret and accepts a matching Pi Web connection", async () => {
  const hub = createRelayServer({ secret: "s3cret" });
  const relayPort = await listen(hub.server);
  const rejectUrl = `ws://127.0.0.1:${relayPort}/_pi-web_relay/control?secret=wrong`;
  await new Promise((resolve) => {
    const socket = new WebSocket(rejectUrl);
    socket.addEventListener("close", resolve);
    socket.addEventListener("error", resolve);
  });
  const client = createRelayClient({
    url: `http://127.0.0.1:${relayPort}`,
    secret: "s3cret",
    accessKey: "first-key-1",
    expiresAt: 0,
    localTarget: () => ({ host: "127.0.0.1", port: 1 }),
  });
  try {
    const info = await client.start();
    assert.equal(info.state, "online");
  } finally {
    await client.stop();
    hub.close();
  }
});

test("relay maps browser access keys and applies rotation and expiry live", async () => {
  const target = startTarget();
  const targetPort = await listen(target.server);
  const hub = createRelayServer({ secret: "s3cret" });
  const relayPort = await listen(hub.server);
  const client = createRelayClient({
    url: `http://127.0.0.1:${relayPort}`,
    secret: "s3cret",
    accessKey: "initial-key-1",
    expiresAt: 0,
    localTarget: () => ({ host: "127.0.0.1", port: targetPort }),
  });
  try {
    await client.start();
    const allowed = await request(relayPort, "/k/initial-key-1/hello?x=1");
    assert.equal(allowed.status, 200);
    assert.equal(JSON.parse(allowed.body.toString("utf8")).url, "/hello?x=1");
    assert.match(String(allowed.headers["set-cookie"]), /pi_web_relay_access=initial-key-1/);

    const unknown = await request(relayPort, "/k/unknown-key-1/hello");
    assert.equal(unknown.status, 403);

    client.updateAccess("rotated-key-2", 0);
    await new Promise((resolve) => setTimeout(resolve, 50));
    const rotated = await request(relayPort, "/k/rotated-key-2/hello");
    assert.equal(rotated.status, 200);
    assert.equal((await request(relayPort, "/k/initial-key-1/hello")).status, 403);

    client.updateAccess("rotated-key-2", Date.now() + 120);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal((await request(relayPort, "/k/rotated-key-2/hello")).status, 200);
    await new Promise((resolve) => setTimeout(resolve, 250));
    const expired = await request(relayPort, "/k/rotated-key-2/hello");
    assert.equal(expired.status, 410);
    assert.match(expired.body.toString("utf8"), /已过期/);
  } finally {
    await client.stop();
    hub.close();
    target.server.closeAllConnections?.();
    await new Promise((resolve) => target.server.close(resolve));
  }
});

test("relay forwards requests, uploads, streaming responses and aborts", async () => {
  const target = startTarget();
  const targetPort = await listen(target.server);
  const hub = createRelayServer({ secret: "s3cret" });
  const relayPort = await listen(hub.server);
  let lastInfo = null;
  const client = createRelayClient({
    url: `http://127.0.0.1:${relayPort}`,
    secret: "s3cret",
    accessKey: "browser-key-1",
    expiresAt: 0,
    localTarget: () => ({ host: "127.0.0.1", port: targetPort }),
    onUpdate: (info) => { lastInfo = info; },
  });
  try {
    await client.start();

    const plain = await request(relayPort, "/k/browser-key-1/hello?x=1", { headers: { "x-test-header": "yes" } });
    assert.equal(plain.status, 200);
    assert.deepEqual(JSON.parse(plain.body.toString("utf8")), {
      method: "GET",
      url: "/hello?x=1",
      forwarded: "yes",
      bodyLength: 0,
    });

    const upload = await request(relayPort, "/k/browser-key-1/upload", { method: "POST", body: Buffer.from("abc123") });
    assert.equal(upload.status, 201);
    assert.equal(upload.body.toString("utf8"), "got 6");
    assert.equal(target.seen.uploads[0].toString("utf8"), "abc123");

    const streamed = await request(relayPort, "/k/browser-key-1/stream");
    assert.equal(streamed.status, 200);
    assert.equal(streamed.body.toString("utf8"), "data: 1\n\ndata: 2\n\ndata: 3\n\n");

    await new Promise((resolve, reject) => {
      const req = http.request({ host: "127.0.0.1", port: relayPort, path: "/k/browser-key-1/slow" }, (res) => {
        res.once("data", () => {
          req.destroy();
          resolve();
        });
      });
      req.on("error", (error) => {
        if (error.code !== "ECONNRESET") reject(error);
      });
      req.end();
    });
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(target.seen.aborted >= 1, "browser abort reaches the Pi Web target");

    await client.stop();
    const afterStop = await request(relayPort, "/k/browser-key-1/hello");
    assert.equal(afterStop.status, 503);
    assert.equal(lastInfo.state, "disabled");
  } finally {
    await client.stop();
    hub.close();
    target.server.closeAllConnections?.();
    await new Promise((resolve) => target.server.close(resolve));
  }
});
