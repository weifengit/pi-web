import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const { buildCommitMessagePrompt, parseGeneratedCommitMessage } = await jiti.import("./git-commit-message.ts");

test("generated commit messages are cleaned from fences, labels and quotes", () => {
  assert.equal(parseGeneratedCommitMessage("feat: add commit message button"), "feat: add commit message button");
  assert.equal(
    parseGeneratedCommitMessage("```text\nfix: handle empty repo\n\nKeep the dialog open.\n```"),
    "fix: handle empty repo\n\nKeep the dialog open.",
  );
  assert.equal(parseGeneratedCommitMessage("Commit message: `chore: update icons`"), "chore: update icons");
  assert.equal(parseGeneratedCommitMessage('{"message":"docs: explain git panel"}'), "docs: explain git panel");
  assert.throws(() => parseGeneratedCommitMessage("```\n\n```"));
});

test("the prompt includes status, diff stat, diff and recent style", () => {
  const prompt = buildCommitMessagePrompt({
    repositoryRoot: "/work/alpha",
    branch: "main",
    staged: true,
    status: ["M  src/a.ts", "?? src/b.ts"],
    diffStat: " src/a.ts | 2 +-",
    diff: "diff --git a/src/a.ts b/src/a.ts\n+const a = 1;",
    recentCommits: ["feat: add panel", "fix: keep scrollbar hidden"],
  });
  assert.match(prompt, /Branch: main/);
  assert.match(prompt, /staged changes/);
  assert.match(prompt, /M {2}src\/a\.ts/);
  assert.match(prompt, /\+const a = 1;/);
  assert.match(prompt, /fix: keep scrollbar hidden/);
  assert.match(prompt, /Return only the commit message/);
});
