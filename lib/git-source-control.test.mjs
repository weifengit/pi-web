import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { getGitCommit, getGitOverview, isValidBranchName, isValidCommitHash, repoRelativePath, runGitOperation, cleanGitError } = await jiti.import("./git-source-control.ts");

test("branch names and staged paths are checked before reaching git", () => {
  assert.equal(isValidBranchName("feature/login"), true);
  assert.equal(isValidBranchName("main"), true);
  for (const bad of ["", "  ", "-x", "a b", "a..b", "x.lock", "/x", "@{u}", "HEAD", "a~b"]) {
    assert.equal(isValidBranchName(bad), false, bad);
  }
  assert.equal(repoRelativePath("/work/alpha", "/work/alpha/src/a.ts"), "src/a.ts");
  assert.equal(repoRelativePath("/work/alpha", "/work/alpha/.git/config"), null);
  assert.equal(repoRelativePath("/work/alpha", "/etc/passwd"), null);
  assert.equal(repoRelativePath("/work/alpha", "relative.ts"), null);
  assert.equal(cleanGitError({ stderr: "hint: x\nfatal: not a git repository\nerror: y\n" }), "not a git repository");
});

test("a repository's changes, commits, branches and staging round-trip through git", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-sc-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "core.hooksPath", "/dev/null");
  fs.writeFileSync(path.join(root, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-m", "initial");
  fs.appendFileSync(path.join(root, "a.txt"), "two\n");
  fs.writeFileSync(path.join(root, "b.txt"), "new\n");

  const overview = await getGitOverview(root);
  assert.equal(overview.isGitRepository, true);
  assert.equal(overview.branch, "main");
  assert.deepEqual(overview.branches, ["main"]);
  assert.equal(overview.commits[0].subject, "initial");
  assert.deepEqual(overview.remotes, []);

  const a = path.join(root, "a.txt");
  await runGitOperation(root, "stage", { paths: [a] });
  const staged = git("status", "--porcelain", "-z");
  assert.match(staged, /M  a\.txt/);
  assert.match(staged, /\?\? b\.txt/);
  await runGitOperation(root, "unstage", { paths: [a] });
  assert.match(git("status", "--porcelain"), /^ M a\.txt/m);

  await runGitOperation(root, "stage", {});
  await assert.rejects(runGitOperation(root, "commit", { message: "   " }), /Enter a commit message/);
  await runGitOperation(root, "commit", { message: "second" });
  assert.equal((await getGitOverview(root)).commits[0].subject, "second");

  await runGitOperation(root, "createBranch", { name: "feature/x" });
  assert.equal((await getGitOverview(root)).branch, "feature/x");
  await runGitOperation(root, "switchBranch", { name: "main" });
  assert.equal((await getGitOverview(root)).branch, "main");
  await assert.rejects(runGitOperation(root, "createBranch", { name: "-bad" }), /Invalid branch name/);
  await assert.rejects(runGitOperation(root, "stage", { paths: ["/etc/passwd"] }), /Path outside the repository/);
  await assert.rejects(runGitOperation(root, "push", {}), /No upstream branch to push to/);
  fs.rmSync(root, { recursive: true, force: true });
});

test("discard restores tracked files and removes untracked ones", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-discard-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "core.hooksPath", "/dev/null");
  git("config", "core.autocrlf", "false");
  fs.writeFileSync(path.join(root, "a.txt"), "one\n");
  git("add", "a.txt");
  git("commit", "-m", "initial");

  const a = path.join(root, "a.txt");
  const b = path.join(root, "b.txt");
  fs.writeFileSync(a, "changed\n");
  fs.writeFileSync(b, "new\n");
  await runGitOperation(root, "discard", { paths: [a] });
  assert.equal(fs.readFileSync(a, "utf8"), "one\n");
  await runGitOperation(root, "discard", { paths: [b] });
  assert.equal(fs.existsSync(b), false);

  // A staged modification is put back to HEAD too.
  fs.writeFileSync(a, "staged\n");
  git("add", "a.txt");
  await runGitOperation(root, "discard", { paths: [a] });
  assert.equal(fs.readFileSync(a, "utf8"), "one\n");
  assert.equal(git("status", "--porcelain"), "");

  await assert.rejects(runGitOperation(root, "discard", { paths: [] }), /No paths to discard/);
  await assert.rejects(runGitOperation(root, "discard", { paths: ["/etc/passwd"] }), /Path outside the repository/);
});

test("a commit's changed files include renames and per-file line counts", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-git-commit-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync("git", ["-C", root, ...args], { encoding: "utf8" });
  git("init", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "core.hooksPath", "/dev/null");
  fs.writeFileSync(path.join(root, "keep.txt"), "one\n");
  fs.writeFileSync(path.join(root, "old.txt"), "moved\n");
  git("add", "-A");
  git("commit", "-m", "base");
  fs.appendFileSync(path.join(root, "keep.txt"), "two\nthree\n");
  fs.writeFileSync(path.join(root, "added.txt"), "new\n");
  git("mv", "old.txt", "new.txt");
  fs.appendFileSync(path.join(root, "new.txt"), "more\n");
  git("add", "-A");
  git("commit", "-m", "second");

  const overview = await getGitOverview(root);
  const hash = overview.commits[0].hash;
  assert.equal(isValidCommitHash(hash), true);
  assert.equal(isValidCommitHash("--help"), false);
  const detail = await getGitCommit(root, hash);
  assert.equal(detail.hash, hash);
  assert.equal(detail.shortHash, hash.slice(0, 7));
  const byPath = new Map(detail.files.map((file) => [file.path, file]));
  assert.deepEqual([...byPath.keys()].sort(), ["added.txt", "keep.txt", "new.txt"]);
  assert.equal(byPath.get("keep.txt")?.code, "M");
  assert.equal(byPath.get("keep.txt")?.additions, 2);
  assert.equal(byPath.get("added.txt")?.code, "A");
  assert.equal(byPath.get("new.txt")?.code, "R");
  assert.equal(byPath.get("new.txt")?.oldFilePath, path.join(fs.realpathSync(root), "old.txt"));
  assert.equal(byPath.get("new.txt")?.additions, 1);

  await assert.rejects(getGitCommit(root, "deadbeef"), /Unknown commit/);
  await assert.rejects(getGitCommit(root, "--no-patch"), /Invalid commit hash/);
});
