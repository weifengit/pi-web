import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const hook = await readFile(new URL("./useDesktopOrbTheme.ts", import.meta.url), "utf8");
const shell = await readFile(new URL("../components/AppShell.tsx", import.meta.url), "utf8");

test("the browser page reports its resolved theme to the desktop orb", () => {
  assert.match(hook, /const \{ theme \} = useTheme\(\);/);
  assert.match(hook, /action: "theme", theme/);
  assert.match(hook, /\}, \[theme\]\);/);
  assert.match(shell, /useDesktopOrbTheme\(\);/);
});
