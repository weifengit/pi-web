import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const { sessionRowTitle } = await jiti.import("./SessionTree.tsx");

function body(name, endAnchor) {
  const start = source.indexOf(`const ${name} = `);
  assert.notEqual(start, -1, `${name} not found`);
  const end = source.indexOf(endAnchor, start);
  assert.notEqual(end, -1, `end anchor not found after ${name}`);
  return source.slice(start, end);
}

const title = body("renderTopBarSessionTitle", "const renderProjectControls");

test("the bar names the open conversation on every desktop top bar", () => {
  assert.match(title, /if \(isMobile\) return null;/);
  assert.doesNotMatch(title, /sidebarOpen/);
  // The row's own rule, so the bar and the sidebar never name a session differently.
  assert.match(title, /const title = selectedSession \? sessionRowTitle\(selectedSession\) : "";/);
  assert.match(source, /import \{ sessionRowTitle \} from "\.\/SessionTree";/);
});

test("the title takes the free space and cuts itself, never pushing the cells after it", () => {
  // The outer span owns the room and may shrink to nothing; the inner one carries the
  // padding and the cut, so a bar with no room for text costs the cells after it nothing.
  assert.match(title, /flex: 1, minWidth: 0/);
  assert.match(title, /alignSelf: "stretch", display: "flex", alignItems: "center", overflow: "hidden"/);
  assert.match(title, /padding: hasPreview \? "0 12px 0 4px" : "0 12px",/);
  assert.match(title, /overflow: "hidden",/);
  assert.match(title, /textOverflow: "ellipsis",/);
  assert.match(title, /whiteSpace: "nowrap",/);
  // The whole title stays readable where the cut hides it.
  assert.match(title, /title=\{title\}/);
  // The title text stays plain; only the preview-mode return button is a control.
  assert.match(title, /const hasPreview = activePreviewTab !== null;/);
  assert.match(title, /\{hasPreview && \(\s*<button/);
  assert.match(title, /data-top-bar-return-to-chat="true"/);
  assert.match(title, /onClick=\{returnToChatCenter\}/);
  assert.match(title, /title=\{translate\("chat\.floatingReturnToCenter"\)\}/);
  assert.match(title, /aria-label=\{translate\("chat\.floatingReturnToCenter"\)\}/);
  assert.match(title, /<span\s+className="top-bar-session-title"/);
});

test("the desktop bar shows A, B, D then E in that order", () => {
  const desktopStart = source.indexOf("{!isMobile && (\n            <>");
  const desktopEnd = source.indexOf("{/* Top panel dropdown", desktopStart);
  assert.ok(desktopStart !== -1 && desktopEnd > desktopStart);
  const desktopBar = source.slice(desktopStart, desktopEnd);
  const a = desktopBar.indexOf("{renderTopBarPrimaryGroup(false)}");
  const b = desktopBar.indexOf("{renderProjectControls(false)}");
  const d = desktopBar.indexOf("{renderTopBarSessionTitle()}");
  const e = desktopBar.indexOf("data-top-bar-preview-tabs=\"true\"");
  assert.ok(a !== -1 && b !== -1 && d !== -1 && e !== -1);
  assert.ok(a < b && b < d && d < e, "A, B, D, E must appear in order");
  // Desktop only: the phone's bar keeps every pixel for its cells.
  const mobileBar = source.slice(source.indexOf("data-mobile-toolbar=\"true\""), desktopStart);
  assert.doesNotMatch(mobileBar, /renderTopBarSessionTitle/);
});

test("a long title is the row's own cut, and an emoji is never left in half", () => {
  const session = (over) => ({
    path: "/s.jsonl", id: "abcdefghijklmnop", cwd: "/w", created: "", modified: "",
    messageCount: 1, firstMessage: "", ...over,
  });
  assert.equal(sessionRowTitle(session({ name: "Named" })), "Named");
  assert.equal(sessionRowTitle(session({ firstMessage: "y".repeat(80) })), "y".repeat(50));
  // The cut is by code points, so the emoji at the boundary stays whole (50 points).
  const emojiTitle = sessionRowTitle(session({ firstMessage: `${"a".repeat(49)}\u{1F680} and the rest` }));
  assert.equal(emojiTitle, `${"a".repeat(49)}\u{1F680}`);
  assert.equal(emojiTitle.isWellFormed(), true);
});
