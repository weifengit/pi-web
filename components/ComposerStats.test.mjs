import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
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
const sessionInfoCss = await readFile(new URL("../app/session-info.css", import.meta.url), "utf8");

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

test("clicking the stats opens a compact adaptive popover above the composer, without the old red-box sections", () => {
  const openHtml = renderToStaticMarkup(h(I18nProvider, null, h(ComposerStats, {
    stats,
    contextUsage: { percent: 6, contextWindow: 1_000_000, tokens: null },
    open: true,
    onToggle: () => {},
    onClose: () => {},
  })));
  assert.match(openHtml, /composer-stats-popover/);
  assert.match(openHtml, /Session health/);
  assert.doesNotMatch(openHtml, /session-usage-head|session-usage-title|session-usage-source|session-health-pill|session-usage-refresh/);
  assert.doesNotMatch(openHtml, /DeepSeek official peak price/);
  assert.match(statsSource, /hideHeader/);
  // The old top-bar session info popup with session/project/message blocks is gone.
  assert.doesNotMatch(shell, /activeTopPanel === "session"|session\.infoSection|session\.projectSection|session\.messages/);
  assert.doesNotMatch(shell, /SessionUsagePanel/);
  // Bottom-anchored, narrower than the window, adaptive to content.
  const popover = sessionInfoCss.slice(sessionInfoCss.indexOf(".composer-stats-popover {"), sessionInfoCss.indexOf("}", sessionInfoCss.indexOf(".composer-stats-popover {")));
  assert.match(popover, /position: absolute;/);
  assert.match(popover, /bottom: calc\(100% \+ 10px\);/);
  assert.match(popover, /width: fit-content;/);
  assert.match(popover, /max-width: min\(700px, calc\(100vw - 24px\)\);/);
  assert.doesNotMatch(popover, /max-height:|overflow: auto;/);
  assert.match(popover, /overflow: visible;/);
  assert.match(sessionInfoCss, /\.composer-stats-popover\.is-mobile \{[\s\S]*?padding: 10px;/);
});

test("on a phone the usage popover is portaled to the body, fixed to the visible viewport and scrolls inside", () => {
  assert.match(statsSource, /createPortal\(popover, document\.body\)/);
  assert.match(statsSource, /position: "fixed"/);
  assert.match(statsSource, /maxHeight: mobilePopoverPos\.maxHeight/);
  assert.match(statsSource, /overflowY: "auto"/);
  assert.match(statsSource, /popoverRef\.current && path\.includes\(popoverRef\.current\)/);
  assert.match(sessionInfoCss, /\.composer-stats-popover\.is-mobile \.session-usage \{\s*width: 100%;/);
});

test("the phone composer shows the stats strip directly in its bottom row and collapses the model name", () => {
  const controls = chatInput.slice(chatInput.indexOf('className="chat-input-controls"'));
  assert.match(controls, /gridTemplateColumns: isMobile \? "auto minmax\(0, 1fr\) auto"/);
  assert.match(chatInput, /className="composer-stats-mobile"/);
  const menuStart = controls.indexOf("{isMobile && controlsMenuOpen &&");
  const statsAt = controls.indexOf("<ComposerStats");
  assert.ok(statsAt !== -1 && (menuStart === -1 || statsAt < menuStart), "stats renders outside the More menu");
  assert.match(sessionInfoCss, /\.composer-stats-mobile \{\s*container-type: inline-size;/);
  assert.match(sessionInfoCss, /@container \(max-width: 175px\) \{[\s\S]*?\.composer-stats-cache \{\s*display: none !important;/);
  const modelSelector = readFileSync(new URL("./ModelSelector.tsx", import.meta.url), "utf8");
  assert.match(modelSelector, /const iconOnlyMobile = isMobile && variant === "toolbar";/);
  assert.match(modelSelector, /\{!iconOnlyMobile && <span[^>]*>\{currentName\}<\/span>\}/);
});

test("zone C sits between the model selector and the reasoning control under the composer", () => {
  const modelAt = chatInput.indexOf("<ModelSelector");
  const statsAt = chatInput.indexOf("<ComposerStats");
  const thinkingAt = chatInput.indexOf("onThinkingLevelChange && (", statsAt);
  assert.ok(modelAt !== -1 && statsAt !== -1 && thinkingAt !== -1);
  assert.ok(modelAt < statsAt && statsAt < thinkingAt, "model, C zone, then reasoning");
  assert.match(chatInput, /CENTER: usage stats between the model selector and reasoning control/);
  assert.match(chatInput, /<ComposerStats\s+stats=\{sessionStats \?\? null\}\s+contextUsage=\{contextUsage \?\? null\}\s+contextBreakdown=\{contextBreakdown \?\? null\}\s+open=\{sessionStatsOpen\}/);
  assert.match(chatWindow, /sessionStatsOpen=\{sessionStatsOpen\}\s*onSessionStatsPanelToggle=\{\(\) => setSessionStatsOpen/);
  assert.match(chatWindow, /contextBreakdown=\{contextBreakdown\}/);
  assert.match(chatInput, /contextBreakdown=\{contextBreakdown \?\? null\}/);
  assert.match(chatWindow, /onSessionStatsPanelOpen: openSessionStatsPanel/);
  assert.match(chatWindow, /const \[sessionStatsOpen, setSessionStatsOpen\] = useState\(false\)/);
});

test("desktop project preview tabs live in the center top bar E zone, not the right-panel tab bar", () => {
  assert.match(shell, /const previewPanelTabs: Tab\[\] = orderPanelTabs\(previewTabs\.map/);
  assert.match(shell, /const rightPanelTabs = panelTabs;/);
  const eStart = shell.indexOf('data-top-bar-preview-tabs="true"');
  const eEnd = shell.indexOf("{!isMobile && renderMainFileToggle(false)}", eStart);
  assert.ok(eStart !== -1 && eEnd > eStart);
  const zone = shell.slice(eStart, eEnd);
  assert.match(zone, /tabs=\{previewPanelTabs\}/);
  assert.match(zone, /onSelectTab=\{\(id\) => setActivePreviewId\(\(current\) => current === id \? null : id\)\}/);
  assert.match(shell, /<TabBar\s+tabs=\{rightPanelTabs\}\s+activeTabId=\{rightPanelActiveTabId\}/);
});

test("a center preview renders the project UI in the middle and keeps visited views mounted", () => {
  const centerStart = shell.indexOf("data-center-preview-stack=\"true\"");
  assert.notEqual(centerStart, -1, "the center preview host exists");
  const center = shell.slice(centerStart, shell.indexOf("</FloatingChatDock>", centerStart));
  assert.match(center, /<PreviewPanel/);
  assert.match(center, /mountedPreviewTabs\.map/);
  assert.match(center, /visibility: isActive \? "visible" : "hidden"/);
  assert.match(center, /inert=\{!isActive\}/);
  assert.match(center, /active=\{isActive\}/);
  assert.match(shell, /const activePreviewTab = previewTabs\.find\(\(tab\) => tab\.id === activePreviewId\) \?\? null;/);
  assert.match(shell, /<FloatingChatDock\s+floating=\{rightPanelFullWidth \|\| activePreviewTab !== null\}/);
  assert.match(shell, /const \[mountedPreviewIds, setMountedPreviewIds\] = useState<string\[\]>\(\[\]\);/);
  // No preview iframe remains in the right panel's body.
  const rightPanel = shell.slice(shell.indexOf('id="file-panel"'));
  assert.doesNotMatch(rightPanel, /<PreviewPanel/);
  assert.match(shell, /setActivePreviewId\(\(cur\) => cur === tabId \? remaining\.at\(-1\)\?\.id \?\? null : cur\)/);
});

test("the stats popover closes when the desktop orb collapses into its ball", () => {
  assert.match(statsSource, /import \{ ORB_COLLAPSED_EVENT \} from "@\/lib\/desktop-orb-events";/);
  assert.match(statsSource, /const onOrbCollapsed = \(\) => onClose\(\);/);
  assert.match(statsSource, /document\.addEventListener\(ORB_COLLAPSED_EVENT, onOrbCollapsed\);/);
  assert.match(statsSource, /document\.removeEventListener\(ORB_COLLAPSED_EVENT, onOrbCollapsed\);/);
});
