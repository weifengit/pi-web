import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./main.cjs", import.meta.url), "utf8");
const indicatorStyle = source.match(/style\.textContent = "([^"]+)"/)?.[1] ?? "";

test("the dev indicator is hidden as a whole, not just its inner mark", () => {
  // Hiding only #next-logo collapses the badge to a 4×36 black vertical bar.
  assert.match(indicatorStyle, /#devtools-indicator/);
  assert.match(indicatorStyle, /\[data-next-badge-root\]/);
  assert.match(indicatorStyle, /display:\s*none !important/);
});

test("the Next.js error overlay portal stays intact", () => {
  assert.ok(source.includes('document.querySelector("nextjs-portal")'));
  assert.doesNotMatch(indicatorStyle, /nextjs-portal/);
});

test("the orb hides at startup and again whenever Pi Web becomes active", () => {
  assert.match(source, /webActiveHidden = serverState\?\.webActive === true;/);
  assert.match(source, /if \(!webActiveHidden\) showOrbWindow\(\);/);
  assert.match(source, /setOrbHidden\(message\.active === true\)/);
  assert.match(source, /win\.hide\(\)/);
});

test("theme and platform window behaviour stay wired across macOS and Windows", () => {
  assert.match(source, /process\.on\("message", \(message\) => \{/);
  assert.match(source, /nativeTheme\.themeSource = DARK_THEMES\.has\(theme\) \? "dark" : "light";/);
  assert.match(source, /process\.platform === "darwin"[\s\S]*setVisibleOnAllWorkspaces/);
  assert.match(source, /win\.setAlwaysOnTop\(true, "screen-saver"\);\n    win\.showInactive\(\);/);
});
