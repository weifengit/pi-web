import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before, beforeEach } from "node:test";
import { createJiti } from "jiti";
import { NextRequest } from "next/server.js";

const originalAgentDir = process.env.PI_CODING_AGENT_DIR;
const originalPassword = process.env.PI_WEB_PASSWORD;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const { GET, PUT } = await jiti.import("./route.ts");

let agentDir;

before(() => {
  agentDir = mkdtempSync(join(tmpdir(), "pi-web-relay-settings-"));
  process.env.PI_CODING_AGENT_DIR = agentDir;
  delete process.env.PI_WEB_PASSWORD;
});

beforeEach(() => {
  delete process.env.PI_WEB_PASSWORD;
  const configPath = join(agentDir, "pi-web.json");
  if (existsSync(configPath)) unlinkSync(configPath);
});

after(() => {
  if (originalAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = originalAgentDir;
  if (originalPassword === undefined) delete process.env.PI_WEB_PASSWORD;
  else process.env.PI_WEB_PASSWORD = originalPassword;
  rmSync(agentDir, { recursive: true, force: true });
});

function request(method, body) {
  return new NextRequest("http://localhost/api/relay-settings", {
    method,
    headers: {
      Host: "localhost",
      Origin: "http://localhost",
      "Sec-Fetch-Site": "same-origin",
      ...(body === undefined ? {} : { "Content-Type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

test("relay settings start unconfigured and refuse enabling without a password", async () => {
  const initial = await (await GET(request("GET"))).json();
  assert.equal(initial.enabled, false);
  assert.equal(initial.secretConfigured, false);
  assert.equal(initial.accessKey, "");
  assert.equal(initial.expiresAt, 0);

  const refused = await PUT(request("PUT", {
    enabled: true,
    url: "https://relay.example.com",
    secret: "fixed-secret",
  }));
  assert.equal(refused.status, 400);
  assert.equal((await refused.json()).reason, "password-required");
});

test("relay settings keep the server secret and rotate or expire the browser key locally", async () => {
  const savedResponse = await PUT(request("PUT", {
    url: "https://relay.example.com/",
    secret: "fixed-secret",
  }));
  assert.equal(savedResponse.status, 200);
  const saved = await savedResponse.json();
  assert.equal(saved.enabled, false);
  assert.equal(saved.url, "https://relay.example.com");
  assert.equal(saved.secretConfigured, true);
  assert.match(saved.accessKey, /^[A-Za-z0-9_-]{8,}$/);
  assert.equal(saved.expiresAt, 0);

  // The secret is never returned, and saving the address alone keeps it.
  const kept = await (await PUT(request("PUT", { url: "http://127.0.0.1:8787" }))).json();
  assert.equal(kept.url, "http://127.0.0.1:8787");
  assert.equal(kept.accessKey, saved.accessKey);

  const rotated = await (await PUT(request("PUT", { rotateKey: true }))).json();
  assert.notEqual(rotated.accessKey, saved.accessKey);
  assert.equal(rotated.secretConfigured, true);

  const before = Date.now();
  const expiring = await (await PUT(request("PUT", { expiresInSeconds: 3600 }))).json();
  assert.ok(expiring.expiresAt >= before + 3599 * 1000);
  assert.ok(expiring.expiresAt <= Date.now() + 3601 * 1000);
  assert.equal(expiring.accessKey, rotated.accessKey);

  const forever = await (await PUT(request("PUT", { expiresInSeconds: 0 }))).json();
  assert.equal(forever.expiresAt, 0);

  const invalid = await PUT(request("PUT", { expiresInSeconds: -1 }));
  assert.equal(invalid.status, 400);
  assert.equal((await invalid.json()).reason, "invalid-expiry");
});
