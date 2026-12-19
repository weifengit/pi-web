import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { getGitOverview, isValidBranchName, repoRelativePath, runGitOperation, cleanGitError } = await jiti.import("./git-source-control.ts");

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
