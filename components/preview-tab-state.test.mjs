import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const { newPreviewTab, PREVIEW_TABS_KEY, restorePreviewTabs } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./preview-tab-state.ts");

const idA = "a".repeat(32);
const idB = "b".repeat(32);

test("saved preview tabs come back with their URL and folder; a bad URL waits without one", () => {
  const raw = JSON.stringify({
    tabs: [
      { id: idA, url: "http://localhost:5173/", cwd: "/work/alpha" },
      { id: idB, url: "javascript:alert(1)", cwd: "/work/beta" },
      { id: "not-an-id", url: "http://localhost:3000/", cwd: "/work/alpha" },
      { id: idA, url: "http://localhost:9999/", cwd: "/work/alpha" },
    ],
    activeId: idA,
    open: true,
  });
  assert.deepEqual(restorePreviewTabs(raw), {
    tabs: [
      { id: idA, url: "http://localhost:5173/", cwd: "/work/alpha" },
      { id: idB, url: "", cwd: "/work/beta" },
    ],
    activeId: idA,
    open: true,
  });
  assert.equal(restorePreviewTabs(raw).tabs[1].url, "");
  assert.equal(PREVIEW_TABS_KEY, "pi-web:preview-tabs");
});

test("a broken saved state opens no ghost tab", () => {
  assert.deepEqual(restorePreviewTabs("{"), { tabs: [], activeId: null, open: false });
  assert.deepEqual(restorePreviewTabs(JSON.stringify({ tabs: [{ id: idA, url: "http://localhost:5173/" }], activeId: idB, open: true })), {
    tabs: [{ id: idA, url: "http://localhost:5173/", cwd: null }],
    activeId: null,
    open: true,
  });
});

test("a new preview tab has a random hex id and keeps its folder", () => {
  const tab = newPreviewTab("/work/alpha");
  assert.match(tab.id, /^[a-f0-9]{32}$/);
  assert.equal(tab.url, "");
  assert.equal(tab.cwd, "/work/alpha");
  assert.notEqual(newPreviewTab("/work/alpha").id, tab.id);
});
