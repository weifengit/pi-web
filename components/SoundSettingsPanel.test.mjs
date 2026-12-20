import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { jsx: { runtime: "automatic" }, tsconfigPaths: true });
const React = await jiti.import("react");
const { renderToStaticMarkup } = await jiti.import("react-dom/server");
const { I18nProvider } = await jiti.import("@/hooks/useI18n");
const { SoundSettingsPanel } = await jiti.import("./SoundSettingsPanel.tsx");
const { DEFAULT_SOUND_SETTINGS } = await jiti.import("@/lib/sound-settings.ts");

const h = React.createElement;
const noop = () => {};

test("sound settings show the switch, volume, completion/interruption sounds and duration", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SoundSettingsPanel, {
    settings: DEFAULT_SOUND_SETTINGS,
    playingRole: null,
    onChange: noop,
    onPreview: noop,
    onStop: noop,
  })));
  assert.match(html, /role="dialog" aria-label="Sound settings"/);
  assert.match(html, /role="switch" aria-checked="true" aria-label="Sound"/);
  assert.match(html, /aria-label="Volume"/);
  assert.match(html, /aria-label="Done"/);
  assert.match(html, /aria-label="Interrupted"/);
  assert.match(html, /aria-label="Duration"/);
  assert.match(html, /Ding-dong doorbell/);
  assert.match(html, /Short alarm/);
  assert.match(html, /Once/);
  assert.match(html, /title="Preview completion sound"/);
  assert.match(html, /title="Preview interruption sound"/);
  assert.match(html, /title="Stop sound"/);
  assert.doesNotMatch(html, /type="number"/);
});

test("custom duration reveals the minutes field and a disabled switch dims previews", () => {
  const html = renderToStaticMarkup(h(I18nProvider, null, h(SoundSettingsPanel, {
    settings: { ...DEFAULT_SOUND_SETTINGS, enabled: false, duration: "custom", customMinutes: 7, doneId: "muted" },
    playingRole: "fail",
    onChange: noop,
    onPreview: noop,
    onStop: noop,
  })));
  assert.match(html, /role="switch" aria-checked="false"/);
  assert.match(html, /type="number"[^>]*value="7"/);
  assert.match(html, /aria-label="min"/);
  assert.match(html, /disabled="" title="Preview completion sound"/);
  assert.match(html, /disabled="" title="Preview interruption sound"/);
});
