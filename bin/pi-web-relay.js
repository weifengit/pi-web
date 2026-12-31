#!/usr/bin/env node
"use strict";

// Pi Web cross-network relay server (self-hosted).
//
// Pi Webs on private machines (behind home NAT or a mobile network) open
// outbound control WebSockets to this server's control path, authenticated by
// one fixed server secret. Each Pi Web registers the current browser access
// key and its expiry in memory; browsers open the link Pi Web shows
// (`<public-url>/k/<access-key>`), and the relay maps requests, SSE streams and
// uploads to that computer over its control socket. Rotating keys or changing
// expiry happens live from Pi Web — the server never needs reconfiguring.
// Nothing is written to disk. Zero dependencies: WebSocket framing over
// node:http upgrade.

// eslint-disable-next-line @typescript-eslint/no-require-imports
const crypto = require("node:crypto");
// eslint-disable-next-line @typescript-eslint/no-require-imports
const http = require("node:http");

const CONTROL_PATH = "/_pi-web_relay/control";
const ACCESS_PATH_PREFIX = "/k/";
const ACCESS_COOKIE = "pi_web_relay_access";
const WS_GUID = "258EAFA5-E914-47DA-95CA-C5AB0DC85B11";
const MAX_WS_PAYLOAD = 16 * 1024 * 1024;
const SUPPORT_HIGH_WATER = 4 * 1024 * 1024;
const PING_INTERVAL_MS = 25_000;
const ACCESS_KEY_PATTERN = /^[A-Za-z0-9_-]{8,256}$/;
const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

const MESSAGES = {
  noKey: "缺少访问密钥，请使用电脑端 Pi Web 提供的访问链接。\nAccess key required: open the link shown in Pi Web.",
  unknownKey: "访问链接无效，请在电脑端 Pi Web 重新生成。\nInvalid access link.",
  expired: "访问链接已过期，请在电脑端 Pi Web 重新生成。\nThis access link has expired.",
  offline: "Pi Web 中转服务当前没有已连接的电脑端，请确认电脑上的 Pi Web 已开启跨网中转。",
  disconnected: "电脑端中转连接已断开，请稍后重试。",
  replaced: "电脑端已重新连接，请稍后重试。",
  stopped: "中转服务已停止。",
};

const HELP_TEXT = `Pi Web cross-network relay server

Usage:
  pi-web-relay --secret <secret> [--port 8787] [--host 0.0.0.0]

Options:
  -p, --port <port>      Public HTTP port for browsers and the control WebSocket (default 8787)
  -H, --host <host>      Listen address (default 0.0.0.0)
      --secret <secret>  Fixed server secret; Pi Web's Relay settings use the same secret once
      --token <secret>   Alias of --secret (older deployments)
  -h, --help             Show this help

Environment:
  PI_WEB_RELAY_PORT, PI_WEB_RELAY_HOST, PI_WEB_RELAY_SECRET (or PI_WEB_RELAY_TOKEN)

Generate a server secret once:
  node -e "console.log(require('crypto').randomBytes(24).toString('base64url'))"

Put HTTPS in front (Caddy, nginx) with a reverse proxy to this port and use the
https:// address as Pi Web's relay server address; WebSocket upgrades pass through.
Browser access links and their expiry are generated and rotated inside Pi Web.
`;

function parseArgs(argv, env = process.env) {
  const options = {
    port: Number(env.PI_WEB_RELAY_PORT) || 8787,
    host: env.PI_WEB_RELAY_HOST || "0.0.0.0",
    secret: env.PI_WEB_RELAY_SECRET || env.PI_WEB_RELAY_TOKEN || "",
    help: false,
  };
  const setSecret = (value) => {
    options.secret = value;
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
    else if (arg === "--secret") setSecret(next());
    else if (arg.startsWith("--secret=")) setSecret(arg.slice("--secret=".length));
    else if (arg === "--token") setSecret(next());
    else if (arg.startsWith("--token=")) setSecret(arg.slice("--token=".length));
    else throw new Error(`Unknown option: ${arg}`);
  }
  if (!options.help) {
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535) {
      throw new Error("Port must be an integer between 1 and 65535");
    }
    if (!options.secret.trim() || /\s/.test(options.secret.trim())) {
      throw new Error("--secret is required and must not contain whitespace");
    }
    options.secret = options.secret.trim();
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

function parseCookie(header, name) {
  if (typeof header !== "string" || !header) return "";
  for (const part of header.split(";")) {
    const index = part.indexOf("=");
    if (index < 0) continue;
    if (part.slice(0, index).trim() !== name) continue;
    const value = part.slice(index + 1).trim();
    try {
      return decodeURIComponent(value);
    } catch {
      return value;
    }
  }
  return "";
}

function isExpired(record, now = Date.now()) {
  return record.expiresAt > 0 && now >= record.expiresAt;
}

function accessCookie(record, key, req) {
  const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim();
  const secure = req.socket.encrypted || forwardedProto === "https";
  // The cookie only remembers which link was opened; expiry and rotation are
  // checked on every request, so extending the link needs no re-open.
  return [
    `${ACCESS_COOKIE}=${key}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${31_536_000}`,
    secure ? "Secure" : "",
  ].filter(Boolean).join("; ");
}

function createRelayServer({ secret, token }) {
  const serverSecret = String(secret ?? token ?? "");
  const sessions = new Set();
  // key -> { session: session | null, expiresAt, timer }
  const accessKeys = new Map();
  let nextId = 1;
  const pending = new Map();
  const pausedEntries = new Set();

  function clearExpiryTimer(record) {
    if (record?.timer) {
      clearTimeout(record.timer);
      record.timer = null;
    }
  }

  function expireKey(key) {
    for (const [id, entry] of pending) {
      if (entry.key !== key) continue;
      pending.delete(id);
      pausedEntries.delete(entry);
      if (entry.session && !entry.session.closed) wsSendJson(entry.session, { type: "abort", id });
      try {
        if (!entry.res.headersSent && !entry.res.writableEnded) respondText(entry.res, 410, MESSAGES.expired);
        else if (!entry.res.writableEnded) entry.res.destroy();
      } catch {
        // Browser already gone.
      }
    }
    // Keep the tunnel connected: Pi Web can extend expiry or rotate the link
    // live from Settings, which reuses this control socket.
  }

  function armExpiry(key, record) {
    clearExpiryTimer(record);
    if (!record.expiresAt) return;
    const remaining = record.expiresAt - Date.now();
    if (remaining <= 0) {
      expireKey(key);
      return;
    }
    const step = Math.min(remaining, 0x7fffffff);
    record.timer = setTimeout(() => {
      record.timer = null;
      if (accessKeys.get(key) !== record) return;
      if (Date.now() >= record.expiresAt) expireKey(key);
      else armExpiry(key, record);
    }, step);
    record.timer.unref?.();
  }

  function respondError(res, status, text) {
    respondText(res, status, text);
  }

  function abortPending(id, session, tellClient = true) {
    const entry = pending.get(id);
    if (!entry || (session && entry.session !== session)) return;
    pending.delete(id);
    pausedEntries.delete(entry);
    try { entry.req.pause(); } catch { /* already closed */ }
    if (tellClient && entry.session) wsSendJson(entry.session, { type: "abort", id });
  }

  function failPendingForSession(session, message) {
    for (const [id, entry] of pending) {
      if (entry.session !== session) continue;
      pending.delete(id);
      pausedEntries.delete(entry);
      try {
        if (!entry.headersSent && !entry.res.headersSent) respondError(entry.res, 502, message);
        else if (!entry.res.writableEnded) entry.res.end();
      } catch {
        // Browser already gone.
      }
    }
  }

  function failAllPending(message) {
    for (const [id, entry] of pending) {
      pending.delete(id);
      pausedEntries.delete(entry);
      try {
        if (!entry.headersSent && !entry.res.headersSent) respondError(entry.res, 502, message);
        else if (!entry.res.writableEnded) entry.res.end();
      } catch {
        // Browser already gone.
      }
      void id;
    }
  }

  function handleRegister(session, data) {
    const key = typeof data.key === "string" ? data.key.trim() : "";
    if (!ACCESS_KEY_PATTERN.test(key)) {
      wsSendJson(session, { type: "registerError", error: "invalid-key" });
      return;
    }
    const rawExpiresAt = data.expiresAt === undefined ? 0 : Number(data.expiresAt);
    if (!Number.isFinite(rawExpiresAt) || rawExpiresAt < 0) {
      wsSendJson(session, { type: "registerError", error: "invalid-expires-at" });
      return;
    }
    const expiresAt = Math.trunc(rawExpiresAt);
    const previousKey = sessionKey.get(session);
    if (previousKey === key) {
      const existing = accessKeys.get(key);
      if (existing && existing.session === session) {
        existing.expiresAt = expiresAt;
        armExpiry(key, existing);
        wsSendJson(session, { type: "registered", key, expiresAt });
        return;
      }
    }
    if (previousKey) {
      sessionKey.delete(session);
      const previous = accessKeys.get(previousKey);
      if (previous && previous.session === session) {
        clearExpiryTimer(previous);
        accessKeys.delete(previousKey);
      }
    }
    const existing = accessKeys.get(key);
    if (existing) {
      clearExpiryTimer(existing);
      if (existing.session && existing.session !== session && !existing.session.closed) {
        try { existing.session.close(4000, "replaced"); } catch { /* closed */ }
      }
      accessKeys.delete(key);
    }
    const record = { session, expiresAt, timer: null };
    accessKeys.set(key, record);
    sessionKey.set(session, key);
    armExpiry(key, record);
    wsSendJson(session, { type: "registered", key, expiresAt });
  }

  function handleClientMessage(session, message) {
    if (typeof message === "string") {
      let data;
      try { data = JSON.parse(message); } catch { return; }
      if (!data || typeof data !== "object") return;
      if (data.type === "register") {
        handleRegister(session, data);
        return;
      }
      const id = Number(data.id) || 0;
      const entry = pending.get(id);
      if (!entry || entry.session !== session) return;
      if (data.type === "res") {
        const status = Number(data.status) || 200;
        const headers = {};
        for (const [key, value] of Object.entries(data.headers || {})) {
          if (value == null || HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
          headers[key] = value;
        }
        if (entry.setCookie) {
          const cookieKey = Object.keys(headers).find((name) => name.toLowerCase() === "set-cookie");
          if (cookieKey) {
            const previous = headers[cookieKey];
            headers[cookieKey] = [...(Array.isArray(previous) ? previous : [previous]), entry.setCookie];
            entry.setCookie = "";
          } else {
            headers["Set-Cookie"] = entry.setCookie;
            entry.setCookie = "";
          }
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
    if (!entry || entry.session !== session || entry.res.writableEnded) return;
    const chunk = message.subarray(4);
    if (!chunk.length) return;
    try {
      const canContinue = entry.res.write(chunk);
      if (!canContinue && !entry.resPaused) {
        entry.resPaused = true;
        wsSendJson(session, { type: "pause", id });
        entry.res.once("drain", () => {
          entry.resPaused = false;
          if (entry.session && !entry.session.closed) wsSendJson(entry.session, { type: "resume", id });
        });
      }
    } catch {
      abortPending(id, session);
    }
  }

  function handleHttpRequest(req, res) {
    const rawUrl = req.url || "/";
    const queryIndex = rawUrl.indexOf("?");
    const rawPath = queryIndex >= 0 ? rawUrl.slice(0, queryIndex) : rawUrl;
    const query = queryIndex >= 0 ? rawUrl.slice(queryIndex) : "";
    let key = "";
    let forwardPath = rawUrl;
    let setCookie = "";
    if (rawPath.startsWith(ACCESS_PATH_PREFIX)) {
      const rest = rawPath.slice(ACCESS_PATH_PREFIX.length);
      const slash = rest.indexOf("/");
      const keyPart = slash === -1 ? rest : rest.slice(0, slash);
      const after = slash === -1 ? "/" : rest.slice(slash) || "/";
      try {
        key = decodeURIComponent(keyPart);
      } catch {
        key = keyPart;
      }
      forwardPath = `${after}${query}`;
    } else {
      key = parseCookie(req.headers.cookie, ACCESS_COOKIE);
    }

    if (!key) {
      respondError(res, 403, MESSAGES.noKey);
      return;
    }
    const record = accessKeys.get(key);
    if (!record) {
      respondError(res, 403, MESSAGES.unknownKey);
      return;
    }
    if (isExpired(record)) {
      respondError(res, 410, MESSAGES.expired);
      return;
    }
    if (!record.session || record.session.closed) {
      respondError(res, 503, MESSAGES.offline);
      return;
    }
    if (rawPath.startsWith(ACCESS_PATH_PREFIX)) setCookie = accessCookie(record, key, req);

    const id = nextId;
    nextId = (nextId + 1) >>> 0;
    if (nextId === 0) nextId = 1;
    const entry = {
      id,
      key,
      session: record.session,
      req,
      res,
      headersSent: false,
      reqEnded: false,
      resPaused: false,
      setCookie,
    };
    pending.set(id, entry);

    const headers = filterRequestHeaders(req.headers);
    const remote = req.socket.remoteAddress;
    if (remote) {
      headers["x-forwarded-for"] = headers["x-forwarded-for"]
        ? `${headers["x-forwarded-for"]}, ${remote}`
        : remote;
    }
    if (!headers["x-forwarded-proto"]) headers["x-forwarded-proto"] = "http";
    wsSendJson(entry.session, { type: "req", id, method: req.method, url: forwardPath, headers });

    req.on("data", (chunk) => {
      if (pending.get(id) !== entry || !entry.session || entry.session.closed) return;
      sendBinary(entry.session, id, chunk);
      if (entry.session.socket.writableLength > SUPPORT_HIGH_WATER) {
        pausedEntries.add(entry);
        req.pause();
      }
    });
    req.on("end", () => {
      entry.reqEnded = true;
      if (pending.get(id) === entry && entry.session && !entry.session.closed) {
        wsSendJson(entry.session, { type: "reqEnd", id });
      }
    });
    req.on("close", () => {
      if (!entry.reqEnded) abortPending(id, entry.session);
    });
    res.on("close", () => {
      if (!res.writableEnded) abortPending(id, entry.session);
    });
  }

  const sessionKey = new WeakMap();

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
    sessions.add(session);
    socket.on("data", (chunk) => {
      try {
        parseWsFrames(session, chunk);
      } catch {
        session.close(1011, "protocol error");
      }
    });
    socket.on("drain", () => {
      for (const entry of [...pausedEntries]) {
        if (entry.session !== session) continue;
        pausedEntries.delete(entry);
        if (entry.req && !entry.req.destroyed) entry.req.resume();
      }
    });
    let dropped = false;
    const onDrop = () => {
      if (dropped) return;
      dropped = true;
      session.closed = true;
      if (session.pingTimer) {
        clearInterval(session.pingTimer);
        session.pingTimer = null;
      }
      sessions.delete(session);
      const boundKey = sessionKey.get(session);
      if (boundKey) {
        sessionKey.delete(session);
        const record = accessKeys.get(boundKey);
        if (record && record.session === session) record.session = null;
      }
      failPendingForSession(session, MESSAGES.disconnected);
    };
    socket.on("error", onDrop);
    socket.on("close", onDrop);
    session.pingTimer = setInterval(() => {
      if (!session.closed) wsSend(session, 0x9, Buffer.alloc(0));
    }, PING_INTERVAL_MS);
    session.pingTimer.unref?.();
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
    const provided = url.searchParams.get("secret") || url.searchParams.get("token") || "";
    if (!tokenMatches(serverSecret, provided)) {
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
      for (const session of [...sessions]) {
        try { session.close(1001, "server closing"); } catch { /* closed */ }
      }
      sessions.clear();
      for (const record of accessKeys.values()) clearExpiryTimer(record);
      accessKeys.clear();
      failAllPending(MESSAGES.stopped);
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
  const hub = createRelayServer({ secret: options.secret });
  hub.server.on("error", (error) => {
    process.stderr.write(`pi-web-relay failed to listen on ${options.host}:${options.port}: ${error.message}\n`);
    process.exit(1);
  });
  hub.server.listen(options.port, options.host, () => {
    process.stdout.write([
      `pi-web-relay listening on http://${options.host}:${options.port}`,
      `  public URL (other devices open the link Pi Web shows): http://${options.host}:${options.port}`,
      "  Put Pi Web's Relay server address to this origin and its server secret to the configured --secret.",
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
