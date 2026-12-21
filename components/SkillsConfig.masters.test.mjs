import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, {
  jsx: { runtime: "automatic" },
  tsconfigPaths: true,
});
const {
  applySkillTargetResults,
  categoryTargets,
  presetTargets,
  skillCategoryOf,
} = await jiti.import("./SkillsConfig.tsx");

const skills = [
  { name: "skill-creator", description: "workflow", filePath: "/a/skill-creator/SKILL.md", baseDir: "/a/skill-creator", disableModelInvocation: false },
  { name: "planners-ppt-hell", description: "slides", filePath: "/d/planners-ppt-hell/SKILL.md", baseDir: "/d/planners-ppt-hell", disableModelInvocation: false },
  { name: "planners-report-kit", description: "report", filePath: "/d/planners-report-kit/SKILL.md", baseDir: "/d/planners-report-kit", disableModelInvocation: false },
  { name: "video-craft", description: "video", filePath: "/a/video-craft/SKILL.md", baseDir: "/a/video-craft", disableModelInvocation: false },
  { name: "weather", description: "weather", filePath: "/a-off/weather/SKILL.md", baseDir: "/a-off/weather", disableModelInvocation: true, parked: true },
];

test("category lookup maps a skill to its purpose", () => {
  assert.equal(skillCategoryOf(skills[1]), "ppt");
  assert.equal(skillCategoryOf(skills[3]), "video");
  assert.equal(skillCategoryOf({ name: "weather", description: "" }), "life");
});

test("a preset only emits targets for skills not already in the preset state", () => {
  const minimal = presetTargets(skills, "minimal");
  // Core skill stays on; ppt/report/video go off; weather is already parked off.
  assert.deepEqual(minimal.map((target) => [target.filePath, target.disableModelInvocation]), [
    ["/d/planners-ppt-hell/SKILL.md", true],
    ["/d/planners-report-kit/SKILL.md", true],
    ["/a/video-craft/SKILL.md", true],
  ]);

  const ppt = presetTargets(skills, "ppt");
  assert.deepEqual(ppt.map((target) => [target.filePath, target.disableModelInvocation]), [
    ["/d/planners-report-kit/SKILL.md", true],
    ["/a/video-craft/SKILL.md", true],
  ]);

  const allOn = presetTargets(skills, "allOn");
  assert.deepEqual(allOn, [{ filePath: "/a-off/weather/SKILL.md", disableModelInvocation: false }]);

  const allOff = presetTargets(skills, "allOff");
  assert.deepEqual(allOff.map((target) => target.filePath), [
    "/a/skill-creator/SKILL.md",
    "/d/planners-ppt-hell/SKILL.md",
    "/d/planners-report-kit/SKILL.md",
    "/a/video-craft/SKILL.md",
  ]);
});

test("a category switch only targets its own category and leaves the rest alone", () => {
  assert.deepEqual(categoryTargets(skills, "ppt", false), [
    { filePath: "/d/planners-ppt-hell/SKILL.md", disableModelInvocation: true },
  ]);
  assert.deepEqual(categoryTargets(skills, "life", true), [
    { filePath: "/a-off/weather/SKILL.md", disableModelInvocation: false },
  ]);
  assert.deepEqual(categoryTargets(skills, "consult", true), []);
});

test("target results move parked skills to their new path and keep refused ones as they were", () => {
  const targets = [
    { filePath: "/d/planners-ppt-hell/SKILL.md", disableModelInvocation: true },
    { filePath: "/a-off/weather/SKILL.md", disableModelInvocation: false },
    { filePath: "/a/video-craft/SKILL.md", disableModelInvocation: true },
  ];
  const results = [
    {
      filePath: "/d/planners-ppt-hell/SKILL.md",
      newFilePath: "/d-off/planners-ppt-hell/SKILL.md",
      baseDir: "/d-off/planners-ppt-hell",
      parked: true,
    },
    {
      filePath: "/a-off/weather/SKILL.md",
      newFilePath: "/a/weather/SKILL.md",
      baseDir: "/a/weather",
      parked: false,
    },
    { filePath: "/a/video-craft/SKILL.md", error: "Skill file is read-only", code: "read_only" },
  ];
  const next = applySkillTargetResults(skills, targets, results);
  const byName = new Map(next.map((skill) => [skill.name, skill]));

  assert.equal(byName.get("planners-ppt-hell").disableModelInvocation, true);
  assert.equal(byName.get("planners-ppt-hell").parked, true);
  assert.equal(byName.get("planners-ppt-hell").filePath, "/d-off/planners-ppt-hell/SKILL.md");
  assert.equal(byName.get("weather").disableModelInvocation, false);
  assert.equal(byName.get("weather").parked, false);
  assert.equal(byName.get("weather").filePath, "/a/weather/SKILL.md");
  assert.equal(byName.get("video-craft"), skills[3], "refused skill keeps its state and identity");
});
