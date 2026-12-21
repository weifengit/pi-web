import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { normalizeCloneUrl, deriveRepoName, isGitHubHttpsUrl } = await jiti.import("./github-url.ts");

test("repository addresses accept https and git@ forms and reject anything git could read as an option", () => {
  assert.deepEqual(normalizeCloneUrl("https://github.com/user/repo.git"), { url: "https://github.com/user/repo.git" });
  assert.deepEqual(normalizeCloneUrl("  https://gitlab.example.com/group/repo  "), { url: "https://gitlab.example.com/group/repo" });
  assert.deepEqual(normalizeCloneUrl("git@github.com:user/repo.git"), { url: "git@github.com:user/repo.git" });

  for (const bad of [
    "",
    "   ",
    "-uhttps://github.com/user/repo.git",
    "http://github.com/user/repo.git",
    "ssh://git@github.com/user/repo.git",
    "file:///tmp/repo",
    "https://github.com/user/repo with space",
    "git@github.com:",
    `https://github.com/${"a".repeat(2050)}`,
  ]) {
    assert.equal("error" in normalizeCloneUrl(bad), true, bad);
  }
});

test("the default folder name drops the .git suffix and keeps the repository name", () => {
  assert.equal(deriveRepoName("https://github.com/user/pi-web.git"), "pi-web");
  assert.equal(deriveRepoName("https://github.com/user/pi-web/"), "pi-web");
  assert.equal(deriveRepoName("https://github.com/user/pi-web?tab=readme"), "pi-web");
  assert.equal(deriveRepoName("git@github.com:user/pi-web.git"), "pi-web");
  assert.equal(deriveRepoName(""), "repo");
});

test("only github.com https addresses count as GitHub clones", () => {
  assert.equal(isGitHubHttpsUrl("https://github.com/user/repo.git"), true);
  assert.equal(isGitHubHttpsUrl("https://www.github.com/user/repo.git"), true);
  assert.equal(isGitHubHttpsUrl("https://github.com.evil.example/user/repo.git"), false);
  assert.equal(isGitHubHttpsUrl("https://gitlab.com/user/repo.git"), false);
  assert.equal(isGitHubHttpsUrl("git@github.com:user/repo.git"), false);
});
