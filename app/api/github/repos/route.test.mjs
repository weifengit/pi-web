import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const reposRoute = await jiti.import("./route.ts");
const { resetGhCache } = await jiti.import("../../../../lib/gh-cli.ts");
const { resetRepoCache } = await jiti.import("../../../../lib/github-repos.ts");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-github-repos-"));
const originalGhPath = process.env.PI_WEB_GH_PATH;

function fakeGh(name, body) {
  const filePath = path.join(base, name);
  fs.writeFileSync(filePath, `#!/bin/sh
${body}
`, { mode: 0o755 });
  return filePath;
}

test.after(() => {
  resetGhCache();
  resetRepoCache();
  if (originalGhPath === undefined) delete process.env.PI_WEB_GH_PATH;
  else process.env.PI_WEB_GH_PATH = originalGhPath;
  fs.rmSync(base, { recursive: true, force: true });
});

test("repositories come from gh repo list and are ordered by most recent push", async (t) => {
  if (process.platform === "win32") return t.skip("fake gh is a shell script");
  const log = path.join(base, "gh-args.log");
  const gh = fakeGh("gh-list", `if [ "$1" = "--version" ]; then echo "gh 2.0.0"; exit 0; fi
echo "$*" >> "${log.replace(/"/g, '\\"')}"
if [ "$1" = "repo" ] && [ "$2" = "list" ]; then
  cat <<'JSON'
[
  {"nameWithOwner":"older/repo","url":"https://github.com/older/repo","description":"","isPrivate":false,"isFork":false,"pushedAt":"2026-01-01T00:00:00Z","primaryLanguage":{"name":"Go"}},
  {"nameWithOwner":"newer/repo","url":"https://github.com/newer/repo","description":"demo","isPrivate":true,"isFork":true,"pushedAt":"2026-02-01T00:00:00Z","primaryLanguage":{"name":"TypeScript"}}
]
JSON
  exit 0
fi
exit 1
`);
  process.env.PI_WEB_GH_PATH = gh;
  resetGhCache();
  resetRepoCache();

  const response = await reposRoute.GET();
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.error, "");
  assert.deepEqual(body.items.map((item) => item.fullName), ["newer/repo", "older/repo"]);
  assert.equal(body.items[0].isPrivate, true);
  assert.equal(body.items[0].language, "TypeScript");
  assert.match(fs.readFileSync(log, "utf8"), /repo list --limit 200 --json /);
});

test("gh failures leave the route usable with a readable error", async (t) => {
  if (process.platform === "win32") return t.skip("fake gh is a shell script");
  const denied = fakeGh("gh-denied", `if [ "$1" = "--version" ]; then exit 0; fi
echo "To get started with GitHub CLI, please run:  gh auth login" >&2
exit 1
`);
  process.env.PI_WEB_GH_PATH = denied;
  resetGhCache();
  resetRepoCache();
  const signedOut = await (await reposRoute.GET()).json();
  assert.deepEqual(signedOut.items, []);
  assert.match(signedOut.error, /not signed in/);

  process.env.PI_WEB_GH_PATH = path.join(base, "no-such-gh");
  resetGhCache();
  resetRepoCache();
  const missing = await (await reposRoute.GET()).json();
  assert.deepEqual(missing.items, []);
  assert.match(missing.error, /not found/);
});
