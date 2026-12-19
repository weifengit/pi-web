import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ProjectControls } = await jiti.import("./ProjectControls.tsx");

const h = React.createElement;
const noop = () => {};

function render(props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(ProjectControls, {
    mobile: false,
    projects: [],
    history: [],
    activeProjectKey: "/work/alpha",
    activeProjectName: "alpha",
    currentSessionId: null,
    currentSessionTitle: "New session",
    runningSessionIds: new Set(),
    onOpenSession: noop,
    onNewSession: noop,
    onSwitchProject: noop,
    onAddProject: noop,
    onRemoveProject: noop,
    onArchiveSession: noop,
    ...props,
  })));
}

test("the top bar carries project switch, history count and new session", () => {
  const html = render({ history: [{ id: "s1", cwd: "/work/alpha", modified: "2026-01-01T00:00:00.000Z", firstMessage: "first" }] });
  assert.match(html, /aria-label="Switch project"/);
  assert.match(html, /aria-label="History \(1\)"/);
  assert.match(html, /aria-label="New session"/);
  // Desktop shows the project's name and the labelled buttons.
  assert.match(html, />alpha</);
  assert.match(html, />History \(1\)</);
  assert.match(html, />New session</);
  // No popup until a button is pressed.
  assert.doesNotMatch(html, /role="listbox"/);
});

test("a phone's toolbar button is icon only, named for screen readers", () => {
  const html = render({ mobile: true });
  assert.doesNotMatch(html, />Switch project</);
  assert.doesNotMatch(html, />New session</);
  assert.match(html, /data-mobile-toolbar-action="projects"/);
  assert.match(html, /data-mobile-toolbar-action="history"/);
  assert.match(html, /data-mobile-toolbar-action="newSession"/);
});
