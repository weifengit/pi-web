import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const {
  activeSkillPresets,
  buildSkillTree,
  categoryTargets,
  packageTargets,
  planSkillTargets,
  presetTargets,
} = await jiti.import("./SkillsConfig.tsx");

function skill(name, description, extra = {}) {
  return {
    name,
    description,
    filePath: `/skills/${name}/SKILL.md`,
    baseDir: `/skills/${name}`,
    disableModelInvocation: false,
    ...extra,
  };
}

const bundlePackage = {
  id: "bundle:/home/.dsh/skills/research-suite",
  name: "research-suite",
  kind: "bundle",
  atomic: true,
  contents: ["research-suite", "deep-guide", "meta-guide"],
  path: "/home/.dsh/skills/research-suite",
};

const installPackage = (source) => ({
  id: `install:global:github:${source}`,
  name: source,
  kind: "install",
  atomic: false,
});

const suitePackage = {
  id: "collection:/home/planners/skills",
  name: "planners",
  kind: "collection",
  atomic: false,
};

const treeSkills = [
  skill("research-suite", "research", { package: bundlePackage }),
  skill("planners-ppt-hell", "slides", { package: suitePackage }),
  skill("planners-report-kit", "reports", { package: suitePackage }),
  skill("baoyu-comic", "comic", { package: installPackage("XY121718/baoyu-skills") }),
  skill("baoyu-slide-deck", "slides", { package: installPackage("XY121718/baoyu-skills") }),
  skill("weather", "everyday"),
];

test("the tree groups packages under their scope group and keeps loose skills as leaves", () => {
  const tree = buildSkillTree(treeSkills, [
    { label: "global", matches: (item) => item.name !== "weather" },
    { label: "path", matches: (item) => item.name === "weather" },
  ]);
  assert.deepEqual(tree.map((group) => group.label), ["global", "path"]);

  const globalGroup = tree[0];
  assert.deepEqual(globalGroup.packages.map((pkg) => [pkg.name, pkg.kind, pkg.atomic]), [
    ["planners", "collection", false],
    ["research-suite", "bundle", true],
    ["XY121718/baoyu-skills", "install", false],
  ]);
  assert.equal(globalGroup.skills.length, 0);
  const bundleNode = globalGroup.packages.find((pkg) => pkg.id === bundlePackage.id);
  assert.deepEqual(bundleNode.skills.map((item) => item.name), ["research-suite"]);
  assert.deepEqual(bundleNode.extras, ["deep-guide", "meta-guide"]);
  assert.deepEqual(tree[1].skills.map((item) => item.name), ["weather"]);
});

test("an atomic bundle switches through one representative for presets and category switches", () => {
  const bundleMembers = [
    skill("research-suite", "research", { package: bundlePackage }),
    skill("deep-guide", "research", { package: bundlePackage }),
  ];
  assert.deepEqual(planSkillTargets(bundleMembers, () => false), [
    { filePath: "/skills/research-suite/SKILL.md", disableModelInvocation: true },
  ]);
  assert.deepEqual(presetTargets(bundleMembers, "research"), [
    { filePath: "/skills/research-suite/SKILL.md", disableModelInvocation: true },
  ]);

  const mixedBundle = {
    id: "bundle:/skills/mixed",
    name: "mixed",
    kind: "bundle",
    atomic: true,
    contents: ["mix-ppt", "mix-image"],
  };
  const mixed = [
    skill("mix-ppt", "slides", { package: mixedBundle, disableModelInvocation: true }),
    skill("mix-image", "images", { package: mixedBundle, disableModelInvocation: true }),
  ];
  // Any member wanted on turns the whole bundle on; nothing split.
  assert.deepEqual(categoryTargets(mixed, "ppt", true), [
    { filePath: "/skills/mix-ppt/SKILL.md", disableModelInvocation: false },
  ]);
  // Turning the bundle on already matches both members: no target.
  const allOn = mixed.map((item) => ({ ...item, disableModelInvocation: false }));
  assert.deepEqual(categoryTargets(allOn, "ppt", true), []);
  // Turning one of its categories off turns the whole bundle off.
  assert.deepEqual(categoryTargets(allOn, "image", false), [
    { filePath: "/skills/mix-ppt/SKILL.md", disableModelInvocation: true },
  ]);
});

test("every fully-on preset group is shown as selected, and All on/off stay exclusive", () => {
  const items = [
    skill("repo-git", "workflow"),
    skill("planners-ppt-hell", "slides"),
    skill("weather", "everyday"),
  ];
  const selected = (list) => [...activeSkillPresets(list)].sort();
  assert.deepEqual(selected(items.map((item) => ({ ...item, disableModelInvocation: false }))), ["allOn", "minimal", "ppt"]);
  assert.deepEqual(selected(items.map((item) => ({ ...item, disableModelInvocation: true }))), ["allOff"]);
  assert.deepEqual(selected([
    { ...items[0], disableModelInvocation: false },
    { ...items[1], disableModelInvocation: true },
    { ...items[2], disableModelInvocation: true },
  ]), ["minimal"]);
  assert.deepEqual(selected([
    { ...items[0], disableModelInvocation: false },
    { ...items[1], disableModelInvocation: false },
    { ...items[2], disableModelInvocation: true },
  ]), ["minimal", "ppt"]);
  assert.deepEqual(selected([
    { ...items[0], disableModelInvocation: true },
    { ...items[1], disableModelInvocation: false },
    { ...items[2], disableModelInvocation: false },
  ]), ["ppt"]);
  assert.deepEqual(selected([]), []);
});

test("a splittable package still emits one target per member that differs", () => {
  const members = [
    skill("baoyu-comic", "comic", { package: installPackage("XY121718/baoyu-skills"), disableModelInvocation: true }),
    skill("baoyu-slide-deck", "slides", { package: installPackage("XY121718/baoyu-skills") }),
  ];
  assert.deepEqual(packageTargets(members, "install:global:github:XY121718/baoyu-skills", true), [
    { filePath: "/skills/baoyu-comic/SKILL.md", disableModelInvocation: false },
  ]);
  assert.deepEqual(categoryTargets(members, "image", true), [
    { filePath: "/skills/baoyu-comic/SKILL.md", disableModelInvocation: false },
  ]);
  assert.deepEqual(categoryTargets(members, "ppt", false), [
    { filePath: "/skills/baoyu-slide-deck/SKILL.md", disableModelInvocation: true },
  ]);
});
