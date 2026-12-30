import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const agentDir = mkdtempSync(join(tmpdir(), "pi-web-orb-host-"));
process.env.PI_CODING_AGENT_DIR = agentDir;

const jiti = createJiti(import.meta.url, {
  alias: { "@": process.cwd() },
  interopDefault: true,
  moduleCache: false,
});
const {
  getDesktopOrbState,
  setDesktopOrbTheme,
  setDesktopOrbWebActive,
} = await jiti.import("./desktop-orb-host.ts");

test("web page presence hides the orb while any page is active", () => {
  assert.equal(getDesktopOrbState().webActive, false);
  setDesktopOrbWebActive(true, "tab-a");
  assert.equal(getDesktopOrbState().webActive, true);
  setDesktopOrbWebActive(true, "tab-b");
  setDesktopOrbWebActive(false, "tab-a");
  assert.equal(getDesktopOrbState().webActive, true, "the other Pi Web page keeps the orb hidden");
  setDesktopOrbWebActive(false, "tab-b");
  assert.equal(getDesktopOrbState().webActive, false);
});

test("the main app's resolved theme is exposed for the orb helper", () => {
  assert.equal(getDesktopOrbState().theme, undefined);
  setDesktopOrbTheme("pine");
  assert.equal(getDesktopOrbState().theme, "pine");
  setDesktopOrbTheme("mist");
  assert.equal(getDesktopOrbState().theme, "mist");
});

test("cleanup restores the previous agent directory", () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  rmSync(agentDir, { recursive: true, force: true });
});
