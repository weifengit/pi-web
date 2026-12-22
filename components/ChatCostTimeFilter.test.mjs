import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ChatCostTimeFilter } = await jiti.import("./ChatCostTimeFilter.tsx");
const source = await readFile(new URL("./ChatCostTimeFilter.tsx", import.meta.url), "utf8");
const pageSource = await readFile(new URL("./ChatSearchPage.tsx", import.meta.url), "utf8");
const routeSource = await readFile(new URL("../app/api/chat-costs/route.ts", import.meta.url), "utf8");

const h = React.createElement;

test("the cost time filter renders as its own time-dimension control", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(ChatCostTimeFilter, {
    filters: { preset: "last30", since: "", until: "" },
    onChange: () => {},
  })));
  assert.match(html, /data-chat-cost-time-filter="true"/);
  assert.match(html, /Time range/);
  assert.match(html, /Last 30 days/);
  assert.match(source, /CHAT_COST_PRESETS\.map/);
  assert.match(source, /data-cost-preset=\{preset\}/);
  assert.match(source, /chatCostRange/);
  assert.match(source, /chat-cost-time-day/);
});

test("cost statistics use their own time window and never the search query or turn filter", () => {
  assert.match(pageSource, /const range = chatCostRange\(costFilters\);/);
  assert.doesNotMatch(pageSource, /const range = chatSearchRange\(filters\);\s*const params = new URLSearchParams\(\{\s*since: range\.since,\s*until: range\.until,\s*turns:/);
  assert.match(pageSource, /const costSessions = useMemo<ChatCostSessionResult\[\]>\(\s*\(\) => costData\?\.sessions \?\? \[\],/);
  assert.match(pageSource, /scope="all"[\s\S]*?timeFilter=\{<ChatCostTimeFilter filters=\{costFilters\} onChange=\{setCostFilters\} \/>\}/);
  assert.match(pageSource, /showSessionList\s*\n/);
  assert.doesNotMatch(pageSource, /showSessionList=\{!trimmed\}/);
  assert.match(routeSource, /filters: \{\s*since: since === null \? defaultSince\(\) : since,\s*until: until \?\? "",\s*\},/);
  assert.doesNotMatch(routeSource, /turns:/);
});
