import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after } from "node:test";
import { createJiti } from "jiti";

const root = await mkdtemp(join(tmpdir(), "pi-web-skills-park-"));
const agentDir = join(root, "agent");
const home = join(root, "home");
const project = join(root, "project");
const agentsRoot = join(home, ".agents", "skills");
const dshRoot = join(home, ".dsh", "skills");
await mkdir(home, { recursive: true });
await mkdir(project, { recursive: true });
await mkdir(agentDir, { recursive: true });
// pi loads ~/.dsh/skills only because settings points at it, as in the real setup.
await writeFile(join(agentDir, "settings.json"), JSON.stringify({ skills: [dshRoot] }));
const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
const previousHome = process.env.HOME;
process.env.PI_CODING_AGENT_DIR = agentDir;
process.env.HOME = home;

const jiti = createJiti(import.meta.url, { alias: { "@": process.cwd() }, moduleCache: false });
const { allowFileRoot } = await jiti.import("../../../../lib/file-access.ts");
allowFileRoot(project);
const skillsRoute = await jiti.import("./route.ts");
const contentRoute = await jiti.import("./content/route.ts");
const { parkLocationOf, sharedSkillRoots } = await jiti.import("../../../../lib/skill-park.ts");

after(async () => {
  if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
  else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  await rm(root, { recursive: true, force: true });
});

async function writeSkill(dir, name, frontmatter = "") {
  const filePath = join(dir, name, "SKILL.md");
  await mkdir(join(dir, name), { recursive: true });
  await writeFile(filePath, `---\nname: ${name}\ndescription: ${name} skill\n${frontmatter}---\n\n# ${name}\n`);
  return filePath;
}

function getSkills() {
  return skillsRoute.GET(new Request(`http://localhost/api/skills?cwd=${encodeURIComponent(project)}`));
}

function patchSkills(body) {
  return skillsRoute.PATCH(new Request("http://localhost/api/skills", {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ cwd: project, ...body }),
  }));
}

function getContent(filePath) {
  return contentRoute.GET(new Request(
    `http://localhost/api/skills/content?cwd=${encodeURIComponent(project)}&filePath=${encodeURIComponent(filePath)}`,
  ));
}

test("shared roots are the two global folders assemble's 技能广场 also reads", () => {
  assert.deepEqual(sharedSkillRoots(home), [agentsRoot, dshRoot]);
  assert.equal(parkLocationOf(join(agentsRoot, "weather", "SKILL.md"))?.parkable, true);
  assert.equal(parkLocationOf(join(agentsRoot, "weather", "nested", "SKILL.md"))?.parkable, false);
});

test("a skill in a shared root switches off by moving to the sibling -off folder and stays listable", async () => {
  const weather = await writeSkill(agentsRoot, "weather");
  const ppt = await writeSkill(dshRoot, "ppt-one");
  const before = await (await getSkills()).json();
  const weatherBefore = before.skills.find((skill) => skill.name === "weather");
  assert.equal(weatherBefore.disableModelInvocation, false);
  assert.equal(weatherBefore.parked, undefined);

  const off = await patchSkills({ filePath: weather, disableModelInvocation: true });
  assert.equal(off.status, 200);
  const offBody = await off.json();
  const parkedFile = join(`${agentsRoot}-off`, "weather", "SKILL.md");
  assert.deepEqual(offBody, {
    success: true,
    newFilePath: parkedFile,
    baseDir: join(`${agentsRoot}-off`, "weather"),
    parked: true,
  });
  assert.equal(await readFile(weather, "utf8").catch(() => null), null);
  assert.match(await readFile(parkedFile, "utf8"), /# weather/);

  const listed = await (await getSkills()).json();
  const weatherAfter = listed.skills.find((skill) => skill.name === "weather");
  assert.equal(weatherAfter.disableModelInvocation, true);
  assert.equal(weatherAfter.parked, true);
  assert.equal(weatherAfter.filePath, parkedFile);
  assert.equal(listed.skills.find((skill) => skill.name === "ppt-one").filePath, ppt);

  // A parked skill still opens in the detail pane.
  const content = await getContent(parkedFile);
  assert.equal(content.status, 200);
  assert.match((await content.json()).content, /# weather/);

  // Switching back on moves the entry into the live folder and clears any hero flag.
  const on = await patchSkills({ filePath: parkedFile, disableModelInvocation: false });
  assert.equal(on.status, 200);
  assert.deepEqual(await on.json(), {
    success: true,
    newFilePath: weather,
    baseDir: join(agentsRoot, "weather"),
    parked: false,
  });
  assert.match(await readFile(weather, "utf8"), /# weather/);
});

test("a mixed targets request switches presets and categories in one call", async () => {
  const report = await writeSkill(dshRoot, "planners-report-kit");
  const video = await writeSkill(agentsRoot, "video-craft");
  const listed = await (await getSkills()).json();
  const live = (name) => listed.skills.find((skill) => skill.name === name);
  const weather = live("weather");
  const ppt = live("ppt-one");
  const reportSkill = live("planners-report-kit");
  const videoSkill = live("video-craft");

  // Minimal: everything off except essential; send a mixed batch by hand.
  const response = await patchSkills({
    targets: [
      { filePath: weather.filePath, disableModelInvocation: true },
      { filePath: ppt.filePath, disableModelInvocation: true },
      { filePath: reportSkill.filePath, disableModelInvocation: true },
      { filePath: videoSkill.filePath, disableModelInvocation: true },
    ],
  });
  assert.equal(response.status, 200);
  const { results } = await response.json();
  assert.equal(results.length, 4);
  assert.ok(results.every((result) => !result.error));
  assert.ok(results.every((result) => result.parked === true && result.newFilePath?.includes("-off")));
  assert.match(await readFile(join(`${dshRoot}-off`, "planners-report-kit", "SKILL.md"), "utf8"), /# planners-report-kit/);
  assert.ok(await readFile(video, "utf8").catch(() => null) === null);
  assert.ok(await readFile(report, "utf8").catch(() => null) === null);

  const after = await (await getSkills()).json();
  for (const name of ["weather", "ppt-one", "planners-report-kit", "video-craft"]) {
    const skill = after.skills.find((entry) => entry.name === name);
    assert.equal(skill.parked, true, name);
    assert.equal(skill.disableModelInvocation, true, name);
  }
});

test("a target already in its state is left untouched and bad targets are refused", async () => {
  const listed = await (await getSkills()).json();
  const parked = listed.skills.find((skill) => skill.name === "weather");
  assert.equal(parked.parked, true);

  const noop = await patchSkills({ targets: [{ filePath: parked.filePath, disableModelInvocation: true }] });
  assert.equal(noop.status, 200);
  assert.deepEqual(await noop.json(), { results: [{ filePath: parked.filePath }] });

  const bad = await patchSkills({ targets: [{ filePath: parked.filePath, disableModelInvocation: "yes" }] });
  assert.equal(bad.status, 400);
  const missing = await patchSkills({ targets: [{ filePath: join(root, "nope", "SKILL.md"), disableModelInvocation: false }] });
  assert.deepEqual((await missing.json()).results[0].error, "Skill not found");
});

test("a live skill whose parked name already exists is refused with a conflict", async () => {
  const live = await writeSkill(agentsRoot, "clash");
  const archived = await writeSkill(`${agentsRoot}-off`, "clash");
  assert.ok(archived);
  const response = await patchSkills({ filePath: live, disableModelInvocation: true });
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, "conflict");
  assert.match(body.error, /already/);
  // The live copy stays where it was.
  assert.match(await readFile(live, "utf8"), /# clash/);

  // A resurrected archive copy in -off is never listed as a skill.
  await writeSkill(`${agentsRoot}-off`, "clash.resurrected-1700000000");
  const listed = await (await getSkills()).json();
  assert.equal(listed.skills.some((skill) => skill.name.startsWith("clash.resurrected")), false);
});

test("a nested bundle folder without its own SKILL.md parks and returns as one unit", async () => {
  const bundleDir = join(agentsRoot, "nested-suite");
  await mkdir(join(bundleDir, "child-one"), { recursive: true });
  await mkdir(join(bundleDir, "child-two"), { recursive: true });
  await writeFile(join(bundleDir, "child-one", "SKILL.md"), "---\nname: child-one\ndescription: one\n---\n");
  await writeFile(join(bundleDir, "child-two", "SKILL.md"), "---\nname: child-two\ndescription: two\n---\n");

  const before = await (await getSkills()).json();
  const one = before.skills.find((skill) => skill.name === "child-one");
  const two = before.skills.find((skill) => skill.name === "child-two");
  assert.equal(one.package.kind, "bundle");
  assert.equal(one.package.atomic, true);
  assert.equal(one.package.id, two.package.id);
  assert.deepEqual(one.package.contents.sort(), ["child-one", "child-two"]);

  // Switching one member parks the whole folder; the sibling moves with it.
  const off = await patchSkills({ filePath: one.filePath, disableModelInvocation: true });
  assert.equal(off.status, 200);
  const offBody = await off.json();
  assert.equal(offBody.parked, true);
  assert.equal(offBody.newFilePath, join(`${agentsRoot}-off`, "nested-suite", "child-one", "SKILL.md"));
  const parked = await (await getSkills()).json();
  for (const name of ["child-one", "child-two"]) {
    const skill = parked.skills.find((entry) => entry.name === name);
    assert.equal(skill.parked, true, name);
    assert.equal(skill.filePath, join(`${agentsRoot}-off`, "nested-suite", name, "SKILL.md"), name);
  }

  // Switching the other parked member back returns the whole folder.
  const siblingParked = parked.skills.find((entry) => entry.name === "child-two");
  const on = await patchSkills({ filePath: siblingParked.filePath, disableModelInvocation: false });
  assert.equal(on.status, 200);
  const onBody = await on.json();
  assert.equal(onBody.parked, false);
  assert.equal(onBody.newFilePath, join(agentsRoot, "nested-suite", "child-two", "SKILL.md"));
  const live = await (await getSkills()).json();
  for (const name of ["child-one", "child-two"]) {
    const skill = live.skills.find((entry) => entry.name === name);
    assert.equal(skill.parked, undefined, name);
    assert.equal(skill.disableModelInvocation, false, name);
    assert.equal(skill.filePath, join(agentsRoot, "nested-suite", name, "SKILL.md"), name);
  }
});

test("a real skill change reloads live sessions; a no-op does not", async (t) => {
  const calls = [];
  const previous = globalThis.__piSessions;
  globalThis.__piSessions = new Map([
    ["idle", {
      isAlive: () => true,
      requestReloadWhenIdle: async () => { calls.push("idle"); },
    }],
    ["dead", {
      isAlive: () => false,
      requestReloadWhenIdle: async () => { calls.push("dead"); },
    }],
  ]);
  t.after(() => { globalThis.__piSessions = previous; });

  const listed = await (await getSkills()).json();
  const weather = listed.skills.find((skill) => skill.name === "weather");
  assert.equal(weather.parked, true);
  // Already parked: the switch changes nothing on disk, so no session reloads.
  const noop = await patchSkills({ targets: [{ filePath: weather.filePath, disableModelInvocation: true }] });
  assert.equal(noop.status, 200);
  assert.deepEqual(calls, []);

  // Unparking a skill writes/moves it: the live idle session reloads at once.
  const on = await patchSkills({ filePath: weather.filePath, disableModelInvocation: false });
  assert.equal(on.status, 200);
  assert.deepEqual(calls, ["idle"]);
});

test("existing frontmatter switches outside the shared roots still edit the skill file", async () => {
  const privateSkill = await writeSkill(join(agentDir, "skills"), "private-one");
  const response = await patchSkills({ filePath: privateSkill, disableModelInvocation: true });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { success: true });
  assert.match(await readFile(privateSkill, "utf8"), /disable-model-invocation: true/);
});
