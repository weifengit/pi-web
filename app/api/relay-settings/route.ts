import { NextResponse } from "next/server";
import type { RelaySettingsResponse } from "@/lib/api-types";
import { isRecord } from "@/lib/is-record";
import { applyRelayConfig, getRelayStatus, syncRelayClient } from "@/lib/relay-client";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  parseRelayServerUrl,
  parseRelayToken,
  readWebConfig,
  resolveWebPassword,
  webConfigAgentDir,
  writeWebConfig,
  type RelayConfig,
} from "@/lib/web-config";

export const dynamic = "force-dynamic";

function noStore(data: RelaySettingsResponse): NextResponse {
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}

function refusal(status: number, reason: string, error: string): NextResponse {
  return NextResponse.json({ reason, error }, { status });
}

function settingsResponse(agentDir = webConfigAgentDir()): RelaySettingsResponse {
  const config = readWebConfig(agentDir);
  const relay = config.relay;
  const status = getRelayStatus();
  return {
    enabled: relay?.enabled === true,
    url: relay?.url ?? "",
    tokenConfigured: Boolean(relay?.token),
    passwordConfigured: Boolean(resolveWebPassword(agentDir)),
    publicUrl: relay?.enabled ? relay.url : "",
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
 * Save the relay server origin, shared secret and/or switch. Enabling requires
 * a sign-in password: whoever reaches the relay URL can run commands through
 * the agent. Changes apply at once (no restart), and an incomplete setup is
 * refused with a reason the form shows.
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
  const hasToken = "token" in body;
  if (!hasEnabled && !hasUrl && !hasToken) {
    return refusal(400, "invalid-request", "Provide enabled, url or token");
  }
  if (hasEnabled && typeof body.enabled !== "boolean") {
    return refusal(400, "invalid-request", "enabled must be a boolean");
  }
  if (hasUrl && typeof body.url !== "string") {
    return refusal(400, "invalid-url", "url must be a string");
  }
  if (hasToken && typeof body.token !== "string") {
    return refusal(400, "invalid-token", "token must be a string");
  }

  try {
    const agentDir = webConfigAgentDir();
    const config = readWebConfig(agentDir);
    const existing = config.relay;
    let url = existing?.url ?? "";
    let token = existing?.token ?? "";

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
    if (hasToken) {
      const raw = (body.token as string).trim();
      // The form leaves the field empty to keep the saved secret.
      if (raw) {
        const parsed = parseRelayToken(raw);
        if (!parsed) return refusal(400, "invalid-token", "Relay key must not contain spaces");
        token = parsed;
      }
    }

    const enabled = hasEnabled ? body.enabled === true : existing?.enabled === true;
    if (enabled) {
      if (!url) return refusal(400, "url-required", "Set the relay server address first");
      if (!token) return refusal(400, "token-required", "Set the relay access key first");
      if (!resolveWebPassword(agentDir)) {
        return refusal(400, "password-required", "Set a sign-in password before turning on relay access");
      }
    }

    if (enabled) {
      config.relay = { enabled: true, url, token } satisfies RelayConfig;
    } else if (hasUrl || hasToken) {
      // A saved edit: clearing the address removes a disabled setup; any other
      // half-filled form is refused instead of silently dropping what was typed.
      if (hasUrl && !url && !token) {
        delete config.relay;
      } else {
        if (!url) return refusal(400, "url-required", "Set the relay server address first");
        if (!token) return refusal(400, "token-required", "Set the relay access key first");
        config.relay = { enabled: false, url, token } satisfies RelayConfig;
      }
    } else if (existing) {
      config.relay = { enabled: false, url: existing.url, token: existing.token };
    } else {
      delete config.relay;
    }
    writeWebConfig(config, agentDir);
    applyRelayConfig();
    return noStore(settingsResponse(agentDir));
  } catch (error) {
    return errorResponse(error);
  }
}
