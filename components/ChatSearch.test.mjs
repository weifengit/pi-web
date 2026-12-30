import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ChatSearchPage } = await jiti.import("./ChatSearchPage.tsx");
const { ChatSearchPanel } = await jiti.import("./ChatSearchPanel.tsx");
const css = (await readFile(new URL("../app/globals.css", import.meta.url), "utf8")).replace(/\r\n/g, "\n");

const h = React.createElement;

test("the search input hides the native clear control so only the page's × shows", () => {
  assert.match(css, /\.chat-search-input::-webkit-search-cancel-button,\s*\.chat-search-input::-webkit-search-decoration \{[\s\S]*?display: none;\s*\}/);
});

test("the global search page renders its input, five scopes and the 14-day / 30-turn filter summary", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(ChatSearchPage, {
    onClose: () => {},
    onOpenSession: () => {},
    sessions: [],
  })));
  assert.match(html, /id="chat-search-page-input"/);
  assert.match(html, /placeholder="Search all conversations\.\.\."/);
  for (const label of ["Session + question + paragraph", "Session + question", "Session only", "Question only", "Paragraph only"]) {
    assert.ok(html.includes(label), label);
  }
  assert.match(html, /Last 14 days · last 30 turns/);
  assert.match(html, /Filter/);
  assert.match(html, /Type a keyword; questions, replies and file names all match\./);
});

test("the conversation panel renders its compact scope pills and filter", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(ChatSearchPanel, {
    session: { id: "s1", path: "/tmp/s1.jsonl", cwd: "/repo", created: "2026-01-01", modified: "2026-01-01", firstMessage: "hello", messageCount: 1 },
    onOpenTarget: () => {},
  })));
  assert.match(html, /id="chat-search-panel-input"/);
  assert.match(html, /placeholder="Search this conversation\.\.\."/);
  assert.ok(html.includes("Questions"));
  assert.ok(html.includes("Replies"));
  assert.ok(html.includes("Last 14 days · last 30 turns"));
  assert.ok(html.includes("Search this conversation&#x27;s questions, replies and file names."));
});
