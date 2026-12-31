"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { RelaySettingsResponse } from "@/lib/api-types";
import { copyText } from "@/lib/clipboard";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { generateQrSvg } from "@/lib/qr-code";
import { ConfigButton, ConfigDetailActions, ConfigSwitch } from "./SettingsUi";

const STATUS_REFRESH_MS = 2000;

const EXPIRY_OPTIONS = [
  { seconds: 3600, key: "settings.relayExpiryHour" },
  { seconds: 86400, key: "settings.relayExpiryDay" },
  { seconds: 604800, key: "settings.relayExpiryWeek" },
  { seconds: 2592000, key: "settings.relayExpiryMonth" },
  { seconds: 0, key: "settings.relayExpiryNever" },
] as const;

const ERROR_KEYS = {
  load: "settings.relayLoadFailed",
  save: "settings.relaySaveFailed",
  "password-required": "settings.relayPasswordRequired",
  "url-required": "settings.relayUrlRequired",
  "token-required": "settings.relayTokenRequired",
  "secret-required": "settings.relayTokenRequired",
  "invalid-url": "settings.relayInvalidUrl",
  "invalid-token": "settings.relayInvalidToken",
  "invalid-request": "settings.relaySaveFailed",
  "invalid-expiry": "settings.relaySaveFailed",
} as const;

type RelayError = keyof typeof ERROR_KEYS;
type RelayUpdate = { enabled?: boolean; url?: string; secret?: string; expiresInSeconds?: number; rotateKey?: boolean };

function initialExpirySeconds(expiresAt: number, now: number): number {
  if (!expiresAt) return 0;
  const remaining = Math.max(0, (expiresAt - now) / 1000);
  const positive = EXPIRY_OPTIONS.filter((option) => option.seconds > 0);
  return positive.reduce((best, option) =>
    Math.abs(option.seconds - remaining) < Math.abs(best.seconds - remaining) ? option : best,
  ).seconds;
}

/**
 * Settings › General › Relay access: pi-web's outbound connection to a
 * self-hosted relay server. The browser link uses a local access key whose
 * expiry and rotation are pushed over the live connection, so keys never
 * require touching the relay server.
 */
export function RelayAccessForm() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<RelaySettingsResponse | null>(null);
  const [urlDraft, setUrlDraft] = useState("");
  const [secretDraft, setSecretDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<RelayError | null>(null);
  const [copied, setCopied] = useState(false);
  const [now, setNow] = useState(() => Date.now());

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
  const serverConfigured = Boolean(settings?.url.trim() && settings?.secretConfigured);
  useEffect(() => {
    if (!enabled) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [enabled]);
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

  const dirty = Boolean(settings) && (urlDraft.trim() !== settings?.url || secretDraft.trim().length > 0);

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
      if (typeof update.secret === "string") setSecretDraft("");
      if (next.publicUrl !== settings.publicUrl) setCopied(false);
    } catch {
      setError("save");
    } finally {
      setBusy(false);
    }
  }

  function toggle(nextEnabled: boolean) {
    const update: RelayUpdate = { enabled: nextEnabled };
    // Turning on commits the address/secret typed here so the switch needs no separate save first.
    if (nextEnabled && dirty) {
      update.url = urlDraft.trim();
      if (secretDraft.trim()) update.secret = secretDraft.trim();
    }
    void save(update);
  }

  function submit() {
    if (!dirty) return;
    const update: RelayUpdate = { url: urlDraft.trim() };
    if (secretDraft.trim()) update.secret = secretDraft.trim();
    void save(update);
  }

  const publicUrl = enabled ? settings?.publicUrl ?? "" : "";
  const qrSvg = useMemo(() => publicUrl ? generateQrSvg(publicUrl) : "", [publicUrl]);
  const expiresAt = settings?.expiresAt ?? 0;
  const expired = expiresAt > 0 && expiresAt <= now;
  const expiryText = expiresAt > 0
    ? t("settings.relayExpiresAt").replace("{time}", new Date(expiresAt).toLocaleString())
    : t("settings.relayExpiryNever");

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

      {settings && !serverConfigured && (
      <form
        className="settings-chat-option"
        onSubmit={(event) => {
          event.preventDefault();
          submit();
        }}
      >
        <div className="settings-relay-fields">
          <label className="settings-relay-field">
            <span className="settings-relay-label">{t("settings.relayServerUrl")}</span>
            <input
              className="config-add-source-input"
              type="url"
              inputMode="url"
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
          </label>
          <label className="settings-relay-field">
            <span className="settings-relay-label">{t("settings.relayToken")}</span>
            <input
              className="config-add-source-input"
              type="password"
              autoComplete="new-password"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              disabled={!settings || busy}
              placeholder={settings?.secretConfigured
                ? t("settings.relayTokenSavedPlaceholder")
                : t("settings.relayTokenPlaceholder")}
              value={secretDraft}
              onChange={(event) => {
                setSecretDraft(event.target.value);
                setError(null);
              }}
            />
            <span className="settings-relay-field-hint">{t("settings.relayTokenHint")}</span>
          </label>
        </div>
        <div className="settings-relay-actions">
          <ConfigButton type="submit" size="small" disabled={!dirty || busy}>
            {t("i18n.save")}
          </ConfigButton>
        </div>
      </form>
      )}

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
            <div className="settings-relay-actions">
              <ConfigButton size="small" onClick={() => void copyLink(publicUrl)}>
                {copied ? t("i18n.copied") : t("i18n.copy")}
              </ConfigButton>
              <ConfigButton size="small" disabled={busy} onClick={() => void save({ rotateKey: true })}>
                {t("settings.relayRotateKey")}
              </ConfigButton>
            </div>
            <label className="settings-relay-expiry">
              <span>{t("settings.relayLinkExpiry")}</span>
              <select
                className="config-add-source-input"
                disabled={busy}
                value={initialExpirySeconds(expiresAt, now)}
                onChange={(event) => void save({ expiresInSeconds: Number(event.target.value) })}
              >
                {EXPIRY_OPTIONS.map((option) => (
                  <option key={option.seconds} value={option.seconds}>{t(option.key)}</option>
                ))}
              </select>
            </label>
            <p
              className={expired ? "settings-general-error" : "settings-general-description"}
              role={expired ? "alert" : undefined}
            >
              {expired ? t("settings.relayExpired") : expiryText}
            </p>
          </div>
        </div>
      )}

      {error && <p role="alert" className="settings-general-error">{t(ERROR_KEYS[error])}</p>}
    </div>
  );
}
