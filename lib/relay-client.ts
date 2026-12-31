import http from "node:http";
import { parseRelayServerUrl, readWebConfig, type RelayConfig } from "./web-config.ts";

// Cross-network relay client: pi-web (behind home/mobile NAT) opens an outbound
// WebSocket to a self-hosted `pi-web-relay` server. The relay server forwards
// HTTP requests from browsers on other networks through that socket to this
// local Next.js server. File bodies and SSE chunks travel as binary frames
// (4-byte stream id + chunk); control messages are JSON text frames.

const RELAY_CONTROL_PATH = "/_pi-web_relay/control";
const CONNECT_TIMEOUT_MS = 15_000;
const RECONNECT_MIN_MS = 1_000;
const RECONNECT_MAX_MS = 15_000;
const BUFFERED_HIGH_WATER = 4 * 1024 * 1024;
const BUFFERED_LOW_WATER = 1024 * 1024;
const DEFAULT_LOCAL_PORT = 30141;

const HOP_BY_HOP_HEADERS = new Set([
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
]);

export type RelayConnectionState = "disabled" | "connecting" | "online" | "reconnecting" | "error";

export interface RelayClientInfo {
  state: RelayConnectionState;
  url: string;
  error: string;
}

export interface RelayClientOptions {
  url: string;
  secret: string;
  accessKey: string;
  expiresAt: number;
  localHost?: string;
  localPort?: number;
  localTarget?: () => { host: string; port: number };
  onUpdate?: (info: RelayClientInfo) => void;
}

export interface RelayClient {
  start(): Promise<RelayClientInfo>;
  stop(): Promise<void>;
  info(): RelayClientInfo;
  /** Push a rotated access key / expiry over the live tunnel (no reconnect). */
  updateAccess(accessKey: string, expiresAt: number): void;
}

interface PendingRequest {
  localReq: http.ClientRequest | null;
  localRes: http.IncomingMessage | null;
  responded: boolean;
  headersSent: boolean;
}

function normalizeBase(url: string): string {
  return String(url || "").trim().replace(/\/+$/, "");
}

function cleanResponseHeaders(headers: http.IncomingHttpHeaders): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (value == null || HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
    out[key] = value;
  }
  return out;
}

function cleanRequestHeaders(headers: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers || {})) {
    if (value == null || HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
    out[key.toLowerCase()] = Array.isArray(value) ? value.map(String).join(", ") : String(value);
  }
  return out;
}

function relayError(message: string): Error {
  return new Error(message);
}

export function createRelayClient(options: RelayClientOptions): RelayClient {
  let active = false;
  let stoppedByUser = false;
  let state: RelayConnectionState = "disabled";
  let error = "";
  let ws: WebSocket | null = null;
  let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  let reconnectDelay = RECONNECT_MIN_MS;
  let startPromise: Promise<RelayClientInfo> | null = null;
  const pending = new Map<number, PendingRequest>();

  function localTarget(): { host: string; port: number } {
    if (options.localTarget) return options.localTarget();
    return { host: options.localHost ?? "127.0.0.1", port: options.localPort ?? DEFAULT_LOCAL_PORT };
  }

  function info(): RelayClientInfo {
    return { state, url: normalizeBase(options.url), error };
  }

  function emit(): void {
    try {
      options.onUpdate?.(info());
    } catch {
      // A status listener must not break the tunnel.
    }
  }

  function sendJson(payload: unknown): boolean {
    if (!ws || ws.readyState !== 1) return false;
    try {
      ws.send(JSON.stringify(payload));
      return true;
    } catch {
      return false;
    }
  }

  function sendBinary(id: number, chunk: Buffer): boolean {
    if (!ws || ws.readyState !== 1) return false;
    try {
      const frame = Buffer.allocUnsafe(4 + chunk.length);
      frame.writeUInt32BE(id >>> 0, 0);
      chunk.copy(frame, 4);
      ws.send(frame);
      return true;
    } catch {
      return false;
    }
  }

  function failPending(id: number, statusCode = 502, code = "RELAY_LOCAL_ERROR"): void {
    const entry = pending.get(id);
    if (!entry) return;
    pending.delete(id);
    try {
      entry.localReq?.destroy();
    } catch {
      // Already closed.
    }
    if (!entry.headersSent) sendJson({ type: "resError", id, status: statusCode, error: code });
    else sendJson({ type: "resEnd", id });
  }

  function failAllPending(): void {
    for (const id of [...pending.keys()]) failPending(id, 502, "RELAY_DISCONNECTED");
  }

  function handleLocalRequest(id: number, method: unknown, requestUrl: unknown, headers: unknown): void {
    let target: URL;
    try {
      target = new URL(String(requestUrl || "/"), "http://127.0.0.1");
    } catch {
      sendJson({ type: "resError", id, status: 400, error: "BAD_URL" });
      return;
    }
    const entry: PendingRequest = { localReq: null, localRes: null, responded: false, headersSent: false };
    pending.set(id, entry);

    const { host, port } = localTarget();
    if (!Number.isFinite(port) || port <= 0) {
      pending.delete(id);
      sendJson({ type: "resError", id, status: 503, error: "RELAY_LOCAL_OFFLINE" });
      return;
    }

    let localReq: http.ClientRequest;
    try {
      localReq = http.request({
        host,
        port,
        method: String(method || "GET").toUpperCase(),
        path: `${target.pathname}${target.search}`,
        headers: cleanRequestHeaders((headers ?? {}) as Record<string, unknown>),
      }, (localRes) => {
        if (!pending.has(id)) {
          localRes.resume();
          return;
        }
        entry.responded = true;
        entry.headersSent = true;
        entry.localRes = localRes;
        sendJson({
          type: "res",
          id,
          status: localRes.statusCode || 200,
          headers: cleanResponseHeaders(localRes.headers),
        });
        localRes.on("data", (chunk: Buffer) => {
          if (!pending.has(id)) return;
          if (!sendBinary(id, chunk)) {
            failPending(id);
            localRes.destroy();
            return;
          }
          if (ws && ws.bufferedAmount > BUFFERED_HIGH_WATER) {
            localRes.pause();
            const resumeWhenDrained = (): void => {
              if (!pending.has(id) || !ws || ws.readyState !== 1) return;
              if (ws.bufferedAmount < BUFFERED_LOW_WATER) localRes.resume();
              else setTimeout(resumeWhenDrained, 30).unref?.();
            };
            resumeWhenDrained();
          }
        });
        localRes.on("end", () => {
          if (pending.delete(id)) sendJson({ type: "resEnd", id });
        });
        localRes.on("error", () => {
          if (pending.has(id)) failPending(id);
        });
      });
    } catch {
      pending.delete(id);
      sendJson({ type: "resError", id, status: 502, error: "RELAY_LOCAL_ERROR" });
      return;
    }
    entry.localReq = localReq;
    localReq.on("error", () => {
      if (pending.has(id)) failPending(id, 503, "RELAY_LOCAL_OFFLINE");
    });
  }

  function handleMessage(raw: string | ArrayBuffer | Uint8Array | Buffer): void {
    if (typeof raw === "string") {
      let data: Record<string, unknown>;
      try {
        data = JSON.parse(raw) as Record<string, unknown>;
      } catch {
        return;
      }
      if (!data || typeof data !== "object") return;
      const id = Number(data.id) || 0;
      if (data.type === "req") {
        handleLocalRequest(id, data.method, data.url, data.headers);
        return;
      }
      const entry = pending.get(id);
      if (!entry) return;
      if (data.type === "reqEnd") {
        try {
          entry.localReq?.end();
        } catch {
          // Already ended or destroyed.
        }
        return;
      }
      if (data.type === "abort") {
        pending.delete(id);
        try {
          entry.localReq?.destroy();
          entry.localRes?.destroy();
        } catch {
          // Already closed.
        }
        return;
      }
      if (data.type === "pause") {
        entry.localRes?.pause();
        return;
      }
      if (data.type === "resume") {
        entry.localRes?.resume();
        return;
      }
      return;
    }
    const buffer = Buffer.isBuffer(raw)
      ? raw
      : raw instanceof ArrayBuffer
        ? Buffer.from(raw)
        : Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
    if (buffer.length < 4) return;
    const id = buffer.readUInt32BE(0);
    const entry = pending.get(id);
    if (!entry?.localReq) return;
    try {
      entry.localReq.write(buffer.subarray(4));
    } catch {
      // Local request already closed.
    }
  }

  function scheduleReconnect(): void {
    if (!active || stoppedByUser || reconnectTimer) return;
    const delay = reconnectDelay;
    reconnectDelay = Math.min(RECONNECT_MAX_MS, reconnectDelay * 2);
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!active || stoppedByUser) return;
      state = "reconnecting";
      emit();
      void connectSocket(false).catch(() => {
        // close handler schedules the next attempt.
      });
    }, delay);
    reconnectTimer.unref?.();
  }

  function connectSocket(initial: boolean): Promise<RelayClientInfo> {
    return new Promise((resolve, reject) => {
      const endpoint = new URL(normalizeBase(options.url));
      endpoint.protocol = endpoint.protocol === "https:" ? "wss:" : "ws:";
      endpoint.pathname = RELAY_CONTROL_PATH;
      endpoint.search = "";
      endpoint.searchParams.set("secret", options.secret);
      let current: WebSocket;
      try {
        current = new WebSocket(endpoint.toString());
        current.binaryType = "arraybuffer";
      } catch {
        reject(relayError("无法连接中转服务，请检查服务地址。"));
        return;
      }
      ws = current;
      let settled = false;
      let opened = false;
      let downHandled = false;
      // Node's WebSocket emits error without close when the handshake fails, so
      // both events must lead to the same teardown + retry path.
      const handleDown = (message: string): void => {
        if (downHandled) return;
        downHandled = true;
        clearTimeout(timer);
        if (ws === current) ws = null;
        failAllPending();
        if (!active || stoppedByUser) {
          if (!settled) {
            settled = true;
            if (initial) reject(relayError(message));
          }
          return;
        }
        if (!settled) {
          settled = true;
          if (initial) {
            state = "error";
            error = message;
            emit();
            reject(relayError(message));
            scheduleReconnect();
            return;
          }
        }
        if (opened) {
          state = "reconnecting";
          error = "";
        } else {
          state = "error";
          error = message;
        }
        emit();
        scheduleReconnect();
      };
      const timer = setTimeout(() => {
        if (settled && downHandled) return;
        handleDown("连接中转服务超时。");
      }, CONNECT_TIMEOUT_MS);
      timer.unref?.();

      current.addEventListener("open", () => {
        clearTimeout(timer);
        if (ws !== current) return;
        opened = true;
        sendJson({ type: "register", key: options.accessKey, expiresAt: options.expiresAt });
        state = "online";
        error = "";
        reconnectDelay = RECONNECT_MIN_MS;
        emit();
        if (!settled) {
          settled = true;
          resolve(info());
        }
      });
      current.addEventListener("message", (event: MessageEvent) => {
        if (ws !== current) return;
        const data = event.data as string | ArrayBuffer | Uint8Array | Buffer;
        try {
          handleMessage(data);
        } catch {
          // A single bad frame must not drop the tunnel.
        }
      });
      current.addEventListener("close", () => {
        handleDown("连接中转服务失败，请检查服务地址和服务器密钥。");
      });
      current.addEventListener("error", () => {
        if (opened) return;
        handleDown("连接中转服务失败，请检查服务地址和服务器密钥。");
      });
    });
  }

  async function start(): Promise<RelayClientInfo> {
    if (active && ws && ws.readyState === 1) return info();
    if (startPromise) return startPromise;
    const url = parseRelayServerUrl(options.url);
    if (!url) throw relayError("中转服务地址无效。");
    options.url = url;
    active = true;
    stoppedByUser = false;
    state = "connecting";
    error = "";
    emit();
    startPromise = connectSocket(true)
      .catch((cause: unknown) => {
        state = "error";
        error = cause instanceof Error ? cause.message : String(cause);
        emit();
        throw cause;
      })
      .finally(() => {
        startPromise = null;
      });
    return startPromise;
  }

  async function stop(): Promise<void> {
    active = false;
    stoppedByUser = true;
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    reconnectDelay = RECONNECT_MIN_MS;
    failAllPending();
    const old = ws;
    ws = null;
    if (old) {
      try {
        old.close();
      } catch {
        // Already closed.
      }
    }
    state = "disabled";
    error = "";
    emit();
  }

  function updateAccess(accessKey: string, expiresAt: number): void {
    if (options.accessKey === accessKey && options.expiresAt === expiresAt) return;
    options.accessKey = accessKey;
    options.expiresAt = expiresAt;
    sendJson({ type: "register", key: accessKey, expiresAt });
  }

  return { start, stop, info, updateAccess };
}

// ---------------------------------------------------------------------------
// Server singleton: one relay connection for the running pi-web process.
// ---------------------------------------------------------------------------

interface RelayRuntime {
  client: RelayClient | null;
  configKey: string;
  status: RelayClientInfo;
}

const RUNTIME_KEY = Symbol.for("pi-web:relay-client-runtime");

function runtime(): RelayRuntime {
  const store = globalThis as Record<PropertyKey, unknown>;
  let current = store[RUNTIME_KEY] as RelayRuntime | undefined;
  if (!current) {
    current = { client: null, configKey: "", status: { state: "disabled", url: "", error: "" } };
    store[RUNTIME_KEY] = current;
  }
  return current;
}

function argvOption(flag: string): string | undefined {
  const args = process.argv;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === flag) return args[index + 1];
    if (arg.startsWith(`${flag}=`)) return arg.slice(flag.length + 1);
  }
  return undefined;
}

function localServerPort(): number {
  const fromEnv = Number(process.env.PI_WEB_PORT);
  if (Number.isFinite(fromEnv) && fromEnv > 0) return fromEnv;
  const fromArgv = Number(argvOption("-p") ?? argvOption("--port"));
  if (Number.isFinite(fromArgv) && fromArgv > 0) return fromArgv;
  return DEFAULT_LOCAL_PORT;
}

function localServerHost(): string {
  const hostname = (process.env.PI_WEB_HOSTNAME ?? argvOption("-H") ?? argvOption("--hostname") ?? "").trim();
  if (!hostname) return "127.0.0.1";
  if (hostname === "0.0.0.0" || hostname === "::" || hostname === "[::]") return "127.0.0.1";
  return hostname;
}

function readRelayConfigSafe(): RelayConfig | undefined {
  try {
    return readWebConfig().relay;
  } catch {
    return undefined;
  }
}

/** Start the tunnel if Settings enabled it; idempotent across instrumentation reloads. */
export function syncRelayClient(): RelayClientInfo {
  const relay = readRelayConfigSafe();
  const hub = runtime();
  if (!relay?.enabled) {
    if (hub.client) {
      const old = hub.client;
      hub.client = null;
      hub.configKey = "";
      void old.stop();
    }
    hub.status = { state: "disabled", url: relay?.url ?? "", error: "" };
    return hub.status;
  }
  const key = `${relay.url}\u0000${relay.secret}`;
  if (hub.client && hub.configKey === key) {
    // Access-key rotation and expiry changes apply over the existing tunnel.
    hub.client.updateAccess(relay.accessKey, relay.expiresAt);
    return hub.status;
  }
  if (hub.client) void hub.client.stop();
  const client = createRelayClient({
    url: relay.url,
    secret: relay.secret,
    accessKey: relay.accessKey,
    expiresAt: relay.expiresAt,
    localTarget: () => ({ host: localServerHost(), port: localServerPort() }),
    onUpdate: (next) => {
      hub.status = next;
    },
  });
  hub.client = client;
  hub.configKey = key;
  hub.status = { state: "connecting", url: relay.url, error: "" };
  void client.start().catch(() => {
    // The client already recorded "error" in status.
  });
  return hub.status;
}

/** Settings saved new relay options: drop the old connection and reconnect at once. */
export function applyRelayConfig(): RelayClientInfo {
  const hub = runtime();
  const old = hub.client;
  hub.client = null;
  hub.configKey = "";
  if (old) void old.stop();
  return syncRelayClient();
}

export function stopRelayClient(): void {
  const hub = runtime();
  const old = hub.client;
  hub.client = null;
  hub.configKey = "";
  if (old) void old.stop();
  hub.status = { state: "disabled", url: "", error: "" };
}

export function getRelayStatus(): RelayClientInfo {
  const relay = readRelayConfigSafe();
  const hub = runtime();
  if (!relay?.enabled) return { state: "disabled", url: relay?.url ?? "", error: "" };
  if (hub.client) return hub.status;
  return syncRelayClient();
}
