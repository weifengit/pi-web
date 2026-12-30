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
