import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { stripTypeScriptTypes } from "node:module";
import test from "node:test";
import vm from "node:vm";
import { createJiti } from "jiti";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const start = source.indexOf("  // A project preview follows the open project:");
const end = source.indexOf("  useEffect(() => {\n    if (!terminalsRestored) return;", start);
assert.ok(start !== -1 && end > start);
const effect = stripTypeScriptTypes(source.slice(start, end));

const { previewTabForProject } = await createJiti(import.meta.url, { tsconfigPaths: true })
  .import("./preview-tab-state.ts");

const ctrl = { id: "c".repeat(32), url: "http://localhost:3100/", cwd: "/work/ctrl-zone" };
const assemble = { id: "a".repeat(32), url: "http://localhost:3200/", cwd: "/work/assemble" };

test("clicking another project's preview tab sticks instead of snapping back to the open project", () => {
  const followRef = { current: null };
  const context = vm.createContext({
    previewTabsRestored: true,
    rightPanelOpen: true,
    activeCwd: assemble.cwd,
    previewTabs: [ctrl, assemble],
    activeFileTabId: assemble.id,
    previewTabForProject,
    previewFollowCwdRef: followRef,
    setActiveFileTabId(value) { context.activeFileTabId = value; },
    useRef: () => followRef,
    useEffect(callback) { callback(); },
  });
  const run = () => vm.runInContext(`{ ${effect} }`, context);

  run();
  assert.equal(context.activeFileTabId, assemble.id, "the open project's preview stays selected");

  // The user clicks the Ctrl-Zone tab while the chat is on assemble.
  context.activeFileTabId = ctrl.id;
  run();
  assert.equal(context.activeFileTabId, ctrl.id, "a clicked preview tab is not overridden by the follow-project rule");
});

test("switching projects selects that project's preview tab", () => {
  const followRef = { current: null };
  const context = vm.createContext({
    previewTabsRestored: true,
    rightPanelOpen: true,
    activeCwd: ctrl.cwd,
    previewTabs: [ctrl, assemble],
    activeFileTabId: assemble.id,
    previewTabForProject,
    previewFollowCwdRef: followRef,
    setActiveFileTabId(value) { context.activeFileTabId = value; },
    useRef: () => followRef,
    useEffect(callback) { callback(); },
  });
  const run = () => vm.runInContext(`{ ${effect} }`, context);

  run();
  assert.equal(context.activeFileTabId, ctrl.id, "the new project's preview replaces the other project's preview");
});
