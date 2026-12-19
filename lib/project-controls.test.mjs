import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { isProjectSession, listProjects, projectHistory, projectSwitchTarget, sessionModifiedTime } = await jiti.import("./project-controls.ts");

const sessions = [
  { id: "a-old", cwd: "/work/alpha", projectRoot: "/work/alpha", projectKey: "/work/alpha", modified: "2026-01-01T00:00:00.000Z", firstMessage: "old" },
  { id: "a-new", cwd: "/work/alpha", projectRoot: "/work/alpha", projectKey: "/work/alpha", modified: "2026-03-01T00:00:00.000Z", firstMessage: "new" },
  { id: "b-only", cwd: "/work/beta", projectRoot: "/work/beta", projectKey: "/work/beta", modified: "2026-02-01T00:00:00.000Z", firstMessage: "beta" },
  { id: "a-side", cwd: "/work/alpha", projectRoot: "/work/alpha", projectKey: "/work/alpha", modified: "2026-04-01T00:00:00.000Z", relation: { kind: "side", parentSessionId: "a-new" } },
  { id: "a-sub", cwd: "/work/alpha", projectRoot: "/work/alpha", projectKey: "/work/alpha", modified: "2026-05-01T00:00:00.000Z", relation: { kind: "subagent", parentSessionId: "a-new", profile: "scout", description: "x", status: "idle" } },
  { id: "a-fork", cwd: "/work/alpha", projectRoot: "/work/alpha", projectKey: "/work/alpha", modified: "2026-02-15T00:00:00.000Z", relation: { kind: "fork", originSessionId: "a-new" } },
];

test("side chats and subagents stay out of the project's history and switch targets", () => {
  assert.equal(isProjectSession(sessions[0]), true);
  assert.equal(isProjectSession(sessions[3]), false);
  assert.equal(isProjectSession(sessions[4]), false);
  assert.equal(isProjectSession(sessions[5]), true);
  assert.deepEqual(projectHistory(sessions, "/work/alpha").map((session) => session.id), ["a-new", "a-fork", "a-old"]);
  assert.deepEqual(projectHistory(sessions, "/work/missing"), []);
});

test("projects list every top-level session's project, newest activity first", () => {
  const projects = listProjects(sessions, new Set(["a-old", "a-side"]));
  assert.deepEqual(projects.map((project) => [project.key, project.name, project.latest]), [
    ["/work/alpha", "alpha", Date.parse("2026-03-01T00:00:00.000Z")],
    ["/work/beta", "beta", Date.parse("2026-02-01T00:00:00.000Z")],
  ]);
  const alpha = projects[0];
  assert.deepEqual(alpha.sessions.map((session) => session.id), ["a-new", "a-fork", "a-old"]);
  assert.equal(alpha.running, 1);
  assert.equal(alpha.root, "/work/alpha");
  assert.equal(projectSwitchTarget(alpha)?.id, "a-new");
  assert.equal(projectSwitchTarget({ ...alpha, sessions: [], latest: 0, running: 0 }), null);
});

test("a session's modified stamp is read as milliseconds from a string or number", () => {
  assert.equal(sessionModifiedTime({ modified: "2026-01-02T00:00:00.000Z" }), Date.parse("2026-01-02T00:00:00.000Z"));
  assert.equal(sessionModifiedTime({ modified: 123 }), 123);
  assert.equal(sessionModifiedTime({ modified: "not a date" }), 0);
});

test("added folders appear after session projects unless sessions already name them", async () => {
  const { mergeProjects } = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./project-controls.ts");
  const projects = listProjects(sessions, new Set());
  const added = [
    { cwd: "/work/gamma/sub", root: "/work/gamma", key: "/work/gamma", name: "gamma" },
    { cwd: "/work/beta", root: "/work/beta", key: "/work/beta", name: "beta" },
    { cwd: "/work/alpha", root: "/work/alpha", key: "/work/alpha", name: "alpha" },
    { cwd: "/work/gone", root: "/work/gone", key: "/work/gone", name: "gone", missing: true },
  ];
  const merged = mergeProjects(projects, added);
  assert.deepEqual(merged.map((project) => project.key), ["/work/alpha", "/work/beta", "/work/gamma", "/work/gone"]);
  assert.equal(merged[0].added, undefined);
  assert.deepEqual(merged[2], { key: "/work/gamma", root: "/work/gamma", name: "gamma", sessions: [], running: 0, latest: 0, added: true });
  assert.equal(merged[3].missing, true);
});
