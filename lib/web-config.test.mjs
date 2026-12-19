import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const {
  LAN_HOSTNAME,
  getWebConfigPath,
  isLoopbackHostname,
  isNetworkReachableHostname,
  parseWebPassword,
  readWebConfig,
  resolveWebHostname,
  resolveWebPassword,
  webPasswordSource,
  writeWebConfig,
} = await jiti.import("./web-config.ts");

function tempAgentDir() {
  return mkdtempSync(join(tmpdir(), "pi-web-config-"));
}

test("a missing pi-web.json reads as no settings", () => {
  const dir = tempAgentDir();
  try {
    assert.deepEqual(readWebConfig(dir), {});
    assert.equal(resolveWebPassword(dir, {}), undefined);
    assert.equal(webPasswordSource(dir, {}), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("writes the settings as a private file and reads them back", () => {
  const dir = tempAgentDir();
  try {
    writeWebConfig({ password: "correct horse", hostname: LAN_HOSTNAME }, dir);
    const path = getWebConfigPath(dir);
    assert.equal(statSync(path).mode & 0o777, 0o600);
    assert.deepEqual(JSON.parse(readFileSync(path, "utf8")), {
      password: "correct horse",
      hostname: LAN_HOSTNAME,
    });
    assert.deepEqual(readWebConfig(dir), { password: "correct horse", hostname: LAN_HOSTNAME });
    assert.equal(webPasswordSource(dir, {}), "settings");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("PI_WEB_PASSWORD wins over the saved password", () => {
  const dir = tempAgentDir();
  try {
    writeWebConfig({ password: "saved" }, dir);
    assert.equal(resolveWebPassword(dir, { PI_WEB_PASSWORD: "env" }), "env");
    assert.equal(webPasswordSource(dir, { PI_WEB_PASSWORD: "env" }), "env");
    assert.equal(resolveWebPassword(dir, { PI_WEB_PASSWORD: "" }), "saved");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a damaged pi-web.json throws instead of silently dropping the password", () => {
  const dir = tempAgentDir();
  try {
    writeFileSync(getWebConfigPath(dir), "{ not json");
    assert.throws(() => readWebConfig(dir), SyntaxError);
    writeFileSync(getWebConfigPath(dir), JSON.stringify({ password: 42 }));
    assert.throws(() => readWebConfig(dir), /password must be a string/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("hostname comes from PI_WEB_HOSTNAME, then the saved setting, then loopback", () => {
  const dir = tempAgentDir();
  try {
    assert.deepEqual(resolveWebHostname(dir, {}), { hostname: "127.0.0.1", source: "default" });
    writeWebConfig({ hostname: LAN_HOSTNAME }, dir);
    assert.deepEqual(resolveWebHostname(dir, {}), { hostname: "0.0.0.0", source: "settings" });
    assert.deepEqual(resolveWebHostname(dir, { PI_WEB_HOSTNAME: "192.168.1.9" }), {
      hostname: "192.168.1.9",
      source: "env",
    });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a launcher-marked hostname tells settings apart from an operator's -H or environment", () => {
  const dir = tempAgentDir();
  try {
    // The launcher passed loopback from the default; the saved setting is what Settings acts on.
    const launcherDefault = { PI_WEB_HOSTNAME: "127.0.0.1", PI_WEB_HOSTNAME_SOURCE: "default" };
    assert.deepEqual(resolveWebHostname(dir, launcherDefault), { hostname: "127.0.0.1", source: "default" });
    writeWebConfig({ hostname: LAN_HOSTNAME }, dir);
    assert.deepEqual(resolveWebHostname(dir, launcherDefault), { hostname: "0.0.0.0", source: "settings" });
    // An operator-chosen bind stays an override, resolved or not.
    const operator = { PI_WEB_HOSTNAME: "192.168.1.9", PI_WEB_HOSTNAME_SOURCE: "env" };
    assert.deepEqual(resolveWebHostname(dir, operator), { hostname: "192.168.1.9", source: "env" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("loopback hostnames are not reachable from other devices", () => {
  for (const hostname of ["127.0.0.1", "localhost", "::1", "[::1]", "LOCALHOST"]) {
    assert.equal(isLoopbackHostname(hostname), true, hostname);
    assert.equal(isNetworkReachableHostname(hostname), false, hostname);
  }
  for (const hostname of ["0.0.0.0", "192.168.1.9", "::"]) {
    assert.equal(isLoopbackHostname(hostname), false, hostname);
    assert.equal(isNetworkReachableHostname(hostname), true, hostname);
  }
});

test("stored passwords must be printable and at most 512 characters", () => {
  assert.equal(parseWebPassword("secret"), "secret");
  assert.equal(parseWebPassword("  padded  "), "  padded  ");
  assert.equal(parseWebPassword(""), undefined);
  assert.equal(parseWebPassword("   "), undefined);
  assert.equal(parseWebPassword(null), undefined);
  assert.equal(parseWebPassword("line\nbreak"), undefined);
  assert.equal(parseWebPassword("x".repeat(513)), undefined);
});
