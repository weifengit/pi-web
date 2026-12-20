import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  buildSearchRegExp,
  fileMatchesFilters,
  replaceInWorkspace,
  SearchError,
  searchWorkspace,
} = await jiti.import("./workspace-search.ts");

function makeRoot(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "pi-web-search-")));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const allow = () => {
    globalThis.__piAllowedRootsCache = {
      roots: new Set([root]),
      expiresAt: Date.now() + 60_000,
    };
  };
  allow();
  return root;
}

function write(root, relative, content) {
  const target = path.join(root, relative);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content);
  return target;
}

test("searches file contents case-insensitively by default, with flags and filters", async (t) => {
  const root = makeRoot(t);
  write(root, "src/a.ts", "const needle = 1;\n// NEEDLE here\n");
  write(root, "src/b.js", "function needle() {}\n");
  write(root, "docs/note.md", "needle in docs\n");
  write(root, "node_modules/dep.js", "needle hidden\n");
  write(root, "src/binary.bin", Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from("needle")]));
  write(root, "src/need.ts", "needle only once\n");

  const all = await searchWorkspace(root, "needle");
  assert.deepEqual(all.files.map((file) => file.path).sort(), ["docs/note.md", "src/a.ts", "src/b.js", "src/need.ts"]);
  assert.equal(all.totalMatches, 5);
  assert.equal(all.totalFiles, 4);
  assert.equal(all.truncated, false);
  const aFile = all.files.find((file) => file.path === "src/a.ts");
  assert.equal(aFile.matches.length, 2);
  assert.equal(aFile.matches[0].line, 1);
  assert.equal(aFile.matches[1].line, 2);
  const range = aFile.matches[0].ranges[0];
  assert.equal(aFile.matches[0].text.slice(range.start, range.end), "needle");

  const caseSensitive = await searchWorkspace(root, "needle", { matchCase: true });
  assert.deepEqual(caseSensitive.files.map((file) => file.path).sort(), ["docs/note.md", "src/a.ts", "src/b.js", "src/need.ts"]);
  assert.equal(caseSensitive.totalMatches, 4, "line 2's NEEDLE is skipped");

  const wholeWord = await searchWorkspace(root, "need", { wholeWord: true });
  assert.equal(wholeWord.totalMatches, 0, "a longer word does not match");

  const regex = await searchWorkspace(root, "needle\\s*=\\s*\\d", { regex: true });
  assert.deepEqual(regex.files.map((file) => file.path), ["src/a.ts"]);
  assert.equal(regex.totalMatches, 1);

  const included = await searchWorkspace(root, "needle", { include: "src,*.md" });
  assert.deepEqual(included.files.map((file) => file.path).sort(), ["docs/note.md", "src/a.ts", "src/b.js", "src/need.ts"]);

  const filtered = await searchWorkspace(root, "needle", { include: "src,*.md", exclude: "docs,*.js" });
  assert.deepEqual(filtered.files.map((file) => file.path).sort(), ["src/a.ts", "src/need.ts"]);
});

test("glob filters match directories, extensions and wildcards", () => {
  assert.equal(fileMatchesFilters("src/app.ts", { include: "src" }), true);
  assert.equal(fileMatchesFilters("src/app.ts", { include: "*.ts" }), true);
  assert.equal(fileMatchesFilters("src/app.test.ts", { exclude: "*.test.*" }), false);
  assert.equal(fileMatchesFilters("docs/readme.md", { exclude: "docs" }), false);
  assert.equal(fileMatchesFilters("src/deep/app.min.js", { exclude: "**/*.min.js" }), false);
  assert.equal(fileMatchesFilters("a.ts", { include: ".ts" }), true);
  assert.equal(fileMatchesFilters("a.md", { include: ".ts" }), false);
});

test("an invalid regular expression is a 400 error", () => {
  assert.throws(() => buildSearchRegExp("(", { regex: true }), (error) => error instanceof SearchError && error.status === 400);
  assert.throws(() => buildSearchRegExp("", {}), (error) => error instanceof SearchError && error.status === 400);
});

test("replaces every match in the filtered files, keeping literal replacements literal", async (t) => {
  const root = makeRoot(t);
  const a = write(root, "src/a.txt", "foo foo foo\nFOO bar\n");
  const b = write(root, "src/b.txt", "foo\n");
  const docs = write(root, "docs/c.txt", "foo\n");
  const binary = write(root, "src/binary.bin", Buffer.concat([Buffer.from([0]), Buffer.from("foo")]));

  const result = await replaceInWorkspace(root, "foo", "$&x", { include: "src" });
  assert.deepEqual([...result.replacedFiles].sort(), ["src/a.txt", "src/b.txt"]);
  assert.equal(result.replacedMatches, 5);
  assert.equal(fs.readFileSync(a, "utf8"), "$&x $&x $&x\n$&x bar\n");
  assert.equal(fs.readFileSync(b, "utf8"), "$&x\n");
  assert.equal(fs.readFileSync(docs, "utf8"), "foo\n", "outside include stays");
  assert.equal(fs.readFileSync(binary).includes(Buffer.from("foo")), true, "binary files are skipped");
});

test("a regex replacement expands capture groups", async (t) => {
  const root = makeRoot(t);
  const file = write(root, "a.txt", "one two one two\n");
  const result = await replaceInWorkspace(root, "(one) (two)", "$2 $1", { regex: true });
  assert.equal(result.replacedMatches, 2);
  assert.equal(fs.readFileSync(file, "utf8"), "two one two one\n");
});
