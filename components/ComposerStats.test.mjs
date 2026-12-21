import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ComposerStats } = await jiti.import("./ComposerStats.tsx");

const chatInput = await readFile(new URL("./ChatInput.tsx", import.meta.url), "utf8");
const chatWindow = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");
const statsSource = await readFile(new URL("./ComposerStats.tsx", import.meta.url), "utf8");
const shell = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");

const h = React.createElement;

const stats = {
  sessionId: "s1",
  userMessages: 1,
  assistantMessages: 1,
  toolCalls: 0,
  toolResults: 0,
  totalMessages: 2,
  tokens: { input: 1, output: 1, cacheRead: 3, cacheWrite: 0, total: 5 },
  cost: 0.23,
};

test("the composer stats show cache hit rate, cost, context share/window and health only", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(ComposerStats, {
    stats,
    contextUsage: { percent: 6, contextWindow: 1_000_000, tokens: null },
  })));
  assert.match(html, /75\.0%/);
  assert.match(html, /\$0\.23/);
  assert.match(html, /6% \/ 1\.0M/);
  // No raw input/output token arrows or cache-read count in the new C zone.
  assert.doesNotMatch(html, /mobile-session-stat-io/);
  assert.match(statsSource, /cacheHitRatePercent/);
  assert.match(statsSource, /formatSessionCost|formatCostShort/);
  assert.match(statsSource, /formatCompactCount\(context\.contextWindow\)/);
  assert.match(statsSource, /assessSessionHealth/);
  assert.match(statsSource, /session-switch-indicator/);
  assert.doesNotMatch(statsSource, /tokens\.input > 0|formatCompactCount\(tokens\.input\)|formatCompactCount\(tokens\.output\)/);
});

test("zone C sits between the model selector and the reasoning control under the composer", () => {
  const modelAt = chatInput.indexOf("<ModelSelector");
  const statsAt = chatInput.indexOf("<ComposerStats stats={sessionStats");
  const thinkingAt = chatInput.indexOf("onThinkingLevelChange && (", statsAt);
  assert.ok(modelAt !== -1 && statsAt !== -1 && thinkingAt !== -1);
  assert.ok(modelAt < statsAt && statsAt < thinkingAt, "model, C zone, then reasoning");
  assert.match(chatInput, /CENTER: usage stats between the model selector and reasoning control/);
  assert.match(chatWindow, /sessionStats=\{sessionStats\}\s*contextUsage=\{contextUsage\}\s*onOpenSessionStatsPanel=\{onSessionStatsPanelOpen\}/);
});

test("desktop project preview tabs live in the center top bar E zone, not the right-panel tab bar", () => {
  assert.match(shell, /const previewPanelTabs = panelTabs\.filter\(\(tab\) => tab\.kind === "preview"\);/);
  assert.match(shell, /const rightPanelTabs = panelTabs\.filter\(\(tab\) => tab\.kind !== "preview"\);/);
  const eStart = shell.indexOf('data-top-bar-preview-tabs="true"');
  const eEnd = shell.indexOf("{!isMobile && renderMainFileToggle(false)}", eStart);
  assert.ok(eStart !== -1 && eEnd > eStart);
  const zone = shell.slice(eStart, eEnd);
  assert.match(zone, /tabs=\{previewPanelTabs\}/);
  assert.match(zone, /setActiveFileTabId\(id\);[\s\S]*setRightPanelOpen\(true\);/);
  assert.match(shell, /<TabBar\s+tabs=\{rightPanelTabs\}\s+activeTabId=\{rightPanelActiveTabId\}/);
});
