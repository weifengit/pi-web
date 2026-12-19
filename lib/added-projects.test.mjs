import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { ADDED_PROJECTS_KEY, addAddedProject, parseAddedProjects, removeAddedProject } = await jiti.import("./added-projects.ts");

test("saved added projects come back, dropping broken entries and duplicates", () => {
  const raw = JSON.stringify([
    { cwd: "/work/alpha", root: "/work/alpha", key: "key:alpha", name: "alpha" },
    { cwd: "/work/beta", root: "/work/beta", key: "key:beta" },
    { cwd: "/work/alpha/", root: "/work/alpha", key: "key:alpha", name: "duplicate" },
    { cwd: "", root: "/work/x", key: "key:x" },
    null,
  ]);
  assert.deepEqual(parseAddedProjects(raw), [
    { cwd: "/work/alpha", root: "/work/alpha", key: "key:alpha", name: "alpha" },
    { cwd: "/work/beta", root: "/work/beta", key: "key:beta", name: "beta" },
  ]);
  assert.deepEqual(parseAddedProjects("{"), []);
  assert.equal(ADDED_PROJECTS_KEY, "pi-web:added-projects");
});

test("adding replaces the same project; removing drops it", () => {
  const one = addAddedProject([], { cwd: "/work/alpha/sub", root: "/work/alpha", key: "key:alpha" });
  assert.deepEqual(one, [{ cwd: "/work/alpha/sub", root: "/work/alpha", key: "key:alpha", name: "alpha" }]);
  const two = addAddedProject(one, { cwd: "/work/alpha", root: "/work/alpha", key: "key:alpha" });
  assert.deepEqual(two, [{ cwd: "/work/alpha", root: "/work/alpha", key: "key:alpha", name: "alpha" }]);
  const withBeta = addAddedProject(two, { cwd: "/work/beta", root: "/work/beta", key: "key:beta" });
  assert.deepEqual(removeAddedProject(withBeta, "key:alpha").map((entry) => entry.key), ["key:beta"]);
});
