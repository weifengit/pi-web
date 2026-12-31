import { NextResponse } from "next/server";
import type { RelaySettingsResponse } from "@/lib/api-types";
import { isRecord } from "@/lib/is-record";
import { getRelayStatus, syncRelayClient } from "@/lib/relay-client";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  generateRelayAccessKey,
  parseRelayServerUrl,
  parseRelayToken,
  readWebConfig,
  resolveWebPassword,
  webConfigAgentDir,
  writeWebConfig,
  type RelayConfig,
} from "@/lib/web-config";

export const dynamic = "force-dynamic";

const MAX_EXPIRES_IN_SECONDS = 10 * 365 * 24 * 60 * 60;

function noStore(data: RelaySettingsResponse): NextResponse {
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}

function refusal(status: number, reason: string, error: string): NextResponse {
  return NextResponse.json({ reason, error }, { status });
}

function settingsResponse(agentDir = webConfigAgentDir()): RelaySettingsResponse {
  const config = readWebConfig(agentDir);
  const relay = config.relay;
  const enabled = relay?.enabled === true;
  const status = getRelayStatus();
  return {
    enabled,
    url: relay?.url ?? "",
    secretConfigured: Boolean(relay?.secret),
    accessKey: relay?.accessKey ?? "",
    expiresAt: relay?.expiresAt ?? 0,
    passwordConfigured: Boolean(resolveWebPassword(agentDir)),
    publicUrl: enabled && relay?.url && relay.accessKey ? `${relay.url}/k/${relay.accessKey}` : "",
    state: status.state,
    error: status.error,
  };
}

function errorResponse(error: unknown): NextResponse {
  const message = error instanceof Error ? error.message : String(error);
  return NextResponse.json({ error: message }, { status: 500 });
}

export async function GET() {
  try {
    syncRelayClient();
    return noStore(settingsResponse());
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * Save relay settings or apply one live action. Browser links use a dynamic
 * access key generated here; rotating it (`rotateKey`) or changing expiry
 * (`expiresInSeconds`, counted from now or 0 for never) pushes the new state
 * over the existing control connection — never a relay-server edit or restart.
 */
export async function PUT(request: Request) {
  if (!isApiRequestAllowed(request)) {
    return NextResponse.json({ error: "Untrusted API request" }, { status: 403 });
  }
  if (!hasJsonContentType(request)) {
    return NextResponse.json({ error: "Content-Type must be application/json" }, { status: 415 });
  }
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body" }, { status: 400 });
  }
  if (!isRecord(body)) {
    return NextResponse.json({ error: "Expected a JSON object" }, { status: 400 });
  }
  const hasEnabled = "enabled" in body;
  const hasUrl = "url" in body;
  const hasSecret = "secret" in body || "token" in body;
  const hasExpiresIn = "expiresInSeconds" in body;
  const hasRotate = "rotateKey" in body;
  if (!hasEnabled && !hasUrl && !hasSecret && !hasExpiresIn && !hasRotate) {
    return refusal(400, "invalid-request", "Provide enabled, url, secret, expiresInSeconds or rotateKey");
  }
  if (hasEnabled && typeof body.enabled !== "boolean") {
    return refusal(400, "invalid-request", "enabled must be a boolean");
  }
  if (hasUrl && typeof body.url !== "string") {
    return refusal(400, "invalid-url", "url must be a string");
  }
  const rawSecret = "secret" in body ? body.secret : body.token;
  if (hasSecret && typeof rawSecret !== "string") {
    return refusal(400, "invalid-token", "secret must be a string");
  }
  if (hasExpiresIn) {
    const value = body.expiresInSeconds;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > MAX_EXPIRES_IN_SECONDS) {
      return refusal(400, "invalid-expiry", "expiresInSeconds must be 0 or a valid number of seconds");
    }
  }
  if (hasRotate && typeof body.rotateKey !== "boolean") {
    return refusal(400, "invalid-request", "rotateKey must be a boolean");
  }

  try {
    const agentDir = webConfigAgentDir();
    const config = readWebConfig(agentDir);
    const existing = config.relay;
    let url = existing?.url ?? "";
    let secret = existing?.secret ?? "";
    let accessKey = existing?.accessKey ?? "";
    let expiresAt = existing?.expiresAt ?? 0;

    if (hasUrl) {
      const raw = (body.url as string).trim();
      if (raw) {
        const parsed = parseRelayServerUrl(raw);
        if (!parsed) return refusal(400, "invalid-url", "Relay address must be an http(s) origin");
        url = parsed;
      } else {
        url = "";
      }
    }
    if (hasSecret) {
      const raw = (rawSecret as string).trim();
      // The form leaves the field empty to keep the saved secret.
      if (raw) {
        const parsed = parseRelayToken(raw);
        if (!parsed) return refusal(400, "invalid-token", "Server secret must not contain spaces");
        secret = parsed;
      }
    }
    if (hasExpiresIn) {
      const seconds = body.expiresInSeconds as number;
      expiresAt = seconds === 0 ? 0 : Date.now() + seconds * 1000;
    }
    const rotateKey = hasRotate && body.rotateKey === true;
    if (rotateKey) accessKey = generateRelayAccessKey();

    const enabled = hasEnabled ? body.enabled === true : existing?.enabled === true;
    if (enabled) {
      if (!url) return refusal(400, "url-required", "Set the relay server address first");
      if (!secret) return refusal(400, "secret-required", "Set the relay server secret first");
      if (!resolveWebPassword(agentDir)) {
        return refusal(400, "password-required", "Set a sign-in password before turning on relay access");
      }
      if (!accessKey) accessKey = generateRelayAccessKey();
      config.relay = { enabled: true, url, secret, accessKey, expiresAt } satisfies RelayConfig;
    } else if (hasUrl && !url && !hasSecret) {
      // Clearing the address removes a disabled setup.
      delete config.relay;
    } else if (hasUrl || hasSecret || hasExpiresIn || rotateKey) {
      if (!url) return refusal(400, "url-required", "Set the relay server address first");
      if (!secret) return refusal(400, "secret-required", "Set the relay server secret first");
      if (!accessKey) accessKey = generateRelayAccessKey();
      config.relay = { enabled: false, url, secret, accessKey, expiresAt } satisfies RelayConfig;
    } else if (existing) {
      config.relay = { ...existing, enabled: false };
    } else {
      delete config.relay;
    }
    writeWebConfig(config, agentDir);
    syncRelayClient();
    return noStore(settingsResponse(agentDir));
  } catch (error) {
    return errorResponse(error);
  }
}
