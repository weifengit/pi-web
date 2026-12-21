import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  startClone,
  readCloneStatus,
  cloneEnvironment,
  translateGitProgress,
  resetCloneTasks,
} = await jiti.import("./github-clone.ts");

const base = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-github-clone-"));
const binDir = path.join(base, "bin");
const parentDir = path.join(base, "workspace");
const fakeGitLog = path.join(base, "fake-git.log");
fs.mkdirSync(binDir, { recursive: true });
fs.mkdirSync(parentDir, { recursive: true });

const original = {
  PATH: process.env.PATH,
  FAKE_GIT_LOG: process.env.FAKE_GIT_LOG,
  FAKE_GIT_FAIL: process.env.FAKE_GIT_FAIL,
  PI_WEB_PASSWORD: process.env.PI_WEB_PASSWORD,
  GITHUB_TOKEN: process.env.GITHUB_TOKEN,
};

if (process.platform !== "win32") {
  // Stands in for `git clone`: records args and the environment bits the tests
  // care about, writes a file into the target folder, and reports progress lines.
  const script = `#!/bin/sh
log="$FAKE_GIT_LOG"
{
  echo "args:$*"
  echo "password:\${PI_WEB_PASSWORD-<unset>}"
  echo "prompt:\${GIT_TERMINAL_PROMPT-<unset>}"
  echo "key0:\${GIT_CONFIG_KEY_0-<unset>}"
  echo "value0:\${GIT_CONFIG_VALUE_0-<unset>}"
} >> "$log"
for last; do :; done
echo "Cloning into 'repo'..." >&2
echo "Receiving objects:  50%" >&2
if [ -n "$FAKE_GIT_FAIL" ]; then
  echo "fatal: repository not found" >&2
  exit 128
fi
mkdir -p "$last" && echo hello > "$last/README.md"
echo "Resolving deltas: 100%" >&2
exit 0
`;
  const gitPath = path.join(binDir, "git");
  fs.writeFileSync(gitPath, script, { mode: 0o755 });
  process.env.PATH = `${binDir}${path.delimiter}${process.env.PATH ?? ""}`;
  process.env.FAKE_GIT_LOG = fakeGitLog;
  process.env.PI_WEB_PASSWORD = "pi-web-login-secret";
  process.env.GITHUB_TOKEN = "ghs_test_token";
}

test.after(() => {
  resetCloneTasks();
  for (const [key, value] of Object.entries({
    PATH: original.PATH,
    FAKE_GIT_LOG: original.FAKE_GIT_LOG,
    FAKE_GIT_FAIL: original.FAKE_GIT_FAIL,
    PI_WEB_PASSWORD: original.PI_WEB_PASSWORD,
    GITHUB_TOKEN: original.GITHUB_TOKEN,
  })) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(base, { recursive: true, force: true });
});

async function waitForTask(taskId) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const status = readCloneStatus(taskId);
    if (!status) throw new Error("task vanished");
    if (status.state !== "running") return status;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("clone task did not finish");
}

test("the clone environment hides Pi Web's password and scopes a GitHub token to github.com only", () => {
  const github = cloneEnvironment("https://github.com/user/repo.git", "token-123", {
    PATH: "/usr/bin",
    PI_WEB_PASSWORD: "secret",
    PORT: "30141",
  });
  assert.equal(github.PI_WEB_PASSWORD, undefined);
  assert.equal(github.PORT, undefined);
  assert.equal(github.GIT_TERMINAL_PROMPT, "0");
  assert.equal(github.GIT_CONFIG_KEY_0, "http.https://github.com/.extraheader");
  assert.equal(
    github.GIT_CONFIG_VALUE_0,
    `Authorization: Basic ${Buffer.from("x-access-token:token-123").toString("base64")}`,
  );

  // A non-GitHub host never receives the token.
  const other = cloneEnvironment("https://example.com/user/repo.git", "token-123", { PATH: "/usr/bin" });
  assert.equal(other.GIT_CONFIG_KEY_0, undefined);
  assert.equal(other.GIT_CONFIG_VALUE_0, undefined);

  // An SSH clone uses the local key; no header is passed.
  const ssh = cloneEnvironment("git@github.com:user/repo.git", "token-123", { PATH: "/usr/bin" });
  assert.equal(ssh.GIT_CONFIG_KEY_0, undefined);

  const publicClone = cloneEnvironment("https://github.com/user/repo.git", "", { PATH: "/usr/bin" });
  assert.equal(publicClone.GIT_CONFIG_COUNT, undefined);
});

test("git progress lines map to phases and percentages", () => {
  assert.deepEqual(translateGitProgress("Cloning into 'repo'..."), { phase: "preparing", percent: 0 });
  assert.deepEqual(translateGitProgress("remote: Counting objects: 25%"), { phase: "server", percent: 25 });
  assert.deepEqual(translateGitProgress("Receiving objects:  42%"), { phase: "objects", percent: 42 });
  assert.deepEqual(translateGitProgress("Updating files: 100%"), { phase: "checkout", percent: 100 });
  assert.equal(translateGitProgress("fatal: repository not found"), null);
});

test("cloning runs git as an argument array without the web password and reports progress until done", async (t) => {
  if (process.platform === "win32") return t.skip("fake git is a shell script");
  fs.writeFileSync(fakeGitLog, "");
  const started = await startClone({ parent: parentDir, url: "https://github.com/user/my-repo.git" });
  assert.equal(started.ok, true);
  assert.equal(started.name, "my-repo");
  assert.equal(started.path, path.join(parentDir, "my-repo"));

  const status = await waitForTask(started.taskId);
  assert.equal(status.state, "done");
  assert.equal(status.path, path.join(parentDir, "my-repo"));
  assert.equal(fs.existsSync(path.join(status.path, "README.md")), true);

  const log = fs.readFileSync(fakeGitLog, "utf8");
  assert.match(log, /args:clone --depth 1 --progress -- https:\/\/github\.com\/user\/my-repo\.git /);
  assert.match(log, /password:<unset>/);
  assert.match(log, /prompt:0/);
  assert.match(log, /key0:http\.https:\/\/github\.com\/\.extraheader/);
  assert.match(log, /value0:Authorization: Basic /);
});

test("a failing git and a non-GitHub URL behave as expected", async (t) => {
  if (process.platform === "win32") return t.skip("fake git is a shell script");
  fs.writeFileSync(fakeGitLog, "");
  const other = await startClone({ parent: parentDir, url: "https://example.com/team/other-repo.git", name: "renamed" });
  assert.equal(other.ok, true);
  assert.equal(other.name, "renamed");
  assert.equal((await waitForTask(other.taskId)).state, "done");
  const log = fs.readFileSync(fakeGitLog, "utf8");
  assert.match(log, /key0:<unset>/);
  assert.match(log, /value0:<unset>/);

  process.env.FAKE_GIT_FAIL = "1";
  try {
    const failed = await startClone({ parent: parentDir, url: "https://github.com/user/missing.git" });
    assert.equal(failed.ok, true);
    const status = await waitForTask(failed.taskId);
    assert.equal(status.state, "error");
    assert.match(status.message, /git exited with code 128/);
    assert.match(status.message, /repository not found/);
  } finally {
    delete process.env.FAKE_GIT_FAIL;
  }
});

test("bad parents, addresses, folder names and occupied targets are refused before git runs", async () => {
  const cases = [
    [{ parent: "relative/path", url: "https://github.com/user/repo.git" }, 400],
    [{ parent: path.join(base, "missing"), url: "https://github.com/user/repo.git" }, 404],
    [{ parent: parentDir, url: "not-a-url" }, 400],
    [{ parent: parentDir, url: "https://github.com/user/repo.git", name: "../escape" }, 400],
    [{ parent: parentDir, url: "https://github.com/user/repo.git", name: "." }, 400],
  ];
  for (const [input, status] of cases) {
    const result = await startClone(input);
    assert.equal(result.ok, false, JSON.stringify(input));
    assert.equal(result.status, status, JSON.stringify(input));
  }
  const occupied = path.join(parentDir, "occupied");
  fs.mkdirSync(occupied, { recursive: true });
  fs.writeFileSync(path.join(occupied, "keep.txt"), "x");
  const refused = await startClone({ parent: parentDir, url: "https://github.com/user/occupied.git" });
  assert.equal(refused.ok, false);
  assert.equal(refused.status, 409);
  assert.equal(readCloneStatus("unknown-task"), null);
});
