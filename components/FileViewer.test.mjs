import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { DiffView, SplitDiffView, buildSplitModel, splitRowAt, splitSideScroll, splitLeftWidth, highlightedSourceView, lightweightSourceRows } = await jiti.import("./FileViewer.tsx");
const {
  FILE_CODE_STYLE,
  FILE_LINE_NUMBER_STYLE,
  FILE_PINNED_LINE_NUMBER_STYLE,
  SOURCE_HIGHLIGHT_MAX_LINES,
  fileHasPreview,
  fileSourceView,
} = await jiti.import("@/lib/file-viewer-source");
const { HTML_PREVIEW_MAX_BYTES } = await jiti.import("@/lib/file-types");

const source = await readFile(new URL("./FileViewer.tsx", import.meta.url), "utf8");

/**
 * TextFileViewer's source views for a loaded file, without mounting the
 * file-fetching component: the lightweight rows (null when the file does not
 * take them) and the highlighted element.
 */
function render(data, displayMode, hasGitDiff = false, isDeletedDiff = false, wrapLines = false, filePath = "/tmp/file.txt", targetLines = undefined) {
  const sourceLines = data.content.split("\n");
  const { language, useLightweightSource } = fileSourceView({ data, filePath, displayMode, hasGitDiff, isDeletedDiff, lineCount: sourceLines.length });
  return {
    lightweightSourceLines: useLightweightSource ? lightweightSourceRows(sourceLines, targetLines, wrapLines) : null,
    highlightedSource: highlightedSourceView({ content: data.content, language, prismReady: true, isDark: false, wrapLines, targetLines }),
  };
}

/** The element tree a component returns, its hooks run inside a real render. */
function elementOf(Component, props) {
  let tree;
  function Capture() {
    tree = Component(props);
    return null;
  }
  renderToStaticMarkup(React.createElement(I18nProvider, null, React.createElement(Capture)));
  return tree;
}

test("lightweight source rows are skipped for highlighted, diff, and preview views", () => {
  // Execute the source-view calculations without mounting the file-fetching component.
  const rows = (...args) => render(...args).lightweightSourceLines;
  const large = { content: "line\n".repeat(1_000), language: "text" };

  assert.equal(rows({ ...large, content: "line\n".repeat(999) }, "source"), null);
  assert.equal(rows(large, "diff", true), null);
  assert.equal(rows(large, "source", true, true), null);
  for (const language of ["html", "markdown"]) {
    assert.equal(rows({ ...large, language }, "preview"), null);
  }
  // A CSV/TSV table previews a loaded prefix too; markdown waits for the whole file.
  assert.equal(rows({ ...large, truncated: true }, "preview", false, false, false, "/tmp/data.csv"), null);
  // A binary file has no Preview, whatever its extension (#1401).
  assert.equal(rows({ ...large, binary: true }, "preview", false, false, false, "/tmp/data.csv").length, 1_001);
  assert.equal(rows({ ...large, language: "html", binary: true }, "preview").length, 1_001);
  assert.equal(rows({ ...large, language: "markdown", truncated: true }, "preview").length, 1_001);
  // A partly loaded HTML file previews too: the preview fetches it whole.
  assert.equal(rows({ ...large, language: "html", truncated: true, size: 900 * 1024 }, "preview"), null);
  for (const mode of ["source", "diff", "preview"]) {
    const modeRows = rows(large, mode);
    assert.equal(modeRows.length, 1_001, `${mode} must retain its source fallback`);
    assert.equal(modeRows[0].props["data-line-number"], 1);
    assert.equal(modeRows[0].props.children[1].props.children, "line");
  }
  assert.equal(rows(large, "source", false, false, true)[0].props.children[1].props.style.whiteSpace, "pre-wrap");

  // A link's lines are marked, and only those.
  const marked = rows({ ...large, content: "line\n".repeat(1_200) }, "source", false, false, false, "/tmp/file.txt", { start: 10, end: 12 })
    .filter((row) => row.props.className.includes("is-link-target"))
    .map((row) => row.props["data-line-number"]);
  assert.deepEqual(marked, [10, 11, 12]);
});

test("the diff view wraps when the viewer wraps, and the key reaches the diff", () => {
  const diffView = source.slice(source.indexOf("function DiffView"), source.indexOf("function ImageViewer"));
  assert.notEqual(source.indexOf("function DiffView"), -1);

  // Wrapped: the box stops being the widest line's width and the row's text
  // column gives way instead of pushing a horizontal scrollbar.
  assert.match(diffView, /width: wrapLines \? "100%" : "max-content"/);
  assert.match(diffView, /whiteSpace: wrapLines \? "pre-wrap" : "pre"/);
  assert.match(diffView, /overflowWrap: wrapLines \? "anywhere" : "normal"/);
  assert.match(diffView, /flexShrink: wrapLines \? 1 : 0/);
  // Unwrapped stays exactly as before: one line per row, sideways scroll. The
  // +/- marker column never shrinks either way.
  assert.match(diffView, /padding: "0 6px",[\s\S]{0,160}flexShrink: 0/);
  assert.match(source, /<MemoizedDiffView[\s\S]{0,200}patch=\{gitDiff\.patch!\}[\s\S]{0,200}wrapLines=\{wrapLines\}[\s\S]{0,200}language=\{language\}[\s\S]{0,200}prismReady=\{prismReady\}[\s\S]{0,200}isDark=\{isDark\}[\s\S]{0,200}\/>/);

  // The wrap control is offered for the diff, the source and the editor, never
  // for a rendered preview (markdown, HTML, table), where there are no lines to wrap.
  assert.match(source, /\(editing \|\| effectiveDisplayMode === "source"\) && !isBinary/);
});

test("a highlighted diff line keeps the row's line box, wrap and background", () => {
  const lineCode = source.slice(source.indexOf("function DiffLineCode"), source.indexOf("function DiffView"));
  assert.notEqual(source.indexOf("function DiffLineCode"), -1);
  const customStyle = lineCode.slice(lineCode.indexOf("customStyle={{"), lineCode.indexOf("}}", lineCode.indexOf("customStyle={{")));
  // The theme's <pre> rules land on the inline wrapper: vs draws a border, both
  // set their own font and `white-space: pre`, which grew every row by a pixel
  // or two and kept a wrapped long line on one row.
  for (const rule of [/border: 0/, /fontFamily: "inherit"/, /lineHeight: "inherit"/, /whiteSpace: "inherit"/]) {
    assert.match(customStyle, rule);
  }
  // vs colors <pre> with backgroundColor: the shorthand beside it left a white
  // box behind each line after a dark-to-light switch (as #1060 in the source view).
  assert.match(customStyle, /backgroundColor: "transparent"/);
  assert.doesNotMatch(customStyle, /\bbackground:/);
  // The code span's own white-space comes from the highlighter.
  assert.match(lineCode, /wrapLongLines=\{wrapLines\}/);
  // Unrelated renders reuse the tokens instead of running Prism on every line.
  assert.match(source, /const DiffLineCode = memo\(function DiffLineCode/);
  assert.match(source, /const MemoizedDiffView = memo\(DiffView\);/);
});

test("partly loaded HTML previews up to the HTML cap; partly loaded markdown does not", () => {
  const hasPreview = (data, isHtml, isMarkdown, isDelimitedTable, cap) => {
    assert.equal(cap, HTML_PREVIEW_MAX_BYTES);
    return fileHasPreview(data, isHtml, isMarkdown, isDelimitedTable);
  };
  const cap = 10 * 1024 * 1024;
  const partial = { truncated: true, size: 900 * 1024 };

  assert.equal(hasPreview(partial, true, false, false, cap), true);
  assert.equal(hasPreview({ ...partial, size: cap + 1 }, true, false, false, cap), false);
  assert.equal(hasPreview({ truncated: false, size: cap + 1 }, true, false, false, cap), true);
  assert.equal(hasPreview(partial, false, true, false, cap), false);
  assert.equal(hasPreview({ ...partial, size: cap + 1 }, false, false, true, cap), true);
});

test("the line-number gutter is pinned only in views of at most SOURCE_HIGHLIGHT_MAX_LINES rows", () => {
  // Use the module's own style constants (the numbers in the highlighted, plain
  // and diff views all come from these), the highlighted and lightweight source
  // elements and the Diff view's rows, instead of matching the component's text.
  const [codeStyle, gutterStyle, pinnedStyle, maxRows] = [FILE_CODE_STYLE, FILE_LINE_NUMBER_STYLE, FILE_PINNED_LINE_NUMBER_STYLE, SOURCE_HIGHLIGHT_MAX_LINES];

  // Build the source views without mounting the file-fetching component, with
  // the real gutter styles in place.
  const { lightweightSourceLines: rows, highlightedSource } = render({ content: "line\n".repeat(1_000), language: "text" }, "source");
  const numberStyle = rows[0].props.children[0].props.style;
  // The Diff view's first row number, with every row an added line.
  const diffNumberStyle = (rowCount) => {
    const patch = [
      "--- a/file.txt",
      "+++ b/file.txt",
      `@@ -0,0 +1,${rowCount} @@`,
      ...Array.from({ length: rowCount }, () => "+line"),
    ].join("\n");
    return elementOf(DiffView, { patch, wrapLines: false }).props.children[0].props.children[0].props.children[0].props.style;
  };

  // The pinned gutter is the same column, pinned to the left edge of the
  // viewer's `overflow: auto` content box above the tokens that slide behind it.
  for (const [key, value] of Object.entries(gutterStyle)) assert.equal(pinnedStyle[key], value, key);
  assert.equal(pinnedStyle.position, "sticky");
  assert.equal(pinnedStyle.left, 0);
  assert.ok(pinnedStyle.zIndex >= 1, "the pinned gutter must stack above the scrolling text");
  // Views of at most SOURCE_HIGHLIGHT_MAX_LINES rows pin it: the highlighted
  // Source view (never longer) and a diff up to that many rows.
  assert.deepEqual(highlightedSource.props.lineNumberStyle, pinnedStyle);
  assert.equal(diffNumberStyle(maxRows).position, pinnedStyle.position);
  assert.equal(diffNumberStyle(maxRows + 1).position, gutterStyle.position);
  // A diff's gutter sits on the hunk band instead of painting its own panel.
  assert.equal(diffNumberStyle(maxRows).background, "transparent");
  // The plain fallback has more rows than that by definition, and the browser
  // repositions every sticky cell on each scroll: its numbers stay unpinned.
  assert.equal(numberStyle, gutterStyle);
  assert.equal(numberStyle.position, undefined);

  // The gutter repeats the code line's height in px, so a code-font change
  // without it puts the numbers off the line boxes they belong to.
  assert.equal(parseFloat(numberStyle.lineHeight), Number((codeStyle.fontSize * codeStyle.lineHeight).toFixed(1)));
});

test("the split diff sets each old line beside the line that replaced it", () => {
  const patch = [
    "--- a/app.ts",
    "+++ b/app.ts",
    "@@ -1,3 +1,4 @@",
    " keep",
    "-old one",
    "-old two",
    "+new one",
    "+new two",
    "+added",
    " end",
  ].join("\n");
  const view = elementOf(SplitDiffView, { patch, language: "text", prismReady: false, isDark: false });
  const elements = [];
  const walk = (node) => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) { node.forEach(walk); return; }
    elements.push(node);
    walk(node.props?.children);
  };
  walk(view);
  const withClass = (token) => elements.filter((node) => typeof node.props?.className === "string" && node.props.className.split(" ").includes(token));
  const textOfRow = (row, token) => {
    const children = Array.isArray(row.props.children) ? row.props.children.flat() : [row.props.children];
    const cell = children.find((child) => child?.props?.className === token);
    const track = cell?.props?.children;
    return track?.props?.className === "file-diff-code-track" ? track.props.children : track;
  };
  const leftRows = withClass("file-diff-split-row").filter((node) => node.props.className.includes("is-left") && !node.props.className.includes("is-fold"));
  const rightRows = withClass("file-diff-split-row").filter((node) => node.props.className.includes("is-right") && !node.props.className.includes("is-fold"));
  assert.deepEqual(leftRows.map((row) => textOfRow(row, "file-diff-split-code")), ["keep", "old one", "old two", "end"]);
  assert.deepEqual(rightRows.map((row) => textOfRow(row, "file-diff-split-code")), ["keep", "new one", "new two", "added", "end"]);
  // Separate rows per side: the longer new side has no placeholder rows in the old side.
  assert.equal(leftRows.length, 4);
  assert.equal(rightRows.length, 5);
  // One curved ribbon shape per hunk, tagged with the hunk kind.
  const ribbons = withClass("file-diff-ribbon-shape");
  assert.equal(ribbons.length, 1);
  assert.equal(ribbons[0].props["data-kind"], "modified");
  // The shared scroll box holds a sticky viewport with the two translated columns.
  assert.equal(withClass("file-diff-split-scroll").length, 1);
  assert.equal(withClass("file-diff-split-side").length, 2);
});

test("split scroll maps shared positions across hunks like Winc", () => {
  const patch = [
    "--- a/app.ts",
    "+++ b/app.ts",
    "@@ -1,2 +1,3 @@",
    "-old one",
    "-old two",
    "+new one",
    "+new two",
    "+added",
  ].join("\n");
  const model = buildSplitModel(patch);
  assert.equal(model.hunks.length, 1);
  assert.equal(model.leftRows.length, 2);
  assert.equal(model.rightRows.length, 3);
  // The shorter side moves proportionally through the longer side's span.
  assert.equal(splitRowAt(model.knots, "left", 1.5), 1);
  assert.equal(splitRowAt(model.knots, "right", 1.5), 1.5);
  assert.equal(splitRowAt(model.knots, "left", 3), 2);
  assert.equal(splitRowAt(model.knots, "right", 3), 3);
  // At mid-hunk both sides align on the viewport anchor while scrolling at different speeds.
  assert.equal(splitSideScroll(model.knots, "left", 2, 1.5, 4), 0.5);
  assert.equal(splitSideScroll(model.knots, "right", 3, 1.5, 4), 1.5);
});

test("the diff keeps both compare panes visible and the center ribbon resizes them", () => {
  // The narrow right panel still gets a two-pane split, scaling both sides to fit.
  assert.match(source, /const diffLayout: DiffLayout = "split";/);
  assert.doesNotMatch(source, /useDiffLayout/);
  assert.match(source, /<MemoizedDiffView[\s\S]{0,400}layout=\{diffLayout\}[\s\S]{0,40}\/>/);
  assert.match(source, /role="separator"/);
  assert.match(source, /setSplitShare\(bounded \/ drag\.free\)/);
  assert.match(source, /gridTemplateColumns: viewport\.width > 0 \? `\$\{leftSideWidth\}px \$\{SPLIT_DIFF_RIBBON_WIDTH\}px \$\{rightSideWidth\}px`/);
  // Code tracks shift together for the shared horizontal scroll; gutter and ribbon stay fixed.
  assert.match(source, /file-diff-code-track/);
  assert.match(source, /--file-diff-hscroll/);
  // Winc's pane-width rule: share clamped to 120px minimums, equal halves below 240px.
  assert.equal(splitLeftWidth(0, null), 0);
  assert.equal(splitLeftWidth(240, null), 120);
  assert.equal(splitLeftWidth(400, null), 200);
  assert.equal(splitLeftWidth(400, 0.25), 120);
  assert.equal(splitLeftWidth(400, 0.9), 280);
  assert.equal(splitLeftWidth(200, null), 100);
});

test("a link's chunks stop loading by themselves once one fails", () => {
  // Each failed chunk ends `loadingMore`, which re-runs the effect at the same
  // offset: without the error guard it asked hundreds of times a second.
  const effect = source.match(/\/\/ Load more by itself[\s\S]*?\}, \[[^\]]*\]\);/)?.[0];
  assert.ok(effect, "the auto-load effect is found");
  assert.match(effect, /if \([^)]*\berror\b[^)]*\) return;/);
  assert.match(effect, /\}, \[[^\]]*\berror\b[^\]]*\]\);$/);
});
