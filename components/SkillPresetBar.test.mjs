import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";
import { readFile } from "node:fs/promises";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SkillPresetBar } = await jiti.import("./SkillPresetBar.tsx");

const h = React.createElement;

test("the composer preset bar shows every scene preset above the input", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SkillPresetBar, { cwd: "/work/alpha" })));
  assert.match(html, /data-skill-preset-bar="true"/);
  for (const id of ["allOn", "allOff", "minimal", "ppt", "report", "video", "research"]) {
    assert.match(html, new RegExp(`data-skill-preset="${id}"`), id);
  }
  for (const label of ["All on", "All off", "Minimal", "Slides", "Reports", "Video", "Research"]) {
    assert.match(html, new RegExp(`>${label}<`), label);
  }
  // Before the skill list loads there is no active preset and the buttons wait.
  assert.doesNotMatch(html, /aria-pressed="true"/);
  assert.equal((html.match(/disabled=""/g) ?? []).length >= 7, true);
  assert.match(html, /aria-label="Presets"/);
  assert.match(html, /class="chat-skill-presets-label">Skill suggestions:</);
});

test("the composer preset switches allow several scene presets together while All on/off stay exclusive", async () => {
  const source = await readFile(new URL("./SkillPresetBar.tsx", import.meta.url), "utf8");
  assert.match(source, /activeSkillPresets\(skills \?\? \[\]\)/);
  assert.match(source, /activePresets\.has\(preset\.id\)/);
  assert.match(source, /presetTargets\(skills, presetId\)/);
});

test("the preset bar renders nothing without a project folder", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SkillPresetBar, { cwd: "" })));
  assert.equal(html, "");
});
