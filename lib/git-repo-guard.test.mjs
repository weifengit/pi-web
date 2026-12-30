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
