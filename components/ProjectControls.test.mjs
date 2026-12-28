import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { ProjectControls } = await jiti.import("./ProjectControls.tsx");
const projectControlsSource = await readFile(new URL("./ProjectControls.tsx", import.meta.url), "utf8");
const sidebarStyles = await readFile(new URL("../app/sidebar.css", import.meta.url), "utf8");
const chatWindowSource = await readFile(new URL("./ChatWindow.tsx", import.meta.url), "utf8");

const h = React.createElement;
const noop = () => {};

function render(props = {}) {
  return renderToStaticMarkup(h(I18nProvider, null, h(ProjectControls, {
    mobile: false,
    projects: [],
    activeProjectKey: "/work/alpha",
    activeProjectName: "alpha",
    currentSessionId: null,
    runningSessionIds: new Set(),
    unreadSessionIds: new Set(),
    onOpenSession: noop,
    onNewSession: noop,
    onSwitchProject: noop,
    onAddProject: noop,
    onRemoveProject: noop,
    onArchiveSession: noop,
    ...props,
  })));
}

function session(id, lastRunState) {
  return {
    path: `/work/alpha/${id}.jsonl`,
    id,
    cwd: "/work/alpha",
    created: "2026-01-01T00:00:00.000Z",
    modified: "2026-01-01T00:00:00.000Z",
    messageCount: 1,
    firstMessage: id,
    lastRunState,
  };
}

test("the top bar carries one project switch trigger; history and new session are folded into it", () => {
  const html = render();
  assert.match(html, /aria-label="Switch project"/);
  assert.match(html, /aria-haspopup="listbox"/);
  assert.match(html, />alpha</);
  assert.doesNotMatch(html, /History \(/);
  assert.doesNotMatch(html, /aria-label="New session"/);
  assert.doesNotMatch(html, /role="listbox"/);
});

test("the switch trigger shows breathing lights and count badges before its panel opens", () => {
  const html = render({
    projects: [{
      key: "/work/alpha",
      root: "/work/alpha",
      name: "alpha",
      sessions: [session("live", "completed"), session("cut", "interrupted"), session("done", "completed")],
      running: 1,
      latest: 0,
    }],
    runningSessionIds: new Set(["live"]),
    unreadSessionIds: new Set(["done"]),
  });
  assert.match(html, /aria-label="Switch project · 1 running · 1 need attention · 1 completed, not viewed"/);
  assert.match(html, /animation:pulse /);
  assert.match(html, /title="1 running"[^>]*>1</);
  assert.match(html, /title="1 need attention"[^>]*>1</);
  assert.match(html, /title="1 completed, not viewed"[^>]*>1</);
});

test("a viewed interrupted session leaves the attention badge, and an unseen one can be dismissed without continuing", () => {
  const projects = [{
    key: "/work/alpha",
    root: "/work/alpha",
    name: "alpha",
    sessions: [session("cut", "interrupted")],
    running: 0,
    latest: 0,
  }];
  const unseen = render({ projects, onDismissAttention: noop });
  assert.match(unseen, /title="1 need attention"[^>]*>1</);
  const seen = render({ projects, readAt: { cut: Date.parse("2026-01-01T01:00:00.000Z") }, onDismissAttention: noop });
  assert.doesNotMatch(seen, /1 need attention/);
  const earlier = render({ projects, readAt: { cut: Date.parse("2025-12-31T23:00:00.000Z") }, onDismissAttention: noop });
  assert.match(earlier, /title="1 need attention"[^>]*>1</, "a read before the last message does not count");
  // The popup rows are only rendered while open: the dismiss key lives in the row source.
  assert.match(projectControlsSource, /data-project-dismiss=\{session\.id\}/);
  assert.match(projectControlsSource, /projectBar\.dismissAttention/);
  assert.match(projectControlsSource, /onDismissAttention\(session\)/);
});

test("a phone's trigger is icon only, named for screen readers", () => {
  const html = render({ mobile: true });
  assert.doesNotMatch(html, />Switch project</);
  assert.doesNotMatch(html, />New session</);
  assert.match(html, /data-mobile-toolbar-action="projects"/);
  assert.doesNotMatch(html, /data-mobile-toolbar-action="history"/);
  assert.doesNotMatch(html, /data-mobile-toolbar-action="newSession"/);
});

test("switchOnly renders the single project-switch cell for a narrow phone's toolbar", () => {
  const html = render({ mobile: true, switchOnly: true });
  assert.match(html, /aria-label="Switch project"/);
  assert.match(html, /data-mobile-toolbar-action="projects"/);
  assert.match(html, /data-project-switch-only="true"/);
});

test("the unified panel has no count hint, per-project new session, continue and hover archive, with no history panel", () => {
  assert.doesNotMatch(projectControlsSource, /projectBar\.projectCount/);
  assert.doesNotMatch(projectControlsSource, /historyPanel|projectBar\.historyHeader/);
  assert.doesNotMatch(projectControlsSource, /projectBar\.historyHint/);
  assert.match(projectControlsSource, /projectBar\.addProjectHint/);
  assert.match(projectControlsSource, /onNewSession\(project\)/);
  assert.match(projectControlsSource, /projectBar\.continueSession/);
  assert.match(projectControlsSource, /data-project-continue=\{session\.id\}/);
  assert.match(projectControlsSource, /className="project-history-row"/);
  assert.match(projectControlsSource, /className="project-history-archive"/);
  assert.match(projectControlsSource, /projectBar\.unviewed/);
  assert.match(sidebarStyles, /@media \(hover: hover\) \{[\s\S]*?\.project-history-row:hover \.project-history-archive/);
  assert.match(sidebarStyles, /\.project-history-row \.project-history-archive,[\s\S]*?\.project-history-row \.project-history-preview \{[\s\S]*?opacity: 0;/);
});

test("history table columns return: cache hit rate, context share and compact time under the header labels", () => {
  assert.match(projectControlsSource, /projectBar\.colCache/);
  assert.match(projectControlsSource, /projectBar\.colContext/);
  assert.match(projectControlsSource, /projectBar\.colTime/);
  assert.match(projectControlsSource, /cacheHitRatePercent/);
  assert.match(projectControlsSource, /formatCompactAge/);
  assert.match(projectControlsSource, /\/api\/sessions\/stats/);
  // Every session row reserves the same 26 + 28 action slots so the time column stays aligned.
  assert.match(projectControlsSource, /width: 58, textAlign: "right"/);
  assert.match(projectControlsSource, /width: 46, textAlign: "right"/);
  assert.match(projectControlsSource, /width: 44, textAlign: "right"/);
  // Every session row reserves 10px inset + 56px (archive + preview) so the time column stays aligned.
  assert.match(projectControlsSource, /width: 66, flexShrink: 0/);
  assert.match(projectControlsSource, /flexShrink: 0, width: 56/);
});

test("the project popover stops before the chat's right-edge session preview rail", () => {
  assert.match(chatWindowSource, /data-chat-minimap-rail="true"/);
  assert.match(projectControlsSource, /\[data-chat-minimap-rail="true"\]/);
  assert.match(projectControlsSource, /railRect\.left - PANEL_GAP/);
  assert.match(projectControlsSource, /rightLimit - panelWidth/);
});

test("status badges are solid-filled like the breathing lights, not hollow outlines", () => {
  assert.match(projectControlsSource, /function statusBadgeStyle\(fill: string, text = "var\(--bg-panel\)"\)/);
  assert.match(projectControlsSource, /background: fill,/);
  assert.match(projectControlsSource, /statusBadgeStyle\("var\(--accent\)", "var\(--accent-contrast\)"\)/);
  assert.match(projectControlsSource, /statusBadgeStyle\("var\(--warning\)"\)/);
  assert.match(projectControlsSource, /statusBadgeStyle\("var\(--success\)"\)/);
  assert.doesNotMatch(projectControlsSource, /border: `1px solid \$\{color\}`/);
});

test("project rows lead with remove and new-session keys; session rows reveal archive and preview on hover", () => {
  assert.match(projectControlsSource, /usePopoverStyle\(open, projectButtonRef, projectPanelRef, 520\)/);
  // Header: collapse key (remove column), add-project key (new-session column), then the title.
  const headerStart = projectControlsSource.indexOf("data-project-collapse-toggle=\"true\"");
  const addAt = projectControlsSource.indexOf("data-project-add=\"true\"");
  const titleAt = projectControlsSource.indexOf("projectBar.switchProject", addAt);
  assert.ok(headerStart !== -1 && headerStart < addAt && addAt < titleAt);
  assert.match(projectControlsSource, /projectBar\.collapseSessions/);
  assert.match(projectControlsSource, /projectBar\.expandSessions/);
  assert.match(projectControlsSource, /!collapsedProjects && !missing && shown\.length > 0/);
  // Project rows: leading remove × and new session + before the name, both always shown; a root preview key sits at the end.
  const projectRowStart = projectControlsSource.indexOf("key={project.key}");
  const projectActions = projectControlsSource.slice(projectRowStart, projectControlsSource.indexOf("shown.map((session)", projectRowStart));
  assert.ok(projectActions.indexOf("data-project-remove=\"true\"") < projectActions.indexOf("data-project-new=\"true\""));
  assert.ok(projectActions.indexOf("data-project-new=\"true\"") < projectActions.lastIndexOf("{project.name}"));
  assert.match(projectActions, /data-project-preview="root"/);
  assert.match(projectActions, /setOpen\(false\);\s*onOpenPreview\(project\.root\);/);
  assert.match(projectActions, /disabled=\{!onOpenPreview \|\| missing\}/);
  assert.doesNotMatch(projectControlsSource, /project\.added \?/);
  // Active row: selected colour, no check mark.
  assert.doesNotMatch(projectControlsSource, /polyline points="20 6 9 17 4 12"/);
  // Session rows: right side archive then preview, both hover-only via the same CSS rule.
  const sessionRowStart = projectControlsSource.indexOf("key={session.id} className=\"project-history-row\"");
  const sessionActions = projectControlsSource.slice(sessionRowStart, projectControlsSource.indexOf("project.sessions.length > VISIBLE_PROJECT_SESSIONS", sessionRowStart));
  assert.ok(sessionActions.indexOf("project-history-archive") < sessionActions.indexOf("project-history-preview"));
  assert.match(sessionActions, /flexShrink: 0, width: 56/);
  assert.equal(projectControlsSource.match(/data-project-preview="true"/g)?.length, 1);
  assert.equal(projectControlsSource.match(/data-project-preview="root"/g)?.length, 1);
  assert.match(sidebarStyles, /@media \(hover: hover\) \{[\s\S]*?\.project-history-row:hover \.project-history-archive[\s\S]*?\.project-history-row:hover \.project-history-preview/);
  // All projects can be removed: the hidden-key set lives in browser storage.
  assert.match(projectControlsSource, /onRemoveProject\(project\.key\)/);
});

test("a project without any conversations can still open its preview from its project row", () => {
  const rowStart = projectControlsSource.indexOf("key={project.key}");
  const rowEnd = projectControlsSource.indexOf("shown.map((session)", rowStart);
  const rowHead = projectControlsSource.slice(rowStart, rowEnd);
  const previewAt = rowHead.indexOf('data-project-preview="root"');
  assert.notEqual(previewAt, -1, "project-row preview key is outside the sessions list");
  assert.ok(previewAt < rowHead.indexOf("{!collapsedProjects && !missing && shown.length > 0 ? ("), "rendered for zero-session projects too");
  assert.match(rowHead, /onOpenPreview\(project\.root\)/);
  assert.match(rowHead, /title=\{t\("preview\.open"\)\}/);
  assert.match(rowHead, /aria-label=\{`\$\{t\("preview\.open"\)\}: \$\{project\.name\}`\}/);
});

test("projects without a live preview still open a maximized empty preview view; any project can be removed", async () => {
  const { readFile } = await import("node:fs/promises");
  const shellSource = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
  assert.match(shellSource, /else showPreviewTab\(target, "", "", true\);/);
  assert.match(shellSource, /onOpenPreview=\{\(cwd\) => \{ void handleOpenPreview\(cwd\); \}\}/);
  assert.match(shellSource, /loadHiddenProjects/);
  assert.match(shellSource, /hiddenProjectKeys\.has\(project\.key\)/);
  assert.match(shellSource, /next\.add\(key\)/);
});


test("opening the add-project folder picker closes the project switch popup first", () => {
  const addAt = projectControlsSource.indexOf('data-project-add="true"');
  const addStart = projectControlsSource.lastIndexOf("<button", addAt);
  const addEnd = projectControlsSource.indexOf("</button>", addAt);
  const addButton = projectControlsSource.slice(addStart, addEnd);
  assert.match(addButton, /setOpen\(false\)/);
  assert.match(addButton, /setPickerOpen\(true\)/);
  assert.ok(addButton.indexOf("setOpen(false)") < addButton.indexOf("setPickerOpen(true)"));
  assert.match(projectControlsSource, /zIndex: 1200/);
});
