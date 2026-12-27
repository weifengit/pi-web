import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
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
  DESKTOP_ORB_ELECTRON_VERSION,
  DESKTOP_ORB_PINNED_SHA256,
  desktopOrbAssetName,
  desktopOrbBinaryRelative,
  desktopOrbDataDir,
  desktopOrbElectronReady,
  desktopOrbPlatformSupported,
  desktopOrbPreferencePath,
  loopbackDesktopOrbUrl,
  readDesktopOrbEnabled,
  writeDesktopOrbEnabled,
} = await jiti.import("./desktop-orb-runtime.ts");

test("every supported platform has a pinned checksum for its asset", () => {
  for (const [platform, arch] of [
    ["darwin", "arm64"],
    ["darwin", "x64"],
    ["win32", "x64"],
    ["win32", "arm64"],
    ["linux", "x64"],
    ["linux", "arm64"],
  ]) {
    const asset = desktopOrbAssetName(platform, arch);
    assert.ok(asset, `${platform}/${arch}`);
    assert.equal(asset, `electron-v${DESKTOP_ORB_ELECTRON_VERSION}-${platform}-${arch}.zip`);
    assert.match(DESKTOP_ORB_PINNED_SHA256[asset], /^[a-f0-9]{64}$/);
    assert.equal(desktopOrbPlatformSupported(platform, arch), true);
  }
  assert.equal(desktopOrbPlatformSupported("darwin", "ia32"), false);
  assert.equal(desktopOrbAssetName("freebsd", "x64"), null);
});

test("the binary path follows the platform's Electron layout", () => {
  assert.equal(desktopOrbBinaryRelative("darwin"), join("Electron.app", "Contents", "MacOS", "Electron"));
  assert.equal(desktopOrbBinaryRelative("win32"), "electron.exe");
  assert.equal(desktopOrbBinaryRelative("linux"), "electron");
});

test("the helper always uses loopback even when the browser came in over LAN", () => {
  assert.equal(loopbackDesktopOrbUrl("http://192.168.1.20:30141/api/desktop-orb"), "http://127.0.0.1:30141");
  assert.equal(loopbackDesktopOrbUrl("http://localhost:30141/"), "http://127.0.0.1:30141");
  assert.equal(loopbackDesktopOrbUrl("http://[::1]:4010/"), "http://127.0.0.1:4010");
  assert.throws(() => loopbackDesktopOrbUrl("file:///tmp/x"));
});

test("the data folder lives beside the other Pi Web agent state", () => {
  assert.equal(desktopOrbDataDir("/tmp/agent"), join("/tmp/agent", "pi-web-desktop-orb"));
});

test("the remembered orb choice round-trips through preference.json", () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-orb-pref-"));
  try {
    assert.equal(readDesktopOrbEnabled(dir), false);
    writeDesktopOrbEnabled(true, dir);
    assert.equal(readDesktopOrbEnabled(dir), true);
    assert.equal(desktopOrbPreferencePath(dir), join(dir, "pi-web-desktop-orb", "preference.json"));
    writeDesktopOrbEnabled(false, dir);
    assert.equal(readDesktopOrbEnabled(dir), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("an electron path override is honored without downloading", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pi-web-orb-runtime-"));
  try {
    assert.equal(await desktopOrbElectronReady(dir, {}), false);
    assert.equal(await desktopOrbElectronReady(dir, { PI_WEB_DESKTOP_ORB_ELECTRON_PATH: join(dir, "missing") }), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
