import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { GitHubCloneDialog } = await jiti.import("./GitHubCloneDialog.tsx");

const h = React.createElement;
const noop = () => {};

test("the clone dialog shows the target folder, the repository field and a disabled start button", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(GitHubCloneDialog, {
    parentPath: "/work/projects",
    onClose: noop,
    onAdd: noop,
  })));
  assert.match(html, /data-github-clone-dialog="true"/);
  assert.match(html, /Clone from GitHub/);
  assert.match(html, /Clone into: \/work\/projects/);
  assert.match(html, /data-github-clone-url="true"/);
  assert.match(html, /data-github-clone-start="true"[^>]*disabled/);
  assert.match(html, /My repositories/);
});

test("the clone dialog asks for a folder when the picker has none", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(GitHubCloneDialog, {
    parentPath: "",
    onClose: noop,
    onAdd: noop,
  })));
  assert.match(html, /Choose a folder above first/);
});
