import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const panel = await readFile(new URL("./GitPanel.tsx", import.meta.url), "utf8");
const css = await readFile(new URL("../app/globals.css", import.meta.url), "utf8");

function rule(selectorPattern) {
  const match = css.match(selectorPattern);
  assert.ok(match, `missing CSS rule ${selectorPattern}`);
  return match[1];
}

test("changed-file actions take no width until the row is hovered or focused", () => {
  const idle = rule(/\.git-change-row \.git-change-actions \{([\s\S]*?)\}/);
  assert.match(idle, /max-width:\s*0;/);
  assert.match(idle, /overflow:\s*hidden;/);
  assert.match(idle, /opacity:\s*0;/);
  assert.match(idle, /pointer-events:\s*none;/);
  assert.doesNotMatch(idle, /display:\s*none/, "buttons stay in the tab order for keyboard focus");

  const shown = rule(/\.git-change-row:hover \.git-change-actions,\s*\.git-change-row:focus-within \.git-change-actions \{([\s\S]*?)\}/);
  assert.match(shown, /max-width:\s*72px;/, "three 22px action buttons plus gaps fit");
  assert.match(shown, /opacity:\s*1;/);
  assert.match(shown, /pointer-events:\s*auto;/);

  const touch = rule(/@media \(hover: none\) \{\s*\.git-change-row \.git-change-actions \{([\s\S]*?)\}/);
  assert.match(touch, /max-width:\s*72px;/);
});

test("the action box's presentation lives in CSS, not an inline width", () => {
  assert.match(panel, /<span className="git-change-actions">/);
  assert.doesNotMatch(panel, /<span className="git-change-actions" style=/);
});
