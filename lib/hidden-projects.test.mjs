import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  HIDDEN_PROJECTS_KEY,
  loadHiddenProjects,
  parseHiddenProjects,
  saveHiddenProjects,
  serializeHiddenProjects,
} = await jiti.import("./hidden-projects.ts");

test("hidden project keys parse and serialize as a deduplicated list", () => {
  assert.equal(HIDDEN_PROJECTS_KEY, "pi-web:hidden-projects");
  assert.deepEqual([...parseHiddenProjects('["/work/b","/work/a","/work/b","",null]')].sort(), ["/work/a", "/work/b"]);
  assert.deepEqual([...parseHiddenProjects("not json")], []);
  assert.equal(serializeHiddenProjects(new Set()), null);
  assert.equal(serializeHiddenProjects(new Set(["/work/b", "/work/a"])), '["/work/a","/work/b"]');
});

test("hidden projects load from and save to browser storage", () => {
  const map = new Map();
  globalThis.window = { localStorage: { getItem: (key) => map.get(key) ?? null, setItem: (key, value) => map.set(key, value), removeItem: (key) => map.delete(key) } };
  try {
    saveHiddenProjects(new Set(["/work/alpha"]));
    assert.deepEqual([...loadHiddenProjects()], ["/work/alpha"]);
    saveHiddenProjects(new Set());
    assert.equal(map.has(HIDDEN_PROJECTS_KEY), false);
    assert.deepEqual([...loadHiddenProjects()], []);
  } finally {
    delete globalThis.window;
  }
});
