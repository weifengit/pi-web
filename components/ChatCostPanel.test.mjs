import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ChatCostPanel } = await jiti.import("./ChatCostPanel.tsx");
const { summarizeChatCosts } = await jiti.import("@/lib/chat-cost");

const h = React.createElement;

function session(overrides = {}) {
  return {
    sessionId: "deepseek-a",
    title: "Refund flow",
    models: [{ provider: "commandcode", modelId: "deepseek/deepseek-v4.1-flash" }],
    turns: 9,
    tokens: { input: 4_396_291, output: 350_592, cacheRead: 74_383_360, cacheWrite: 0, total: 79_130_243 },
    reportedCost: 0,
    cost: [{
      currency: "CNY",
      total: 14.5726524,
      peak: 10,
      offPeak: 4.5726524,
      items: [
        { key: "input", tokens: 4_396_291, cost: 8.792582 },
        { key: "cacheRead", tokens: 74_383_360, cost: 2.9753344 },
        { key: "output", tokens: 350_592, cost: 2.804736 },
        { key: "cacheWrite", tokens: 0, cost: 0 },
      ],
    }],
    ...overrides,
  };
}

function render(props = {}) {
  const sessions = props.sessions ?? [session()];
  return renderToStaticMarkup(h(I18nProvider, null, h(ChatCostPanel, {
    summary: summarizeChatCosts(sessions),
    sessions,
    scope: "all",
    showSessionList: true,
    fetchedAt: Date.now(),
    onRefresh: () => {},
    onOpenSession: () => {},
    ...props,
  })));
}

test("the cost panel shows totals, cost shares, metrics and conversations by cost", () => {
  const html = render();
  assert.match(html, /Cost statistics/);
  assert.match(html, /All conversations in this window/);
  assert.match(html, /Total cost/);
  assert.match(html, /¥14\.57/);
  assert.match(html, /<span>Peak cost<\/span><b>¥10\.00<\/b>/);
  assert.match(html, /<span>Off-peak cost<\/span><b>¥4\.57<\/b>/);
  assert.doesNotMatch(html, /Peak \/ off-peak cost/);
  assert.match(html, /Cost breakdown/);
  assert.match(html, /Uncached input/);
  assert.match(html, /60\.3%/);
  assert.match(html, /Cache Read/);
  assert.match(html, /20\.4%/);
  assert.match(html, /Output/);
  assert.match(html, /19\.2%/);
  assert.match(html, /Cost per M tokens/);
  assert.match(html, /¥0\.184\/M/);
  assert.match(html, /Conversations by cost/);
  assert.match(html, /Refund flow/);
  assert.match(html, /deepseek\/deepseek-v4\.1-flash/);
  assert.match(html, /79,130,243/);
  assert.match(html, /94\.4%/);
  assert.match(html, /100\.0%/);
});

test("the panel labels matched results, loading, failure and empty states", () => {
  const matched = render({
    scope: "matched",
    showSessionList: false,
    summary: summarizeChatCosts([session()]),
    sessions: [session()],
  });
  assert.match(matched, /1 matching conversations/);
  assert.doesNotMatch(matched, /Conversations by cost/);

  const loading = renderToStaticMarkup(h(I18nProvider, null, h(ChatCostPanel, {
    summary: summarizeChatCosts([]),
    sessions: [],
    scope: "all",
    loading: true,
    onRefresh: () => {},
  })));
  assert.match(loading, /Loading cost statistics/);

  const failed = renderToStaticMarkup(h(I18nProvider, null, h(ChatCostPanel, {
    summary: summarizeChatCosts([]),
    sessions: [],
    scope: "all",
    failed: true,
    onRetry: () => {},
  })));
  assert.match(failed, /Could not load cost statistics/);
  assert.match(failed, /Retry/);

  const empty = renderToStaticMarkup(h(I18nProvider, null, h(ChatCostPanel, {
    summary: summarizeChatCosts([]),
    sessions: [],
    scope: "all",
  })));
  assert.match(empty, /No cost data in this range/);
});
