import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SessionHealthHistory } = await jiti.import("./SessionHealthHistory.tsx");

const h = React.createElement;

const point = (overrides) => ({
  order: 0,
  kind: "assistant",
  turns: 3,
  steps: 2,
  score: 86,
  rawScore: 86,
  level: "good",
  levelKey: "sessionHealth.level.good",
  warmingUp: false,
  recommendSwitch: false,
  urgent: false,
  components: [
    { key: "cache", score: 30, max: 35 },
    { key: "uncached", score: 9, max: 10 },
    { key: "cost", score: 22, max: 30 },
    { key: "context", score: 25, max: 25 },
  ],
  reasons: [],
  metrics: {
    cacheHitRate: 97.5,
    uncachedShare: 1.2,
    outputShare: 4.1,
    costRatio: 0.82,
    costPerMillion: 0.2,
    contextPercent: 52,
  },
  totalTokens: 1_000_000,
  cost: 0.5,
  ...overrides,
});

test("renders a line chart with a point per change and the selected point's state", () => {
  const first = point({ order: 0, turns: 2, steps: 1, score: 92, rawScore: 92, level: "good" });
  const second = point({
    order: 1,
    turns: 3,
    steps: 2,
    score: 74,
    rawScore: 73.6,
    level: "fair",
    recommendSwitch: true,
    components: [
      { key: "cache", score: 24, max: 35 },
      { key: "uncached", score: 4, max: 10 },
      { key: "cost", score: 20, max: 30 },
      { key: "context", score: 18, max: 25 },
    ],
    reasons: [{ key: "contextHigh", severity: "warning" }],
    metrics: {
      cacheHitRate: 94.2,
      uncachedShare: 5.8,
      outputShare: 4.0,
      costRatio: 0.41,
      costPerMillion: 0.19,
      contextPercent: 73,
    },
  });
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionHealthHistory, { points: [first, second] })));
  assert.match(html, /Health change/);
  assert.match(html, /session-health-history-line/);
  assert.equal(html.match(/class="session-health-history-point/g)?.length, 2);
  assert.match(html, /aria-pressed="true"/);
  assert.match(html, /Turn 3 · Step 2/);
  assert.match(html, /session-health-history-delta is-down">-18</);
  assert.match(html, /Context is over 70%/, "the newly added reason explains the drop");
  assert.match(html, /session-health-history-chip is-down/);
  assert.match(html, /97\.5% → 94\.2%/);
  assert.match(html, /52\.0% → 73\.0%/);
});

test("the first point is labelled initial and shows its component state", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SessionHealthHistory, { points: [point({ score: 100 })] })));
  assert.match(html, /Initial/);
  assert.match(html, /Cache efficiency/);
  assert.match(html, /30\/35/);
  assert.doesNotMatch(html, /session-health-history-delta/);
});
