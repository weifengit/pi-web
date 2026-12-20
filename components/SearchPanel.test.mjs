import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SearchPanel } = await jiti.import("./SearchPanel.tsx");

const h = React.createElement;

test("renders the search, replace and option controls, and asks for a project without one", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SearchPanel, { cwd: "/repo" })));
  assert.match(html, /id="workspace-search-input"/);
  assert.match(html, /placeholder="Search" aria-label="Search"/);
  assert.match(html, /placeholder="Replace" aria-label="Replace"/);
  assert.match(html, /title="Replace All" aria-label="Replace All"/);
  assert.match(html, /title="Match Case" aria-label="Match Case"/);
  assert.match(html, /title="Match Whole Word" aria-label="Match Whole Word"/);
  assert.match(html, /title="Use Regular Expression" aria-label="Use Regular Expression"/);
  assert.match(html, /title="Filter files" aria-label="Filter files"/);
  assert.match(html, /Search text inside the project&#x27;s files\./);
  assert.doesNotMatch(html, /Include, e\.g\./);

  const noProject = renderToStaticMarkup(h(I18nProvider, null, h(SearchPanel, { cwd: null })));
  assert.match(noProject, /Select a project to search its files\./);
});
