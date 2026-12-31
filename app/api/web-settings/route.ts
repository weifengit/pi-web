import { NextResponse } from "next/server";
import type { WebSettingsResponse } from "@/lib/api-types";
import { isRecord } from "@/lib/is-record";
import { lanAddressUrls } from "@/lib/lan-addresses";
import { hasJsonContentType, isApiRequestAllowed } from "@/lib/request-security";
import {
  LAN_HOSTNAME,
  LOOPBACK_HOSTNAME,
  isNetworkReachableHostname,
  parseWebPassword,
  readWebConfig,
  resolveWebHostname,
  webConfigAgentDir,
  webPasswordSource,
  writeWebConfig,
} from "@/lib/web-config";

export const dynamic = "force-dynamic";

function noStore(data: WebSettingsResponse): NextResponse {
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}

function refusal(status: number, reason: string, error: string): NextResponse {
  return NextResponse.json({ reason, error }, { status });
}

function webSettings(requestUrl: URL, agentDir = webConfigAgentDir()): WebSettingsResponse {
  const passwordSource = webPasswordSource(agentDir);
  const hostname = resolveWebHostname(agentDir);
  return {
    password: { configured: passwordSource !== null, source: passwordSource },
    lanAccess: { enabled: isNetworkReachableHostname(hostname.hostname), source: hostname.source },
    addresses: lanAddressUrls(requestUrl),
  };
}

function errorResponse(error: unknown): NextResponse {
  const message = error instanceof SyntaxError ? "Invalid JSON in pi-web.json"
    : error instanceof Error ? error.message : String(error);
  return NextResponse.json({ error: message }, { status: 500 });
}

export async function GET(request: Request) {
  try {
    return noStore(webSettings(new URL(request.url)));
  } catch (error) {
    return errorResponse(error);
  }
}

/**
 * Save the sign-in password and/or the launcher's LAN access. The password takes
 * effect for the next request; the hostname is read by the `pi-web` launcher, so
 * binding it waits for a restart. LAN access needs a password: Pi Web runs
 * commands and reads files for whoever reaches it.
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
  const hasPassword = "password" in body;
  const hasLanAccess = "lanAccess" in body;
  if (!hasPassword && !hasLanAccess) {
    return refusal(400, "invalid-request", "Provide a password or lanAccess");
  }

  try {
    const agentDir = webConfigAgentDir();
    const config = readWebConfig(agentDir);
    const passwordSource = webPasswordSource(agentDir);
    const hostnameState = resolveWebHostname(agentDir);

    if (hasPassword) {
      if (passwordSource === "env") {
        return refusal(409, "password-from-environment", "PI_WEB_PASSWORD sets the password");
      }
      if (body.password === null || body.password === "") {
        delete config.password;
      } else {
        const password = parseWebPassword(body.password);
        if (password === undefined) {
          return refusal(400, "password-invalid", "Password must be 1 to 512 characters without control characters");
        }
        config.password = password;
      }
    }

    if (hasLanAccess) {
      if (typeof body.lanAccess !== "boolean") {
        return refusal(400, "invalid-request", "lanAccess must be a boolean");
      }
      if (hostnameState.source === "env") {
        return refusal(409, "lan-access-from-environment", "PI_WEB_HOSTNAME sets the bind hostname");
      }
      if (body.lanAccess) config.hostname = LAN_HOSTNAME;
      else delete config.hostname;
    }

    const passwordConfigured = passwordSource === "env" || Boolean(config.password);
    const effectiveHostname = hostnameState.source === "env"
      ? hostnameState.hostname
      : config.hostname ?? LOOPBACK_HOSTNAME;
    const relayEnabled = config.relay?.enabled === true;
    if ((isNetworkReachableHostname(effectiveHostname) || relayEnabled) && !passwordConfigured) {
      if (hasLanAccess && body.lanAccess === true) {
        return refusal(400, "password-required", "Set a sign-in password before allowing access from other devices");
      }
      return refusal(
        409,
        isNetworkReachableHostname(effectiveHostname) ? "lan-access-enabled" : "relay-enabled",
        isNetworkReachableHostname(effectiveHostname)
          ? "Turn off LAN access before removing the password"
          : "Turn off relay access before removing the password",
      );
    }

    if (hasPassword || hasLanAccess) writeWebConfig(config, agentDir);
    return noStore(webSettings(new URL(request.url), agentDir));
  } catch (error) {
    return errorResponse(error);
  }
}
