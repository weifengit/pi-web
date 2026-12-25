import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const {
  classifySkill,
  isEssentialSkill,
  presetEnablesSkill,
  SKILL_CATEGORIES,
  SKILL_PRESETS,
} = await jiti.import("./skill-taxonomy.ts");

test("skills are classified by name first and description keywords second", () => {
  assert.equal(classifySkill("weather"), "life");
  assert.equal(classifySkill("ocr-ultra"), "ocr_doc");
  assert.equal(classifySkill("planners-ppt-hell"), "ppt");
  assert.equal(classifySkill("baoyu-cover-image"), "image");
  assert.equal(classifySkill("video-craft"), "video");
  assert.equal(classifySkill("deep-research-skills"), "research");
  assert.equal(classifySkill("data-analysis-skill"), "data");
  assert.equal(classifySkill("planners-report-kit"), "consult");
  assert.equal(classifySkill("repo-git"), "dev");
  assert.equal(classifySkill("skill-creator"), "meta");
  assert.equal(classifySkill("some-new-tool", "把扫描件里的表格识别成 Excel"), "ocr_doc");
  assert.equal(classifySkill("mystery-skill", "做一件说不清的事"), "other");
  assert.equal(SKILL_CATEGORIES.length, 10);
  assert.ok(!SKILL_CATEGORIES.includes("other"));
});

test("the essential set is git workflow, user collaboration and requirement scouting only", () => {
  for (const name of ["repo-git", "work-with-user", "requirement-scout"]) {
    assert.equal(isEssentialSkill(name), true, name);
  }
  for (const name of ["find-skills", "skill-creator", "planning-before-create-skill", "requirement-negotiation", "ppt-builder", "weather", "video-craft", "tavily-search"]) {
    assert.equal(isEssentialSkill(name), false, name);
  }
});

test("presets switch the expected skills on and off", () => {
  const skills = [
    { name: "repo-git", description: "core" },
    { name: "planners-ppt-hell", description: "slides" },
    { name: "planners-report-kit", description: "reports" },
    { name: "video-craft", description: "video" },
    { name: "deep-research-skills", description: "research" },
    { name: "weather", description: "life" },
  ];
  const enabled = (preset) => skills.filter((skill) => presetEnablesSkill(skill, preset)).map((skill) => skill.name);

  assert.equal(enabled("allOn").length, skills.length);
  assert.deepEqual(enabled("allOff"), []);
  assert.deepEqual(enabled("minimal"), ["repo-git"]);
  // Each scene switch owns only its category; selecting several together keeps
  // all of their skills on instead of replacing the previous scene's list.
  assert.deepEqual(enabled("ppt"), ["planners-ppt-hell"]);
  assert.deepEqual(enabled("report"), ["planners-report-kit"]);
  assert.deepEqual(enabled("video"), ["video-craft"]);
  assert.deepEqual(enabled("research"), ["deep-research-skills"]);
  assert.deepEqual(SKILL_PRESETS.map((preset) => preset.id), [
    "allOn", "allOff", "minimal", "ppt", "report", "video", "research",
  ]);
});
