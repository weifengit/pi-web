"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { RelaySettingsResponse } from "@/lib/api-types";
import { copyText } from "@/lib/clipboard";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { generateQrSvg } from "@/lib/qr-code";
import { ConfigButton, ConfigDetailActions, ConfigSwitch } from "./SettingsUi";

const STATUS_REFRESH_MS = 2000;

const ERROR_KEYS = {
  load: "settings.relayLoadFailed",
  save: "settings.relaySaveFailed",
  "password-required": "settings.relayPasswordRequired",
  "url-required": "settings.relayUrlRequired",
  "token-required": "settings.relayTokenRequired",
  "invalid-url": "settings.relayInvalidUrl",
  "invalid-token": "settings.relayInvalidToken",
  "invalid-request": "settings.relaySaveFailed",
} as const;

type RelayError = keyof typeof ERROR_KEYS;
type RelayUpdate = { enabled?: boolean; url?: string; token?: string };

/**
 * Settings › General › Relay access: pi-web's outbound connection to a
 * self-hosted relay server. Saving applies at once; the status line and QR
 * code follow the connection while the section is open.
 */
export function RelayAccessForm() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<RelaySettingsResponse | null>(null);
  const [urlDraft, setUrlDraft] = useState("");
  const [tokenDraft, setTokenDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RelayError | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/relay-settings", { cache: "no-store" })
      .then(async (response) => {
        const data = await readJsonOrThrow<RelaySettingsResponse>(response);
        if (cancelled) return;
        setSettings(data);
        setUrlDraft(data.url);
      })
      .catch(() => {
        if (!cancelled) setError("load");
      });
    return () => { cancelled = true; };
  }, []);

  const enabled = settings?.enabled === true;
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let inFlight = false;
    const refresh = async () => {
      if (cancelled || inFlight) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const response = await fetch("/api/relay-settings", { cache: "no-store" });
        if (!response.ok) return;
        const data = await readJsonOrThrow<RelaySettingsResponse>(response);
        if (!cancelled) setSettings(data);
      } catch {
        // Keep the last status; the next tick retries.
      } finally {
        inFlight = false;
      }
    };
    const timer = window.setInterval(() => { void refresh(); }, STATUS_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [enabled]);

  const dirty = Boolean(settings) && (urlDraft.trim() !== settings?.url || tokenDraft.trim().length > 0);

  async function save(update: RelayUpdate) {
    if (!settings || busy) return;
    setError(null);
    setBusy(true);
    try {
      const response = await fetch("/api/relay-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
      });
      if (!response.ok) {
        const { reason } = await response.json().catch(() => ({})) as { reason?: string };
        setError(reason && reason in ERROR_KEYS ? reason as RelayError : "save");
        return;
      }
      const next = await readJsonOrThrow<RelaySettingsResponse>(response);
      setSettings(next);
      setUrlDraft(next.url);
      if (typeof update.token === "string") setTokenDraft("");
    } catch {
      setError("save");
    } finally {
      setBusy(false);
    }
  }

  function toggle(nextEnabled: boolean) {
    const update: RelayUpdate = { enabled: nextEnabled };
    // Turning on commits the address/key typed here so the switch needs no separate save first.
    if (nextEnabled && dirty) {
      update.url = urlDraft.trim();
      if (tokenDraft.trim()) update.token = tokenDraft.trim();
    }
    void save(update);
  }

  function submit() {
    if (!dirty) return;
    const update: RelayUpdate = { url: urlDraft.trim() };
    if (tokenDraft.trim()) update.token = tokenDraft.trim();
    void save(update);
  }

  const publicUrl = enabled && settings?.state === "online" ? settings.publicUrl : "";
  const qrSvg = useMemo(() => publicUrl ? generateQrSvg(publicUrl) : "", [publicUrl]);

  const statusLine = (() => {
    if (!enabled || !settings) return null;
    if (settings.state === "online") return { kind: "ok" as const, text: t("settings.relayStatusOnline") };
    if (settings.state === "connecting") return { kind: "info" as const, text: t("settings.relayStatusConnecting") };
    if (settings.state === "reconnecting") return { kind: "info" as const, text: t("settings.relayStatusReconnecting") };
    if (settings.state === "error") return { kind: "error" as const, text: t("settings.relayStatusError") };
    return null;
  })();

  async function copyLink(url: string) {
    try {
      await copyText(url);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  }

  return (
    <div className="settings-chat-options">
      <div className="settings-chat-option">
        <div className="settings-chat-switch-option">
          <h3 className="settings-general-heading">{t("settings.relayAccess")}</h3>
          <ConfigDetailActions>
            <ConfigSwitch
              checked={enabled}
              disabled={!settings || busy}
              loading={!settings && !error}
              label={t("settings.relayAccess")}
              describedBy="settings-relay-access-description"
              onChange={(next) => toggle(next)}
            />
          </ConfigDetailActions>
        </div>
        <p id="settings-relay-access-description" className="settings-general-description">
          {t("settings.relayAccessDescription")}
        </p>
      </div>

      <form
        className="settings-chat-option"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="settings-relay-fields">
          <input
            className="config-add-source-input"
            type="url"
            inputMode="url"
            aria-label={t("settings.relayServerUrl")}
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={!settings || busy}
            placeholder={t("settings.relayUrlPlaceholder")}
            value={urlDraft}
            onChange={(event) => {
              setUrlDraft(event.target.value);
              setError(null);
            }}
          />
          <input
            className="config-add-source-input"
            type="password"
            aria-label={t("settings.relayToken")}
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={!settings || busy}
            placeholder={settings?.tokenConfigured
              ? t("settings.relayTokenSavedPlaceholder")
              : t("settings.relayTokenPlaceholder")}
            value={tokenDraft}
            onChange={(event) => {
              setTokenDraft(event.target.value);
              setError(null);
            }}
          />
        </div>
        <div className="settings-relay-actions">
          <ConfigButton type="submit" size="small" disabled={!dirty || busy}>
            {t("i18n.save")}
          </ConfigButton>
        </div>
      </form>

      {statusLine && (
        <p
          role={statusLine.kind === "error" ? "alert" : "status"}
          className={statusLine.kind === "error" ? "settings-general-error" : "settings-general-description"}
        >
          {statusLine.text}
        </p>
      )}

      {publicUrl && (
        <div className="settings-web-access-qr">
          <div
            className="settings-web-access-code"
            role="img"
            aria-label={publicUrl}
            dangerouslySetInnerHTML={{ __html: qrSvg }}
          />
          <div className="settings-web-access-links">
            <p className="settings-general-description">{t("settings.relayPublicUrlHint")}</p>
            <span className="settings-web-access-url settings-relay-url">{publicUrl}</span>
            <div>
              <ConfigButton size="small" onClick={() => void copyLink(publicUrl)}>
                {copied ? t("i18n.copied") : t("i18n.copy")}
              </ConfigButton>
            </div>
          </div>
        </div>
      )}

      {error && <p role="alert" className="settings-general-error">{t(ERROR_KEYS[error])}</p>}
    </div>
  );
}
