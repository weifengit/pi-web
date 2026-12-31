#!/usr/bin/env node
"use strict";

// Pi Web cross-network relay server (self-hosted).
//
// A Pi Web on a private machine (behind home NAT or a mobile network) opens an
// outbound WebSocket to this server's control path. Browsers on other networks
// open this server's public HTTP address instead of the Pi Web machine; every
// request is streamed through that WebSocket to the Pi Web instance and back
// (responses, SSE streams and uploads included). Nothing is written to disk.
// Zero dependencies: WebSocket framing is implemented over node:http upgrade.

// eslint-disable-next-line @typescript-eslint/no-require-imports
const crypto = require("node:crypto");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const http = require("node:http");

const CONTROL_PATH = "/_pi-web_relay/control";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_PAYLOAD = 16 * 1024 * 1024;
const SUPPORT_HIGH_WATER = 4 * 1024 * 1024;
const PING_INTERVAL_MS = 25_000;
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const HELP_TEXT = `Pi Web cross-network relay server

Usage:
  pi-web-relay --token <secret> [--port 8787] [--host 0.0.0.0]

Options:
  -p, --port <port>    Public HTTP port for browsers and the control WebSocket (default 8787)
  -H, --host <host>    Listen address (default 0.0.0.0)
      --token <secret> Shared secret; Pi Web's Relay access key must match
  -h, --help           Show this help

Environment:
  PI_WEB_RELAY_PORT, PI_WEB_RELAY_HOST, PI_WEB_RELAY_TOKEN

Generate a secret:
  node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"

Put HTTPS in front (Caddy, nginx) with a reverse proxy to this port and use the
https:// address as Pi Web's relay server address; WebSocket upgrades pass through.
`;

function parseArgs(argv, env = process.env) {
  const options = {
    port: Number(env.PI_WEB_RELAY_PORT) || 8787,
    host: env.PI_WEB_RELAY_HOST || "0.0.0.0",
    token: env.PI_WEB_RELAY_TOKEN || "",
    help: false,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      index += 1;
      if (index >= argv.length) throw new Error(`Missing value for ${arg}`);
      return argv[index];
    };
    if (arg === "-h" || arg === "--help") options.help = true;
    else if (arg === "-p" || arg === "--port") options.port = Number(next());
    else if (arg.startsWith("--port=")) options.port = Number(arg.slice("--port=".length));
    else if (arg === "-H" || arg === "--host") options.host = next();
    else if (arg.startsWith("--host=")) options.host = arg.slice("--host=".length);
    else if (arg === "--token") options.token = next();
    else if (arg.startsWith("--token=")) options.token = arg.slice("--token=".length);
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!options.help) {
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
      throw new Error("Port must be an integer between 1 and 65535");
    }
    if (!options.token.trim() || /\s/.test(options.token.trim())) {
      throw new Error("--token is required and must not contain whitespace");
    }
    options.token = options.token.trim();
  }
  return options;
}

function tokenMatches(expected, provided) {
  const a = crypto.createHash("sha256").update(String(expected)).digest();
  const b = crypto.createHash("sha256").update(String(provided || "")).digest();
  return crypto.timingSafeEqual(a, b);
}

function respondText(res, status, text) {
  if (res.writableEnded) return;
  const body = Buffer.from(text, "utf8");
  try {
    res.writeHead(status, {
      "Content-Type": "text/plain; charset=utf-8",
      "Content-Length": body.length,
      "Cache-Control": "no-store",
    });
    res.end(body);
  } catch {
    try { res.destroy(); } catch { /* already closed */ }
  }
}

function wsFrame(opcode, payload = Buffer.alloc(0)) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const length = data.length;
  let header;
  if (length < 126) {
    header = Buffer.alloc(2);
    header[1] = length;
  } else if (length < 65536) {
    header = Buffer.alloc(4);
    header[1] = 126;
    header.writeUInt16BE(length, 2);
  } else {
    header = Buffer.alloc(10);
    header[1] = 127;
    header.writeUInt32BE(Math.floor(length / 4294967296), 2);
    header.writeUInt32BE(length >>> 0, 6);
  }
  header[0] = 0x80 | (opcode & 0x0f);
  return Buffer.concat([header, data]);
}

function wsSend(session, opcode, payload) {
  if (!session || session.closed || !session.socket.writable) return false;
  try {
    session.socket.write(wsFrame(opcode, payload));
    return true;
  } catch {
    return false;
  }
}

function wsSendJson(session, payload) {
  return wsSend(session, 0x1, Buffer.from(JSON.stringify(payload)));
}

function sendBinary(session, id, chunk) {
  const payload = Buffer.allocUnsafe(4 + chunk.length);
  payload.writeUInt32BE(id >>> 0, 0);
  chunk.copy(payload, 4);
  return wsSend(session, 0x2, payload);
}

function parseWsFrames(session, chunk) {
  session.buffer = session.buffer.length ? Buffer.concat([session.buffer, chunk]) : chunk;
  for (;;) {
    const buf = session.buffer;
    if (buf.length < 2) return;
    const b0 = buf[0];
    const b1 = buf[1];
    const fin = (b0 & 0x80) !== 0;
    const opcode = b0 & 0x0f;
    const masked = (b1 & 0x80) !== 0;
    let length = b1 & 0x7f;
    let offset = 2;
    if (length === 126) {
      if (buf.length < 4) return;
      length = buf.readUInt16BE(2);
      offset = 4;
    } else if (length === 127) {
      if (buf.length < 10) return;
      const high = buf.readUInt32BE(2);
      const low = buf.readUInt32BE(6);
      length = high * 4294967296 + low;
      offset = 10;
    }
    if (length > MAX_WS_PAYLOAD) {
      session.close(1009, "message too large");
      return;
    }
    const maskLen = masked ? 4 : 0;
    if (buf.length < offset + maskLen + length) return;
    const payload = Buffer.from(buf.subarray(offset + maskLen, offset + maskLen + length));
    if (masked) {
      const mask = buf.subarray(offset, offset + 4);
      for (let i = 0; i < payload.length; i += 1) payload[i] ^= mask[i & 3];
    }
    session.buffer = buf.length === offset + maskLen + length
      ? Buffer.alloc(0)
      : Buffer.from(buf.subarray(offset + maskLen + length));

    if (opcode === 0x8) {
      session.close(1000, "");
      return;
    }
    if (opcode === 0x9) {
      wsSend(session, 0xa, payload);
      continue;
    }
    if (opcode === 0xa) continue;
    if (opcode === 0x1 || opcode === 0x2) {
      if (fin) {
        session.onMessage(opcode === 0x1 ? payload.toString("utf8") : payload);
      } else {
        session.fragment = { opcode, parts: [payload] };
      }
      continue;
    }
    if (opcode === 0x0 && session.fragment) {
      session.fragment.parts.push(payload);
      if (fin) {
        const all = Buffer.concat(session.fragment.parts);
        const kind = session.fragment.opcode;
        session.fragment = null;
        session.onMessage(kind === 0x1 ? all.toString("utf8") : all);
      }
    }
  }
}

function filterRequestHeaders(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers || {})) {
    const lower = key.toLowerCase();
    if (value == null || HOP_BY_HOP_HEADERS.has(lower)) continue;
    out[lower] = Array.isArray(value) ? value.map(String) : String(value);
  }
  return out;
}

function createRelayServer({ token }) {
  let client = null;
  const pending = new Map();
  const pausedRequests = new Set();
  let nextId = 1;

  function respondError(res, status, text) {
    respondText(res, status, text);
  }

  function abortPending(id, tellClient = true) {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    pausedRequests.delete(entry.req);
    try { entry.req.pause(); } catch { /* already closed */ }
    if (tellClient && client) wsSendJson(client, { type: "abort", id });
  }

  function failPending(message) {
    pausedRequests.clear();
    for (const [id, entry] of pending) {
      pending.delete(id);
      try {
        if (!entry.headersSent && !entry.res.headersSent) respondError(entry.res, 502, message);
        else if (!entry.res.writableEnded) entry.res.end();
      } catch {
        // Browser already gone.
      }
      void id;
    }
  }

  function handleClientMessage(session, message) {
    if (typeof message === "string") {
      let data;
      try { data = JSON.parse(message); } catch { return; }
      if (!data || typeof data !== "object") return;
      const id = Number(data.id) || 0;
      const entry = pending.get(id);
      if (!entry) return;
      if (data.type === "res") {
        const status = Number(data.status) || 200;
        const headers = {};
        for (const [key, value] of Object.entries(data.headers || {})) {
          if (value == null || HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
          headers[key] = value;
        }
        if (status === 204 || status === 304) {
          pending.delete(id);
          try {
            entry.res.writeHead(status, headers);
            entry.res.end();
          } catch {
            try { entry.res.end(); } catch { /* closed */ }
          }
          return;
        }
        try {
          entry.res.writeHead(status, headers);
          entry.res.flushHeaders?.();
          entry.headersSent = true;
        } catch {
          pending.delete(id);
          try { entry.res.end(); } catch { /* closed */ }
        }
        return;
      }
      if (data.type === "resEnd") {
        pending.delete(id);
        try {
          if (!entry.res.writableEnded) entry.res.end();
        } catch {
          // Closed.
        }
        return;
      }
      if (data.type === "resError") {
        pending.delete(id);
        const status = Number(data.status) || 502;
        const hint = status === 503
          ? "电脑端中转已连接，但本机 Pi Web 服务未响应。"
          : String(data.hint || "中转转发失败，请稍后重试。");
        try {
          if (!entry.headersSent && !entry.res.headersSent) respondError(entry.res, status, hint);
          else if (!entry.res.writableEnded) entry.res.end();
        } catch {
          // Closed.
        }
      }
      return;
    }
    if (!Buffer.isBuffer(message) || message.length < 4) return;
    const id = message.readUInt32BE(0);
    const entry = pending.get(id);
    if (!entry || entry.res.writableEnded) return;
    const chunk = message.subarray(4);
    if (!chunk.length) return;
    try {
      const canContinue = entry.res.write(chunk);
      if (!canContinue && session && !entry.resPaused) {
        entry.resPaused = true;
        wsSendJson(session, { type: "pause", id });
        entry.res.once("drain", () => {
          entry.resPaused = false;
          if (client) wsSendJson(client, { type: "resume", id });
        });
      }
    } catch {
      abortPending(id);
    }
  }

  function handleHttpRequest(req, res) {
    if (!client || client.closed) {
      respondError(res, 503, "Pi Web 中转服务当前没有已连接的电脑端，请确认电脑上的 Pi Web 已开启跨网中转。");
      return;
    }
    const id = nextId;
    nextId = (nextId + 1) >>> 0;
    if (nextId === 0) nextId = 1;
    const entry = { req, res, headersSent: false, reqEnded: false, resPaused: false };
    pending.set(id, entry);

    const headers = filterRequestHeaders(req.headers);
    const remote = req.socket.remoteAddress;
    if (remote) {
      headers["x-forwarded-for"] = headers["x-forwarded-for"]
        ? `${headers["x-forwarded-for"]}, ${remote}`
        : remote;
    }
    if (!headers["x-forwarded-proto"]) headers["x-forwarded-proto"] = "http";
    wsSendJson(client, { type: "req", id, method: req.method, url: req.url, headers });

    req.on("data", (chunk) => {
      if (!pending.has(id) || !client) return;
      sendBinary(client, id, chunk);
      if (client.socket.writableLength > SUPPORT_HIGH_WATER) {
        pausedRequests.add(req);
        req.pause();
      }
    });
    req.on("end", () => {
      entry.reqEnded = true;
      if (pending.has(id) && client) wsSendJson(client, { type: "reqEnd", id });
    });
    req.on("close", () => {
      if (!entry.reqEnded) abortPending(id);
    });
    res.on("close", () => {
      if (!res.writableEnded) abortPending(id);
    });
  }

  function attachClient(socket, head) {
    const session = {
      socket,
      closed: false,
      buffer: Buffer.alloc(0),
      fragment: null,
      pingTimer: null,
      close(code = 1000, reason = "") {
        if (this.closed) return;
        this.closed = true;
        if (client === session) client = null;
        if (this.pingTimer) {
          clearInterval(this.pingTimer);
          this.pingTimer = null;
        }
        try {
          this.socket.write(wsFrame(0x8, Buffer.concat([
            Buffer.from([(code >> 8) & 0xff, code & 0xff]),
            Buffer.from(reason),
          ])));
        } catch {
          // Already closed.
        }
        try { this.socket.end(); } catch { /* already closed */ }
      },
      onMessage(message) {
        try {
          handleClientMessage(session, message);
        } catch {
          // A single bad frame must not drop the tunnel.
        }
      },
    };
    const previous = client;
    if (previous) {
      previous.closed = true;
      try { previous.socket.destroy(); } catch { /* closed */ }
      client = null;
      failPending("电脑端已重新连接，请稍后重试。");
    }
    client = session;
    socket.on("data", (chunk) => {
      try {
        parseWsFrames(session, chunk);
      } catch {
        session.close(1011, "protocol error");
      }
    });
    socket.on("drain", () => {
      for (const req of [...pausedRequests]) {
        pausedRequests.delete(req);
        if (!req.destroyed) req.resume();
      }
    });
    const onDrop = () => {
      session.closed = true;
      if (session.pingTimer) {
        clearInterval(session.pingTimer);
        session.pingTimer = null;
      }
      if (client === session) {
        client = null;
        failPending("电脑端中转连接已断开，请稍后重试。");
      }
    };
    socket.on("error", onDrop);
    socket.on("close", onDrop);
    session.pingTimer = setInterval(() => {
      if (!session.closed) wsSend(session, 0x9, Buffer.alloc(0));
    }, PING_INTERVAL_MS);
    session.pingTimer.unref?.();
    wsSendJson(session, { type: "ready" });
    if (head && head.length) {
      try {
        parseWsFrames(session, head);
      } catch {
        session.close(1011, "protocol error");
      }
    }
  }

  const server = http.createServer(handleHttpRequest);

  server.on("upgrade", (req, socket, head) => {
    let url;
    try {
      url = new URL(req.url, "http://localhost");
    } catch {
      socket.destroy();
      return;
    }
    if (url.pathname !== CONTROL_PATH) {
      socket.destroy();
      return;
    }
    if (!tokenMatches(token, url.searchParams.get("token") || "")) {
      socket.write("HTTP/1.1 401 Unauthorized\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    const key = req.headers["sec-websocket-key"];
    if (String(req.headers.upgrade || "").toLowerCase() !== "websocket" || !key) {
      socket.write("HTTP/1.1 400 Bad Request\r\n\r\n");
      socket.destroy();
      return;
    }
    const accept = crypto.createHash("sha1").update(`${key}${WS_GUID}`).digest("base64");
    socket.write([
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${accept}`,
      "\r\n",
    ].join("\r\n"));
    socket.setNoDelay?.(true);
    socket.setKeepAlive?.(true, 30_000);
    attachClient(socket, head);
  });

  return {
    server,
    close() {
      if (client) client.close(1001, "server closing");
      failPending("中转服务已停止。");
      server.close();
    },
  };
}

function main() {
  let options;
  try {
    options = parseArgs(process.argv.slice(2));
  } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n\n${HELP_TEXT}`);
    process.exit(1);
  }
  if (options.help) {
    process.stdout.write(HELP_TEXT);
    process.exit(0);
  }
  const hub = createRelayServer({ token: options.token });
  hub.server.on("error", (error) => {
    process.stderr.write(`pi-web-relay failed to listen on ${options.host}:${options.port}: ${error.message}\n`);
    process.exit(1);
  });
  hub.server.listen(options.port, options.host, () => {
    process.stdout.write([
      `pi-web-relay listening on http://${options.host}:${options.port}`,
      `  public URL (other devices open this): http://${options.host}:${options.port}`,
      "  Put Pi Web's Relay server address to this origin and its Relay key to the configured token.",
      "",
    ].join("\n"));
  });
  const shutdown = () => {
    hub.close();
    setTimeout(() => process.exit(0), 100).unref();
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (require.main === module) main();

module.exports = { createRelayServer, parseArgs, tokenMatches };
