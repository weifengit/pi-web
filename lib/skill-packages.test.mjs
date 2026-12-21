import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { annotateSkillPackages } = await jiti.import("./skill-packages.ts");

const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-skill-packages-")));
const previousHome = process.env.HOME;
const home = path.join(base, "home");
const agentDir = path.join(base, "agent");
const cwd = path.join(base, "project");
const dshRoot = path.join(home, ".dsh", "skills");
const agentsRoot = path.join(home, ".agents", "skills");
fs.mkdirSync(home, { recursive: true });
process.env.HOME = home;

function writeSkill(dir, name, body = "") {
  const entry = path.join(dir, name);
  fs.mkdirSync(entry, { recursive: true });
  const filePath = path.join(entry, "SKILL.md");
  fs.writeFileSync(filePath, `---\nname: ${name}\ndescription: ${name} skill\n---\n\n${body}\n`);
  return { name, description: `${name} skill`, filePath, baseDir: entry, disableModelInvocation: false, sourceInfo: { source: "local", scope: "user", origin: "top-level" } };
}

test.after(() => {
  if (previousHome === undefined) delete process.env.HOME;
  else process.env.HOME = previousHome;
  fs.rmSync(base, { recursive: true, force: true });
});

test("a folder with a root skill and nested skills is an atomic bundle that lists its contents", () => {
  const bundle = writeSkill(dshRoot, "research-suite");
  writeSkill(bundle.baseDir, "deep-guide");
  writeSkill(bundle.baseDir, "meta-guide");
  // Deeper eval fixtures are not package members.
  const fixtures = path.join(bundle.baseDir, "evals", "fixtures", "sample");
  fs.mkdirSync(fixtures, { recursive: true });
  fs.writeFileSync(path.join(fixtures, "SKILL.md"), "---\nname: fixture\ndescription: fixture\n---\n");

  // Only the root skill is loaded by pi here (the folder has its own SKILL.md).
  const [annotated] = annotateSkillPackages([bundle], { cwd, agentDir });
  assert.equal(annotated.package.kind, "bundle");
  assert.equal(annotated.package.name, "research-suite");
  assert.equal(annotated.package.atomic, true);
  assert.equal(annotated.package.id.startsWith(`bundle:${dshRoot}:research-suite`), true);
  assert.deepEqual(annotated.package.contents, ["research-suite", "deep-guide", "meta-guide"]);
});

test("a single skill folder with eval fixtures stays a plain skill", () => {
  const single = writeSkill(agentsRoot, "plain-skill");
  const fixtures = path.join(single.baseDir, "evals", "fixtures", "cluttered-skill");
  fs.mkdirSync(fixtures, { recursive: true });
  fs.writeFileSync(path.join(fixtures, "SKILL.md"), "---\nname: cluttered\ndescription: fixture\n---\n");
  const [annotated] = annotateSkillPackages([single], { cwd, agentDir });
  assert.equal(annotated.package, undefined);
});

test("separately mounted skills from one project skills/ folder form a splittable suite", () => {
  const suite = path.join(base, "planners", "skills");
  const one = writeSkill(suite, "planners-one");
  const two = writeSkill(suite, "planners-two");
  fs.mkdirSync(dshRoot, { recursive: true });
  fs.symlinkSync(one.baseDir, path.join(dshRoot, "planners-one"));
  fs.symlinkSync(two.baseDir, path.join(dshRoot, "planners-two"));
  const mounted = [one, two].map((skill, index) => ({
    ...skill,
    filePath: path.join(dshRoot, index === 0 ? "planners-one" : "planners-two", "SKILL.md"),
    baseDir: path.join(dshRoot, index === 0 ? "planners-one" : "planners-two"),
  }));
  const annotated = annotateSkillPackages(mounted, { cwd, agentDir });
  for (const skill of annotated) {
    assert.equal(skill.package.kind, "collection");
    assert.equal(skill.package.name, "planners");
    assert.equal(skill.package.atomic, false);
  }
  assert.equal(annotated[0].package.id, annotated[1].package.id);
});

test("skills installed from one source form an install package; another source stays single", () => {
  const a = { ...writeSkill(agentsRoot, "pack-one"), install: { package: "owner/repo@pack-one", scope: "global", source: "owner/repo", sourceType: "github", canCheckForUpdates: true } };
  const b = { ...writeSkill(agentsRoot, "pack-two"), install: { package: "owner/repo@pack-two", scope: "global", source: "owner/repo", sourceType: "github", canCheckForUpdates: true } };
  const c = { ...writeSkill(agentsRoot, "other-one"), install: { package: "someone/else@other-one", scope: "global", source: "someone/else", sourceType: "github", canCheckForUpdates: true } };
  const annotated = annotateSkillPackages([a, b, c], { cwd, agentDir });
  assert.equal(annotated[0].package.kind, "install");
  assert.equal(annotated[0].package.name, "owner/repo");
  assert.equal(annotated[0].package.atomic, false);
  assert.equal(annotated[0].package.id, annotated[1].package.id);
  assert.equal(annotated[2].package, undefined);
});

test("a parked bundle in the sibling -off folder keeps the bundle id of its live root", () => {
  const bundle = writeSkill(dshRoot, "parked-suite");
  writeSkill(bundle.baseDir, "child-skill");
  const [live] = annotateSkillPackages([bundle], { cwd, agentDir });

  const parkRoot = `${dshRoot}-off`;
  fs.mkdirSync(parkRoot, { recursive: true });
  const parkedDir = path.join(parkRoot, "parked-suite");
  fs.renameSync(bundle.baseDir, parkedDir);
  const parkedSkill = {
    ...bundle,
    filePath: path.join(parkedDir, "SKILL.md"),
    baseDir: parkedDir,
    disableModelInvocation: true,
    parked: true,
  };
  const [parked] = annotateSkillPackages([parkedSkill], { cwd, agentDir });
  assert.equal(parked.package.kind, "bundle");
  assert.equal(parked.package.atomic, true);
  assert.equal(parked.package.id, live.package.id);
  assert.deepEqual(parked.package.contents, ["parked-suite", "child-skill"]);
});
