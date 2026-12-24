import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const originalPassword = process.env.PI_WEB_PASSWORD;
const originalHostname = process.env.PI_WEB_HOSTNAME;
const originalHostnameSource = process.env.PI_WEB_HOSTNAME_SOURCE;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, PUT } = await jiti.import("./route.ts");

let agentDir;

before(() => {
  agentDir = mkdtempSync(join(tmpdir(), "pi-web-settings-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  delete process.env.PI_WEB_PASSWORD;
  delete process.env.PI_WEB_HOSTNAME;
  delete process.env.PI_WEB_HOSTNAME_SOURCE;
});

beforeEach(() => {
  delete process.env.PI_WEB_PASSWORD;
  delete process.env.PI_WEB_HOSTNAME;
  delete process.env.PI_WEB_HOSTNAME_SOURCE;
  const configPath = join(agentDir, "pi-web.json");
  if (existsSync(configPath)) unlinkSync(configPath);
});

after(() => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  if (originalPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = originalPassword;
  if (originalHostname === undefined) delete process.env.PI_WEB_HOSTNAME;
  else process.env.PI_WEB_HOSTNAME = originalHostname;
  if (originalHostnameSource === undefined) delete process.env.PI_WEB_HOSTNAME_SOURCE;
  else process.env.PI_WEB_HOSTNAME_SOURCE = originalHostnameSource;
  rmSync(agentDir, { recursive: true, force: true });
});

function request(method, body, headers = {}) {
  return new NextRequest("http://localhost/api/web-settings", {
    method,
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      "Sec-Fetch-Site": "same-origin",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function settingsBody(data) {
  return { password: data.password, lanAccess: data.lanAccess };
}

test("starts with no password and loopback-only LAN access", async () => {
  const response = await GET(request("GET"));
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.deepEqual(settingsBody(data), {
    password: { configured: false, source: null },
    lanAccess: { enabled: false, source: "default" },
  });
  // Addresses other devices can open carry the request's scheme and no loopback.
  assert.ok(Array.isArray(data.addresses));
  for (const entry of data.addresses) {
    assert.ok(entry.url.startsWith("http://"));
    assert.notEqual(entry.address, "127.0.0.1");
    assert.equal(entry.url, `http://${entry.address}`);
    assert.ok(["lan", "easytier", "vpn", "other"].includes(entry.kind));
  }
});

test("saves a password into the private settings file and reports it", async () => {
  let response = await PUT(request("PUT", { password: "open sesame" }));
  assert.equal(response.status, 200);
  assert.deepEqual(settingsBody(await response.json()), {
    password: { configured: true, source: "settings" },
    lanAccess: { enabled: false, source: "default" },
  });

  const path = join(agentDir, "pi-web.json");
  assert.equal(statSync(path).mode & 0o777, 0o600);
  assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), { password: "open sesame" });

  response = await GET(request("GET"));
  assert.deepEqual((await response.json()).password, { configured: true, source: "settings" });
});

test("LAN access needs a password, and removing the password needs LAN access off", async () => {
  let response = await PUT(request("PUT", { lanAccess: true }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).reason, "password-required");

  await PUT(request("PUT", { password: "open sesame" }));
  response = await PUT(request("PUT", { lanAccess: true }));
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).lanAccess, { enabled: true, source: "settings" });

  response = await PUT(request("PUT", { password: "" }));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).reason, "lan-access-enabled");

  response = await PUT(request("PUT", { lanAccess: false }));
  assert.equal(response.status, 200);
  response = await PUT(request("PUT", { password: null }));
  assert.equal(response.status, 200);
  assert.deepEqual(settingsBody(await response.json()), {
    password: { configured: false, source: null },
    lanAccess: { enabled: false, source: "default" },
  });
});

test("environment variables win over the settings and refuse a conflicting save", async () => {
  process.env.PI_WEB_PASSWORD = "from-env";
  process.env.PI_WEB_HOSTNAME = "192.168.1.9";

  let response = await GET(request("GET"));
  assert.deepEqual(settingsBody(await response.json()), {
    password: { configured: true, source: "env" },
    lanAccess: { enabled: true, source: "env" },
  });

  response = await PUT(request("PUT", { password: "saved" }));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).reason, "password-from-environment");

  response = await PUT(request("PUT", { lanAccess: true }));
  assert.equal(response.status, 409);
  assert.equal((await response.json()).reason, "lan-access-from-environment");
});

test("refuses untrusted origins and invalid passwords", async () => {
  let response = await PUT(request("PUT", { password: "open sesame" }, {
    Origin: "http://evil.example",
    "Sec-Fetch-Site": "cross-site",
  }));
  assert.equal(response.status, 403);

  response = await PUT(request("PUT", { password: "bad\npassword" }));
  assert.equal(response.status, 400);
  assert.equal((await response.json()).reason, "password-invalid");

  response = await PUT(request("PUT", {}));
  assert.equal(response.status, 400);
});
