import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url, { tsconfigPaths: true });
const {
  DEFAULT_SOUND_SETTINGS,
  SOUND_ENABLED_STORAGE_KEY,
  SOUND_SETTINGS_STORAGE_KEY,
  loadSoundSettings,
  normalizeSoundSettings,
  saveSoundSettings,
  soundDurationMs,
} = await jiti.import("./sound-settings.ts");

test("defaults to the old on/off key when no settings object exists", () => {
  const storage = new Map([["pi-sound-enabled", "false"]]);
  const settings = loadSoundSettings({ getItem: (key) => storage.get(key) ?? null });
  assert.equal(settings.enabled, false);
  assert.equal(settings.doneId, "dingdong");
  assert.equal(settings.failId, "alarm");
  const empty = loadSoundSettings({ getItem: () => null });
  assert.deepEqual(empty, DEFAULT_SOUND_SETTINGS);
});

test("clamps volume and custom minutes, ignores unknown sound and duration ids", () => {
  const settings = normalizeSoundSettings({
    enabled: false,
    volume: 3,
    doneId: "nope",
    failId: "beep",
    duration: "custom",
    customMinutes: 999,
  });
  assert.deepEqual(settings, {
    enabled: false,
    volume: 1,
    doneId: "dingdong",
    failId: "beep",
    duration: "custom",
    customMinutes: 180,
  });
  assert.equal(normalizeSoundSettings({ volume: -1 }).volume, 0);
  assert.equal(normalizeSoundSettings({ duration: "weird" }).duration, "once");
});

test("saves both the settings object and the legacy toggle key", () => {
  const map = new Map();
  saveSoundSettings({ ...DEFAULT_SOUND_SETTINGS, enabled: false, volume: 0.4, duration: "minute" }, {
    setItem: (key, value) => { map.set(key, value); },
  });
  assert.equal(map.get(SOUND_ENABLED_STORAGE_KEY), "false");
  assert.deepEqual(JSON.parse(map.get(SOUND_SETTINGS_STORAGE_KEY)), {
    ...DEFAULT_SOUND_SETTINGS,
    enabled: false,
    volume: 0.4,
    duration: "minute",
  });
  assert.equal(loadSoundSettings({ getItem: (key) => map.get(key) ?? null }).volume, 0.4);
});

test("duration maps to 0 for once, Infinity for forever, and minutes for the rest", () => {
  assert.equal(soundDurationMs({ duration: "once", customMinutes: 5 }), 0);
  assert.equal(soundDurationMs({ duration: "minute", customMinutes: 5 }), 60_000);
  assert.equal(soundDurationMs({ duration: "forever", customMinutes: 5 }), Infinity);
  assert.equal(soundDurationMs({ duration: "custom", customMinutes: 3 }), 180_000);
});
