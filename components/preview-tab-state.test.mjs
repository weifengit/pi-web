import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  applyPreviewProbe,
  newPreviewTab,
  parseSharedPreviewTabs,
  PREVIEW_TABS_KEY,
  PREVIEW_TABS_SHARED_KEY,
  previewPanelOpenOnRestore,
  previewTabForProject,
  readPreviewTabsForRestore,
  restorePreviewTabs,
  updateSharedPreviewTabs,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./preview-tab-state.ts");

const idA = "a".repeat(32);
const idB = "b".repeat(32);
const idC = "c".repeat(32);

function memoryStorage(initial) {
  const values = new Map(Object.entries(initial ?? {}));
  return {
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { values.set(key, String(value)); },
  };
}

const emptyShared = { tabs: [], activeCwd: null };

test("saved preview tabs come back with their URL and folder; a bad URL is dropped", () => {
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
    ],
    activeId: idA,
    open: true,
  });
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

test("an empty preview tab (waiting prompt) survives reload with its folder and active state", () => {
  const raw = JSON.stringify({
    tabs: [
      { id: idA, url: "", cwd: "/work/alpha" },
      { id: idB, url: "", cwd: null },
    ],
    activeId: idA,
    open: true,
  });
  assert.deepEqual(restorePreviewTabs(raw), {
    tabs: [{ id: idA, url: "", cwd: "/work/alpha" }],
    activeId: idA,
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

test("a restored preview tab gets the newly probed URL, or clears a dead URL back to the empty prompt", () => {
  const stale = [{ id: idA, url: "http://localhost:5173/", cwd: "/work/alpha" }];
  assert.deepEqual(
    applyPreviewProbe(stale, idA, { url: "http://localhost:6006/", loopbackOnly: null }),
    [{ id: idA, url: "http://localhost:6006/", cwd: "/work/alpha" }],
    "a live dev server updates the restored tab's address",
  );
  assert.deepEqual(
    applyPreviewProbe(stale, idA, { url: null, loopbackOnly: null }),
    [{ id: idA, url: "", cwd: "/work/alpha" }],
    "a stopped dev server clears the stale URL so the empty prompt shows",
  );
  assert.deepEqual(
    applyPreviewProbe(stale, idA, { url: null, loopbackOnly: "http://localhost:5173/" }),
    [{ id: idA, url: "http://localhost:5173/", cwd: "/work/alpha" }],
    "a loopback-only dev server keeps its address for the notice",
  );
  assert.deepEqual(applyPreviewProbe([{ id: idA, url: "", cwd: "/work/alpha" }], idA, { url: null, loopbackOnly: null }),
    [{ id: idA, url: "", cwd: "/work/alpha" }]);
});

test("a new tab after a restart restores the active project preview from browser-wide memory", () => {
  const shared = JSON.stringify({
    tabs: [
      { id: idA, url: "", cwd: "/work/alpha" },
      { id: idB, url: "http://localhost:5173/", cwd: "/work/beta" },
    ],
    activeCwd: "/work/alpha",
  });
  const local = memoryStorage({ [PREVIEW_TABS_SHARED_KEY]: shared });
  const freshSession = memoryStorage();
  assert.deepEqual(readPreviewTabsForRestore(freshSession, local), {
    tabs: [
      { id: idA, url: "", cwd: "/work/alpha" },
      { id: idB, url: "http://localhost:5173/", cwd: "/work/beta" },
    ],
    activeId: idA,
    open: true,
  });
});

test("this tab's own session previews win on reload, but a stale empty session state falls back to browser memory", () => {
  const sharedRaw = JSON.stringify({ tabs: [{ id: idA, url: "", cwd: "/work/alpha" }], activeCwd: "/work/alpha" });
  const ownRaw = JSON.stringify({ tabs: [{ id: idB, url: "", cwd: "/work/beta" }], activeId: idB, open: true });
  const local = memoryStorage({ [PREVIEW_TABS_SHARED_KEY]: sharedRaw });
  assert.deepEqual(readPreviewTabsForRestore(memoryStorage({ [PREVIEW_TABS_KEY]: ownRaw }), local), {
    tabs: [{ id: idB, url: "", cwd: "/work/beta" }],
    activeId: idB,
    open: true,
  });
  const staleEmpty = JSON.stringify({ tabs: [], activeId: null, open: false });
  assert.deepEqual(readPreviewTabsForRestore(memoryStorage({ [PREVIEW_TABS_KEY]: staleEmpty }), local), {
    tabs: [{ id: idA, url: "", cwd: "/work/alpha" }],
    activeId: idA,
    open: true,
  });
});

test("a legacy browser-wide full state still restores once after the upgrade", () => {
  const legacy = JSON.stringify({ tabs: [{ id: idA, url: "", cwd: "/work/alpha" }], activeId: idA, open: true });
  const local = memoryStorage({ [PREVIEW_TABS_KEY]: legacy });
  assert.deepEqual(readPreviewTabsForRestore(memoryStorage(), local), {
    tabs: [{ id: idA, url: "", cwd: "/work/alpha" }],
    activeId: idA,
    open: true,
  });
});

test("a chat-only tab writing its empty state never wipes another tab's saved preview", () => {
  const opened = updateSharedPreviewTabs(emptyShared, [], [{ id: idA, url: "", cwd: "/work/alpha" }], "/work/alpha");
  assert.deepEqual(opened, {
    tabs: [{ id: idA, url: "", cwd: "/work/alpha" }],
    activeCwd: "/work/alpha",
  });
  // Another tab with no preview tabs saves: previous and next are both empty.
  const untouched = updateSharedPreviewTabs(opened, [], [], undefined);
  assert.equal(untouched, opened, "the shared state object is left untouched");
  const anotherProject = updateSharedPreviewTabs(
    opened,
    [{ id: idB, url: "", cwd: "/work/beta" }],
    [],
    undefined,
  );
  assert.deepEqual(anotherProject, opened, "closing beta leaves alpha alone");
});

test("updates merge per project: additions, URL changes, closes and active project", () => {
  let shared = emptyShared;
  const alpha = { id: idA, url: "", cwd: "/work/alpha" };
  shared = updateSharedPreviewTabs(shared, [], [alpha], "/work/alpha");
  const beta = { id: idB, url: "", cwd: "/work/beta" };
  let previous = [alpha];
  let next = updateSharedPreviewTabs(shared, previous, [alpha, beta], "/work/beta");
  assert.deepEqual(next, { tabs: [alpha, beta], activeCwd: "/work/beta" });
  // A URL update on alpha from another tab merges without touching beta's active mark.
  previous = [alpha, beta];
  next = updateSharedPreviewTabs(next, previous, [ { ...alpha, url: "http://localhost:5173/" }, beta ], undefined);
  assert.deepEqual(next, {
    tabs: [{ ...alpha, url: "http://localhost:5173/" }, beta],
    activeCwd: "/work/beta",
  });
  // Closing alpha removes only alpha.
  previous = next.tabs;
  next = updateSharedPreviewTabs(next, previous, [beta], undefined);
  assert.deepEqual(next, { tabs: [beta], activeCwd: "/work/beta" });
  // Closing the active preview clears the active project.
  previous = [beta];
  next = updateSharedPreviewTabs(next, previous, [], undefined);
  assert.deepEqual(next, { tabs: [], activeCwd: null });
});

test("a missing browser-wide entry is healed from this tab's existing preview", () => {
  const alpha = { id: idA, url: "", cwd: "/work/alpha" };
  const healed = updateSharedPreviewTabs(emptyShared, [alpha], [alpha], undefined);
  assert.deepEqual(healed, { tabs: [alpha], activeCwd: null });
});

test("shared state parsing drops malformed entries and dedupes per project", () => {
  assert.deepEqual(parseSharedPreviewTabs("{"), emptyShared);
  assert.deepEqual(parseSharedPreviewTabs(JSON.stringify({
    tabs: [
      { id: idA, url: "", cwd: "/work/alpha" },
      { id: idB, url: "", cwd: "/work/alpha" },
      { id: idC, url: "javascript:alert(1)", cwd: "/work/beta" },
    ],
    activeCwd: "/work/beta",
  })), {
    tabs: [{ id: idA, url: "", cwd: "/work/alpha" }],
    activeCwd: null,
  });
});

test("an active restored preview reopens the panel even if the panel was saved hidden", () => {
  const active = { tabs: [{ id: idA, url: "", cwd: "/work/alpha" }], activeId: idA, open: false };
  assert.equal(previewPanelOpenOnRestore(active), true);
  assert.equal(previewPanelOpenOnRestore({ ...active, activeId: idB }), false);
  assert.equal(previewPanelOpenOnRestore({ ...active, activeId: null }), false);
  assert.equal(previewPanelOpenOnRestore({ ...active, open: true }), true);
});

test("the preview tab for the active project is matched by its folder", () => {
  const tabs = [
    { id: idA, url: "", cwd: "/work/alpha" },
    { id: idB, url: "http://localhost:3200/", cwd: "/work/beta" },
  ];
  assert.deepEqual(previewTabForProject(tabs, "/work/beta"), tabs[1]);
  assert.equal(previewTabForProject(tabs, "/work/other"), null);
  assert.equal(previewTabForProject(tabs, null), null);
});
