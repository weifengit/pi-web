import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  buildAutoCommitMessage,
  createGitRepoGuardExtension,
  finishRepository,
  inferCommitType,
  isGitGuardEnabled,
  isOwnRemoteUrl,
  prepareRepository,
  setGitGuardEnabled,
} = await jiti.import("./git-repo-guard.ts");

function testExec(command, args, options = {}) {
  return new Promise((resolve) => {
    execFile(
      command,
      args,
      {
        cwd: options.cwd,
        timeout: options.timeout,
        maxBuffer: 8 * 1024 * 1024,
        env: { ...process.env, GIT_TERMINAL_PROMPT: "0" },
      },
      (error, stdout, stderr) => {
        resolve({
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? ""),
          code: error ? (typeof error.code === "number" ? error.code : 1) : 0,
          killed: Boolean(error?.killed),
          truncated: false,
        });
      },
    );
  });
}

function git(cwd, ...args) {
  return execFileSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
}

function initRepo(root, name) {
  const repo = path.join(root, name);
  fs.mkdirSync(repo, { recursive: true });
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.email", "test@example.com");
  git(repo, "config", "user.name", "Test");
  git(repo, "config", "core.hooksPath", "/dev/null");
  fs.writeFileSync(path.join(repo, "README.md"), "hello\n");
  git(repo, "add", "README.md");
  git(repo, "commit", "-m", "initial");
  return repo;
}

function initRemotePair(root) {
  const remote = path.join(root, "remote.git");
  execFileSync("git", ["init", "--bare", "--initial-branch=main", remote], { encoding: "utf8" });
  const local = initRepo(root, "local");
  git(local, "remote", "add", "origin", remote);
  git(local, "push", "-u", "origin", "main");
  return { remote, local };
}

function cloneRemote(root, remote, name) {
  const clone = path.join(root, name);
  execFileSync("git", ["clone", remote, clone], { encoding: "utf8" });
  git(clone, "config", "user.email", "test@example.com");
  git(clone, "config", "user.name", "Test");
  git(clone, "config", "core.hooksPath", "/dev/null");
  return clone;
}

test("inferred commit subjects and ownership checks", () => {
  assert.equal(inferCommitType(["docs/a.md", "README.md"]), "docs");
  assert.equal(inferCommitType(["src/bar.test.ts"]), "test");
  assert.equal(inferCommitType(["lib/foo.ts", "src/bar.test.ts"]), "chore");
  assert.equal(inferCommitType(["lib/foo.ts"]), "chore");
  assert.equal(buildAutoCommitMessage(["docs/a.md"]), "docs: auto-commit docs/a.md");
  assert.equal(
    buildAutoCommitMessage(["a.ts", "b.ts", "c.ts", "d.ts"]),
    "chore: auto-commit a.ts, b.ts, c.ts (+1 more)",
  );
  assert.equal(isOwnRemoteUrl("https://github.com/weifengit/pi-web.git", "weifengit"), true);
  assert.equal(isOwnRemoteUrl("git@github.com:weifengit/pi-web.git", "WeiFengIt"), true);
  assert.equal(isOwnRemoteUrl("https://github.com/someone/pi-web.git", "weifengit"), false);
  assert.equal(isOwnRemoteUrl("/tmp/remote.git", null), true);
  assert.equal(isOwnRemoteUrl("C:\\remotes\\pi-web.git", null), true);
  assert.equal(isOwnRemoteUrl("file:///srv/remote.git", null), true);
  assert.equal(isOwnRemoteUrl("https://github.com/weifengit/pi-web.git", null), false);
});

test("the guard switch is stored per repository and is off by default", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-guard-settings-"));
  try {
    const agentDir = path.join(root, "agent");
    const repo = path.join(root, "repo");
    fs.mkdirSync(repo);
    assert.equal(isGitGuardEnabled(repo, agentDir), false);
    assert.equal(setGitGuardEnabled(repo, true, agentDir), true);
    assert.equal(isGitGuardEnabled(repo, agentDir), true);
    const settingsPath = path.join(agentDir, "pi-web-git-guard.json");
    assert.equal(fs.statSync(settingsPath).mode & 0o777, 0o600);
    assert.equal(JSON.parse(fs.readFileSync(settingsPath, "utf8")).repos[fs.realpathSync(repo)], true);
    setGitGuardEnabled(repo, false, agentDir);
    assert.equal(isGitGuardEnabled(repo, agentDir), false);
    assert.deepEqual(JSON.parse(fs.readFileSync(settingsPath, "utf8")).repos, {});
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("prepare pulls fast-forward updates and blocks when behind with dirty work", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-guard-prepare-"));
  try {
    const { remote, local } = initRemotePair(root);
    const other = cloneRemote(root, remote, "other");
    fs.writeFileSync(path.join(other, "README.md"), "remote update\n");
    git(other, "add", "README.md");
    git(other, "commit", "-m", "remote update");
    git(other, "push");

    const pulled = await prepareRepository(testExec, local);
    assert.equal(pulled.code, 0, pulled.output);
    assert.match(pulled.output, /pulled/);
    assert.equal(fs.readFileSync(path.join(local, "README.md"), "utf8"), "remote update\n");

    fs.writeFileSync(path.join(other, "README.md"), "remote update 2\n");
    git(other, "add", "README.md");
    git(other, "commit", "-m", "remote update 2");
    git(other, "push");
    fs.writeFileSync(path.join(local, "README.md"), "dirty local edit\n");

    const blocked = await prepareRepository(testExec, local);
    assert.notEqual(blocked.code, 0);
    assert.match(blocked.output, /DIRTY/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("finish runs the check, commits changed paths and pushes own repositories", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-guard-finish-"));
  try {
    const { remote, local } = initRemotePair(root);
    fs.mkdirSync(path.join(local, "scripts"));
    const checkScript = path.join(local, "scripts", "check.sh");
    fs.writeFileSync(checkScript, "#!/bin/sh\nexit 1\n");
    fs.chmodSync(checkScript, 0o755);
    git(local, "add", "scripts/check.sh");
    git(local, "commit", "-m", "add check script");
    git(local, "push");

    fs.mkdirSync(path.join(local, "docs"), { recursive: true });
    fs.writeFileSync(path.join(local, "docs", "note.md"), "new doc\n");
    const failedCheck = await finishRepository(testExec, local, ["docs/note.md"]);
    assert.notEqual(failedCheck.code, 0);
    assert.match(failedCheck.output, /CHECK_FAILED/);
    assert.equal(git(local, "status", "--porcelain", "-uall").includes("docs/note.md"), true);
    git(local, "reset", "--", "docs/note.md");

    fs.writeFileSync(checkScript, "#!/bin/sh\nexit 0\n");
    git(local, "add", "scripts/check.sh");
    git(local, "commit", "-m", "make check pass");
    git(local, "push");
    git(local, "config", "core.hooksPath", "/dev/null");

    const finished = await finishRepository(testExec, local, ["docs/note.md"]);
    assert.equal(finished.code, 0, finished.output);
    assert.match(finished.output, /已提交并推送 docs: auto-commit docs\/note\.md/);
    assert.equal(git(local, "status", "--porcelain", "-uall"), "");
    const remoteLog = execFileSync("git", ["--git-dir", remote, "log", "-1", "--pretty=%s"], { encoding: "utf8" }).trim();
    assert.equal(remoteLog, "docs: auto-commit docs/note.md");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("finish runs scripts/check.ps1 through PowerShell when present", async (t) => {
  const shells = process.platform === "win32" ? ["powershell", "pwsh"] : ["pwsh"];
  const shell = shells.find((name) => {
    try {
      execFileSync(name, ["-NoProfile", "-Command", "exit 0"], { timeout: 15000, stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  });
  if (!shell) {
    t.skip("PowerShell is not installed");
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-guard-ps1-"));
  try {
    const { local } = initRemotePair(root);
    fs.mkdirSync(path.join(local, "scripts"));
    const checkScript = path.join(local, "scripts", "check.ps1");
    fs.writeFileSync(checkScript, "exit 1\n");
    git(local, "add", "scripts/check.ps1");
    git(local, "commit", "-m", "add check script");
    git(local, "push");

    fs.mkdirSync(path.join(local, "docs"), { recursive: true });
    fs.writeFileSync(path.join(local, "docs", "note.md"), "new doc\n");
    const failedCheck = await finishRepository(testExec, local, ["docs/note.md"]);
    assert.notEqual(failedCheck.code, 0);
    assert.match(failedCheck.output, /CHECK_FAILED scripts\/check\.ps1/);
    assert.equal(git(local, "status", "--porcelain", "-uall").includes("docs/note.md"), true);

    fs.writeFileSync(checkScript, "exit 0\n");
    git(local, "add", "scripts/check.ps1");
    git(local, "commit", "-m", "make check pass");
    git(local, "push");
    git(local, "config", "core.hooksPath", "/dev/null");

    const finished = await finishRepository(testExec, local, ["docs/note.md"]);
    assert.equal(finished.code, 0, finished.output);
    assert.match(finished.output, /已提交并推送 docs: auto-commit docs\/note\.md/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("finish warns about missing version updates and reports version changes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-guard-version-"));
  try {
    const { local } = initRemotePair(root);
    fs.writeFileSync(path.join(local, "package.json"), JSON.stringify({ version: "1.0.0" }, null, 2));
    git(local, "add", "package.json");
    git(local, "commit", "-m", "chore: add package version");
    git(local, "push");
    fs.mkdirSync(path.join(local, "src"));
    fs.writeFileSync(path.join(local, "src", "a.ts"), "export const a = 1;\n");

    const missing = await finishRepository(testExec, local, ["src/a.ts"], { message: "feat(core): add a" });
    assert.equal(missing.code, 0, missing.output);
    assert.match(missing.output, /WARN: feat commit 未更新 package\.json 或 CHANGELOG/);
    assert.match(missing.output, /version: 1\.0\.0 \(unchanged\)/);

    fs.writeFileSync(path.join(local, "src", "a.ts"), "export const a = 2;\n");
    fs.writeFileSync(path.join(local, "package.json"), JSON.stringify({ version: "1.1.0" }, null, 2));
    const bumped = await finishRepository(testExec, local, ["src/a.ts", "package.json"], {
      message: "feat(core): add a and bump version",
    });
    assert.equal(bumped.code, 0, bumped.output);
    assert.doesNotMatch(bumped.output, /WARN: feat commit/);
    assert.match(bumped.output, /version: 1\.0\.0 -> 1\.1\.0/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("the guard pushes release commits and new tags created by the model or release script", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-guard-release-"));
  const previousAgentDir = process.env.PI_CODING_AGENT_DIR;
  try {
    const agentDir = path.join(root, "agent");
    process.env.PI_CODING_AGENT_DIR = agentDir;
    const { remote, local } = initRemotePair(root);
    fs.writeFileSync(path.join(local, "package.json"), JSON.stringify({ version: "0.86.0" }, null, 2));
    git(local, "add", "package.json");
    git(local, "commit", "-m", "chore: add package version");
    git(local, "push");
    git(local, "tag", "old-tag");
    setGitGuardEnabled(local, true, agentDir);

    const handlers = new Map();
    createGitRepoGuardExtension({
      on: (name, handler) => handlers.set(name, handler),
      exec: testExec,
    });
    const notifications = [];
    const ctx = {
      cwd: local,
      hasUI: true,
      ui: { notify: (text) => notifications.push(text) },
    };
    await handlers.get("session_start")({}, ctx);
    await handlers.get("before_agent_start")({ messageType: "user" }, ctx);

    fs.writeFileSync(path.join(local, "package.json"), JSON.stringify({ version: "0.86.1" }, null, 2));
    git(local, "add", "package.json");
    git(local, "commit", "-m", "chore(release): v0.86.1");
    git(local, "tag", "-a", "v0.86.1", "-m", "Release v0.86.1");

    const settled = await handlers.get("agent_before_settle")({ outcome: "completed", entries: [] }, ctx);
    assert.equal(settled, undefined);
    const notified = notifications.join("\n");
    assert.match(notified, /已推送本轮提交 chore\(release\): v0\.86\.1/);
    assert.match(notified, /已推送标签 v0\.86\.1/);

    const remoteLog = execFileSync("git", ["--git-dir", remote, "log", "-1", "--pretty=%s"], { encoding: "utf8" }).trim();
    assert.equal(remoteLog, "chore(release): v0.86.1");
    const remoteTags = execFileSync("git", ["--git-dir", remote, "tag", "--list"], { encoding: "utf8" }).trim();
    assert.equal(remoteTags, "v0.86.1");
    await handlers.get("agent_settled")({ aborted: false }, ctx);
  } finally {
    if (previousAgentDir === undefined) delete process.env.PI_CODING_AGENT_DIR;
    else process.env.PI_CODING_AGENT_DIR = previousAgentDir;
    fs.rmSync(root, { recursive: true, force: true });
  }
});
