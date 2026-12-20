import type { MessageKey } from "./i18n/types";

/** The completion / attention sounds a reader can pick. */
export type SoundId = "dingdong" | "chime" | "beep" | "alarm" | "muted";
/** Which outcome a sound belongs to. */
export type SoundRole = "done" | "fail";
/** How long an alert keeps sounding: once, one minute, until stopped, or N minutes. */
export type SoundDuration = "once" | "minute" | "forever" | "custom";

export interface SoundSettings {
  enabled: boolean;
  /** 0..1 */
  volume: number;
  doneId: SoundId;
  failId: SoundId;
  duration: SoundDuration;
  /** duration === "custom": minutes, 1..180 */
  customMinutes: number;
}

export const SOUND_SETTINGS_STORAGE_KEY = "pi-sound-settings";
/** The old on/off key: kept in step so older builds and the composer's toggle agree. */
export const SOUND_ENABLED_STORAGE_KEY = "pi-sound-enabled";

export const SOUND_OPTIONS: ReadonlyArray<{ id: SoundId; labelKey: MessageKey }> = [
  { id: "dingdong", labelKey: "sound.option.dingdong" },
  { id: "chime", labelKey: "sound.option.chime" },
  { id: "beep", labelKey: "sound.option.beep" },
  { id: "alarm", labelKey: "sound.option.alarm" },
  { id: "muted", labelKey: "sound.option.muted" },
];

export const SOUND_DURATION_OPTIONS: ReadonlyArray<{ id: SoundDuration; labelKey: MessageKey }> = [
  { id: "once", labelKey: "sound.duration.once" },
  { id: "minute", labelKey: "sound.duration.minute" },
  { id: "forever", labelKey: "sound.duration.forever" },
  { id: "custom", labelKey: "sound.duration.custom" },
];

export const DEFAULT_SOUND_SETTINGS: SoundSettings = {
  enabled: true,
  volume: 0.8,
  doneId: "dingdong",
  failId: "alarm",
  duration: "once",
  customMinutes: 5,
};

export function normalizeSoundSettings(input: unknown): SoundSettings {
  const record = input && typeof input === "object" && !Array.isArray(input) ? input as Record<string, unknown> : {};
  const ids = new Set(SOUND_OPTIONS.map((option) => option.id));
  const durations = new Set(SOUND_DURATION_OPTIONS.map((option) => option.id));
  const volume = Number(record.volume);
  const customMinutes = Math.round(Number(record.customMinutes));
  return {
    enabled: typeof record.enabled === "boolean" ? record.enabled : DEFAULT_SOUND_SETTINGS.enabled,
    volume: Number.isFinite(volume) ? Math.min(1, Math.max(0, volume)) : DEFAULT_SOUND_SETTINGS.volume,
    doneId: typeof record.doneId === "string" && ids.has(record.doneId as SoundId) ? record.doneId as SoundId : DEFAULT_SOUND_SETTINGS.doneId,
    failId: typeof record.failId === "string" && ids.has(record.failId as SoundId) ? record.failId as SoundId : DEFAULT_SOUND_SETTINGS.failId,
    duration: typeof record.duration === "string" && durations.has(record.duration as SoundDuration)
      ? record.duration as SoundDuration
      : DEFAULT_SOUND_SETTINGS.duration,
    customMinutes: Number.isFinite(customMinutes)
      ? Math.min(180, Math.max(1, customMinutes))
      : DEFAULT_SOUND_SETTINGS.customMinutes,
  };
}

/** Settings from browser storage: the new object first, the old boolean when only that exists. */
export function loadSoundSettings(storage: Pick<Storage, "getItem"> | null | undefined = safeStorage()): SoundSettings {
  if (!storage) return { ...DEFAULT_SOUND_SETTINGS };
  try {
    const raw = storage.getItem(SOUND_SETTINGS_STORAGE_KEY);
    if (raw !== null) {
      try {
        return normalizeSoundSettings(JSON.parse(raw));
      } catch {
        return { ...DEFAULT_SOUND_SETTINGS };
      }
    }
    const legacy = storage.getItem(SOUND_ENABLED_STORAGE_KEY);
    if (legacy !== null) return { ...DEFAULT_SOUND_SETTINGS, enabled: legacy === "true" };
  } catch {
    // Storage blocked (privacy mode): defaults apply.
  }
  return { ...DEFAULT_SOUND_SETTINGS };
}

export function saveSoundSettings(settings: SoundSettings, storage: Pick<Storage, "setItem"> | null | undefined = safeStorage()): void {
  if (!storage) return;
  try {
    storage.setItem(SOUND_SETTINGS_STORAGE_KEY, JSON.stringify(settings));
    storage.setItem(SOUND_ENABLED_STORAGE_KEY, String(settings.enabled));
  } catch {
    // Best-effort: the page keeps the settings it has.
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

/** How long one alert lasts: 0 = once, Infinity = until stopped, else milliseconds. */
export function soundDurationMs(settings: Pick<SoundSettings, "duration" | "customMinutes">): number {
  if (settings.duration === "minute") return 60_000;
  if (settings.duration === "forever") return Infinity;
  if (settings.duration === "custom") return Math.min(180, Math.max(1, Math.round(settings.customMinutes))) * 60_000;
  return 0;
}

/** A single play of the chosen sound, in milliseconds (0 for silence). */
export function soundUnitMs(id: SoundId): number {
  if (id === "dingdong") return 650;
  if (id === "chime") return 560;
  if (id === "beep") return 420;
  if (id === "alarm") return 600;
  return 0;
}
