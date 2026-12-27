"use client";

import { useCallback, useEffect, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { ConfigButton } from "./SettingsUi";
import { errorMessage } from "@/lib/errors";
import { readJsonOrThrow } from "@/lib/fetch-json";
import {
  requestDesktopOrbStart,
  requestDesktopOrbStop,
} from "@/hooks/useDesktopOrbAutoStart";

interface OrbState {
  status?: string;
  phase?: string;
  progress?: number;
  error?: string;
  supported?: boolean;
  platform?: string;
  electronVersion?: string;
  pid?: number;
  enabled?: boolean;
}

const POLL_MS = 1200;

export function DesktopOrbSettings() {
  const { t } = useI18n();
  const [state, setState] = useState<OrbState | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const response = await fetch("/api/desktop-orb", { cache: "no-store" });
      const data = await readJsonOrThrow<OrbState>(response);
      setState(data);
    } catch {
      // Keep the last status; the row still lets the user retry.
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    const tick = () => {
      if (!cancelled && document.visibilityState === "visible") void load();
    };
    void load();
    const timer = window.setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [load]);

  const active = state?.status === "downloading"
    || state?.status === "extracting"
    || state?.status === "starting"
    || state?.status === "running";

  const toggle = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      if (active) {
        const response = await requestDesktopOrbStop();
        setState(await readJsonOrThrow<OrbState>(response));
      } else {
        const response = await requestDesktopOrbStart();
        setState(await readJsonOrThrow<OrbState>(response));
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  };

  const statusLine = (() => {
    if (!state) return "";
    if (state.status === "error") return t("desktopOrb.failed");
    if (state.status === "downloading") {
      return typeof state.progress === "number"
        ? `${t("desktopOrb.downloading")} ${state.progress}%`
        : t("desktopOrb.downloading");
    }
    if (state.status === "extracting") return t("desktopOrb.extracting");
    if (state.status === "starting") return t("desktopOrb.starting");
    if (state.status === "running") return t("desktopOrb.running");
    if (state.supported === false) return t("desktopOrb.unsupported");
    return t("desktopOrb.stopped");
  })();

  return (
    <section className="settings-general-section">
      <h3 className="settings-general-heading">{t("desktopOrb.settingsTitle")}</h3>
      <p className="settings-general-description">{t("desktopOrb.settingsDescription")}</p>
      <div className="settings-shell-option">
        <span role="status" data-desktop-orb-status={state?.status ?? "unknown"}>
          {statusLine}
        </span>
        <ConfigButton
          variant="secondary"
          disabled={busy || state?.supported === false}
          onClick={() => void toggle()}
        >
          {active ? t("desktopOrb.stop") : t("desktopOrb.start")}
        </ConfigButton>
      </div>
      {error && <p role="alert" className="settings-general-error">{error}</p>}
      {state?.status === "error" && <p role="alert" className="settings-general-error">{state.error}</p>}
    </section>
  );
}
