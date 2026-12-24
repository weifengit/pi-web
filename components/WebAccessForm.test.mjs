import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const source = await readFile(new URL("./WebAccessForm.tsx", import.meta.url), "utf8");
const settingsCss = await readFile(new URL("../app/settings.css", import.meta.url), "utf8");

test("web access refreshes addresses so EasyTier appearing later shows up without a reload", () => {
  assert.match(source, /const ADDRESS_REFRESH_MS = 3000;/);
  assert.match(source, /if \(!lanAccessEnabled\) return;/);
  assert.match(source, /window\.setInterval\(\(\) => \{ void refresh\(\); \}, ADDRESS_REFRESH_MS\)/);
  assert.match(source, /window\.addEventListener\("focus", onFocus\)/);
  assert.match(source, /document\.addEventListener\("visibilitychange", onVisibility\)/);
  assert.match(source, /fetch\("\/api\/web-settings", \{ cache: "no-store" \}\)/);
  assert.match(source, /entry\.kind === "easytier"/);
  assert.match(source, /settings-web-access-kind is-easytier/);
  assert.match(source, /settings-web-access-kind is-vpn/);
  assert.match(settingsCss, /\.settings-web-access-kind\.is-easytier/);
});
