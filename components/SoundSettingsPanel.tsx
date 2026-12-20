"use client";

import type { CSSProperties } from "react";
import { useI18n } from "@/hooks/useI18n";
import {
  SOUND_DURATION_OPTIONS,
  SOUND_OPTIONS,
  type SoundRole,
  type SoundSettings,
} from "@/lib/sound-settings";

interface Props {
  settings: SoundSettings;
  playingRole: SoundRole | null;
  onChange: (patch: Partial<SoundSettings>) => void;
  onPreview: (role: SoundRole) => void;
  onStop: () => void;
}

const selectStyle: CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: 26,
  padding: "0 4px",
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text)",
  fontSize: 11.5,
  fontFamily: "inherit",
};

const iconButton: CSSProperties = {
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  width: 26,
  height: 26,
  flexShrink: 0,
  padding: 0,
  border: "1px solid var(--border)",
  borderRadius: 5,
  background: "var(--bg)",
  color: "var(--text-muted)",
  cursor: "pointer",
};

const rowStyle: CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
  minHeight: 26,
};

const labelStyle: CSSProperties = {
  width: 46,
  flexShrink: 0,
  color: "var(--text-muted)",
  fontSize: 11.5,
};

function PlayIcon() {
  return <svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M8 5v14l11-7z" /></svg>;
}

/** The compact sound settings popover opened from the composer's speaker key. */
export function SoundSettingsPanel({ settings, playingRole, onChange, onPreview, onStop }: Props) {
  const { t } = useI18n();
  const disabledPreview = !settings.enabled;
  return (
    <div
      role="dialog"
      aria-label={t("sound.settings")}
      className="sound-settings-panel"
      style={{
        width: 280,
        maxWidth: "calc(100vw - 24px)",
        padding: "10px 12px",
        border: "1px solid var(--border)",
        borderRadius: 8,
        background: "var(--bg-panel)",
        boxShadow: "0 -8px 28px rgba(0, 0, 0, 0.22)",
        color: "var(--text)",
        fontSize: 12,
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
        <span style={{ flex: 1, fontSize: 11.5, fontWeight: 600, color: "var(--text-muted)" }}>{t("sound.title")}</span>
        <button
          type="button"
          role="switch"
          aria-checked={settings.enabled}
          aria-label={t("sound.title")}
          title={t("sound.settings")}
          onClick={() => onChange({ enabled: !settings.enabled })}
          style={{
            position: "relative",
            width: 30,
            height: 16,
            padding: 0,
            border: "none",
            borderRadius: 999,
            background: settings.enabled ? "var(--accent)" : "var(--border)",
            cursor: "pointer",
            flexShrink: 0,
          }}
        >
          <span
            aria-hidden="true"
            style={{
              position: "absolute",
              top: 2,
              left: settings.enabled ? 16 : 2,
              width: 12,
              height: 12,
              borderRadius: "50%",
              background: "var(--bg-panel)",
            }}
          />
        </button>
      </div>

      <div style={{ marginTop: 8, padding: "8px 8px 6px", border: "1px solid var(--border)", borderRadius: 6, display: "flex", flexDirection: "column", gap: 6 }}>
        <div style={rowStyle}>
          <label style={labelStyle}>{t("sound.volume")}</label>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={Math.round(settings.volume * 100)}
            title={`${t("sound.volume")} ${Math.round(settings.volume * 100)}%`}
            aria-label={t("sound.volume")}
            onChange={(event) => onChange({ volume: Number(event.target.value) / 100 })}
            style={{ flex: 1, minWidth: 0, accentColor: "var(--accent)" }}
          />
        </div>

        <div style={rowStyle}>
          <label style={labelStyle}>{t("sound.done")}</label>
          <select
            value={settings.doneId}
            aria-label={t("sound.done")}
            title={t("sound.previewDone")}
            onChange={(event) => onChange({ doneId: event.target.value as SoundSettings["doneId"] })}
            style={selectStyle}
          >
            {SOUND_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>{t(option.labelKey)}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => onPreview("done")}
            disabled={disabledPreview || settings.doneId === "muted"}
            title={t("sound.previewDone")}
            aria-label={t("sound.previewDone")}
            style={{ ...iconButton, opacity: disabledPreview || settings.doneId === "muted" ? 0.45 : 1, cursor: disabledPreview || settings.doneId === "muted" ? "default" : "pointer" }}
          >
            <PlayIcon />
          </button>
        </div>

        <div style={rowStyle}>
          <label style={labelStyle}>{t("sound.fail")}</label>
          <select
            value={settings.failId}
            aria-label={t("sound.fail")}
            title={t("sound.previewFail")}
            onChange={(event) => onChange({ failId: event.target.value as SoundSettings["failId"] })}
            style={selectStyle}
          >
            {SOUND_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>{t(option.labelKey)}</option>
            ))}
          </select>
          <button
            type="button"
            onClick={() => onPreview("fail")}
            disabled={disabledPreview || settings.failId === "muted"}
            title={t("sound.previewFail")}
            aria-label={t("sound.previewFail")}
            style={{ ...iconButton, opacity: disabledPreview || settings.failId === "muted" ? 0.45 : 1, cursor: disabledPreview || settings.failId === "muted" ? "default" : "pointer" }}
          >
            <PlayIcon />
          </button>
        </div>

        <div style={rowStyle}>
          <label style={labelStyle}>{t("sound.duration")}</label>
          <select
            value={settings.duration}
            aria-label={t("sound.duration")}
            onChange={(event) => onChange({ duration: event.target.value as SoundSettings["duration"] })}
            style={selectStyle}
          >
            {SOUND_DURATION_OPTIONS.map((option) => (
              <option key={option.id} value={option.id}>{t(option.labelKey)}</option>
            ))}
          </select>
          {settings.duration === "custom" && (
            <>
              <input
                type="number"
                min={1}
                max={180}
                value={settings.customMinutes}
                aria-label={t("sound.minutes")}
                title={t("sound.minutes")}
                onChange={(event) => onChange({ customMinutes: Number(event.target.value) })}
                style={{ width: 46, height: 26, padding: "0 4px", border: "1px solid var(--border)", borderRadius: 5, background: "var(--bg)", color: "var(--text)", fontSize: 11.5 }}
              />
              <span style={{ color: "var(--text-dim)", fontSize: 11 }}>{t("sound.minutes")}</span>
            </>
          )}
          <button
            type="button"
            onClick={onStop}
            title={t("sound.stop")}
            aria-label={t("sound.stop")}
            style={{ ...iconButton, color: playingRole ? "var(--accent)" : "var(--text-muted)", borderColor: playingRole ? "var(--accent)" : "var(--border)" }}
          >
            <svg width="10" height="10" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2" /></svg>
          </button>
        </div>
      </div>
    </div>
  );
}
