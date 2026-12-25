"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { SkillInfo, SkillToggleResult, SkillsResponse } from "@/lib/api-types";
import { errorMessage } from "@/lib/errors";
import { SKILL_PRESETS, type SkillPresetId } from "@/lib/skill-taxonomy";
import { activeSkillPresets, presetTargets, PRESET_LABEL_KEYS, skillToggleError } from "@/lib/skill-plans";
import { notifySkillsChanged, onSkillsChanged } from "@/lib/skills-events";

/**
 * The scene-preset switches above the composer, always visible so a mode can be
 * chosen before or during a conversation. They change the same skill list as
 * Settings › Skills (same preset plans and PATCH), so the next turn sees the
 * new skills; the API reloads every live session on a real change.
 */
export function SkillPresetBar({ cwd, compact = false }: { cwd: string; compact?: boolean }) {
  const { t } = useI18n();
  const [skills, setSkills] = useState<SkillInfo[] | null>(null);
  const [applying, setApplying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    if (!cwd) return;
    const request = ++requestRef.current;
    try {
      const res = await fetch(`/api/skills?cwd=${encodeURIComponent(cwd)}`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as Partial<SkillsResponse>;
      if (request === requestRef.current) {
        setSkills(Array.isArray(data.skills) ? data.skills : []);
      }
    } catch {
      if (request === requestRef.current) setSkills((current) => current ?? []);
    }
  }, [cwd]);

  useEffect(() => {
    if (!cwd) return;
    setSkills(null);
    setError(null);
    void load();
    const unsubscribe = onSkillsChanged(() => { void load(); });
    const onFocus = () => { void load(); };
    window.addEventListener("focus", onFocus);
    return () => {
      unsubscribe();
      window.removeEventListener("focus", onFocus);
    };
  }, [cwd, load]);

  const activePresets = useMemo(() => activeSkillPresets(skills ?? []), [skills]);

  const applyPreset = useCallback(async (presetId: SkillPresetId) => {
    if (!skills || skills.length === 0 || applying) return;
    const targets = presetTargets(skills, presetId);
    if (targets.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const res = await fetch("/api/skills", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, targets }),
      });
      const data = await res.json().catch(() => ({})) as { results?: SkillToggleResult[]; error?: string };
      if (!res.ok || data.error) {
        setError(data.error ?? `HTTP ${res.status}`);
        return;
      }
      const failure = data.results?.find((result) => result.error);
      if (failure) {
        setError(skillToggleError(failure, t) ?? failure.error ?? "");
        return;
      }
      notifySkillsChanged();
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setApplying(false);
    }
  }, [skills, applying, cwd, t]);

  if (!cwd) return null;

  return (
    <>
      <div
        className={`chat-skill-presets${compact ? " is-compact" : ""}`}
        role="group"
        aria-label={t("skills.presets")}
        data-skill-preset-bar="true"
      >
        <span className="chat-skill-presets-label">{t("skills.presetBarLabel")}</span>
        {SKILL_PRESETS.map((preset) => {
          const active = skills !== null && activePresets.has(preset.id);
          return (
            <button
              key={preset.id}
              type="button"
              className="chat-skill-preset"
              data-skill-preset={preset.id}
              aria-pressed={active}
              disabled={applying || skills === null || skills.length === 0}
              title={t(PRESET_LABEL_KEYS[preset.id])}
              onClick={() => void applyPreset(preset.id)}
            >
              {t(PRESET_LABEL_KEYS[preset.id])}
            </button>
          );
        })}
      </div>
      {error && (
        <div role="alert" className="chat-skill-presets-error">
          {t("skills.presetApplyFailed", { error })}
        </div>
      )}
    </>
  );
}
