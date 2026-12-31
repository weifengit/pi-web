"use client";

import { useEffect, useMemo, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import type { WebSettingsResponse } from "@/lib/api-types";
import { copyText } from "@/lib/clipboard";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { generateQrSvg } from "@/lib/qr-code";
import { ConfigButton, ConfigDetailActions, ConfigSwitch } from "./SettingsUi";

const ADDRESS_REFRESH_MS = 3000;

const ERROR_KEYS = {
  load: "settings.webAccessLoadFailed",
  save: "settings.webAccessSaveFailed",
  "password-required": "settings.lanAccessPasswordRequired",
  "password-invalid": "settings.webPasswordInvalid",
  "password-from-environment": "settings.webPasswordFromEnvironment",
  "lan-access-from-environment": "settings.lanAccessFromEnvironment",
  "lan-access-enabled": "settings.webPasswordClearBlocked",
  "relay-enabled": "settings.relayRemoveBlocked",
} as const;

type WebAccessError = keyof typeof ERROR_KEYS;
type WebAccessUpdate = { password?: string | null; lanAccess?: boolean };

/**
 * Settings › General › Web access: the bind hostname (LAN reach) and the
 * sign-in password. LAN access is saved for the `pi-web` launcher to read on
 * its next start; a password applies at once, and changing it voids this
 * browser's session cookie, so a saved password reloads to the login page.
 */
export function WebAccessForm() {
  const { t } = useI18n();
  const [settings, setSettings] = useState<WebSettingsResponse | null>(null);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState<"password" | "lan" | null>(null);
  const [error, setError] = useState<WebAccessError | null>(null);
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    let cancelled = false;
    void fetch("/api/web-settings", { cache: "no-store" })
      .then(async (response) => {
        const data = await readJsonOrThrow<WebSettingsResponse>(response);
        if (!cancelled) setSettings(data);
      })
      .catch(() => {
        if (!cancelled) setError("load");
      });
    return () => { cancelled = true; };
  }, []);

  // EasyTier and other virtual adapters can come and go while Settings is
  // open; keep the address list (and its QR code) current without a reload.
  const lanAccessEnabled = settings?.lanAccess.enabled === true;
  useEffect(() => {
    if (!lanAccessEnabled) return;
    let cancelled = false;
    let inFlight = false;
    const refresh = async () => {
      if (cancelled || inFlight) return;
      if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
      inFlight = true;
      try {
        const response = await fetch("/api/web-settings", { cache: "no-store" });
        if (!response.ok) return;
        const data = await readJsonOrThrow<WebSettingsResponse>(response);
        if (!cancelled) setSettings(data);
      } catch {
        // Keep the last list; the next focus or interval retries.
      } finally {
        inFlight = false;
      }
    };
    const onFocus = () => { void refresh(); };
    const onVisibility = () => {
      if (document.visibilityState === "visible") void refresh();
    };
    const onOnline = () => { void refresh(); };
    window.addEventListener("focus", onFocus);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
    const timer = window.setInterval(() => { void refresh(); }, ADDRESS_REFRESH_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onFocus);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [lanAccessEnabled]);

  async function save(update: WebAccessUpdate, kind: "password" | "lan") {
    if (!settings || busy) return;
    setError(null);
    setBusy(kind);
    try {
      const response = await fetch("/api/web-settings", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(update),
      });
      if (!response.ok) {
        const { reason } = await response.json().catch(() => ({})) as { reason?: string };
        setError(reason && reason in ERROR_KEYS ? reason as WebAccessError : "save");
        return;
      }
      const next = await readJsonOrThrow<WebSettingsResponse>(response);
      setDraft("");
      // The session cookie is signed with the password: a new one means signing in again.
      if (typeof update.password === "string") {
        window.location.reload();
        return;
      }
      setSettings(next);
    } catch {
      setError("save");
    } finally {
      setBusy(null);
    }
  }

  const passwordFromEnvironment = settings?.password.source === "env";
  const passwordConfigured = settings?.password.configured === true;
  const lanSource = settings?.lanAccess.source;
  const lanLockedByEnvironment = lanSource === "env";
  const lanDescription = lanLockedByEnvironment
    ? t("settings.lanAccessFromEnvironment")
    : t("settings.lanAccessDescription");
  const lanEnabled = settings?.lanAccess.enabled === true;
  const addresses = settings?.addresses ?? [];
  const activeUrl = addresses.find((entry) => entry.url === selectedUrl)?.url ?? addresses[0]?.url ?? null;
  const qrSvg = useMemo(() => activeUrl ? generateQrSvg(activeUrl) : "", [activeUrl]);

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
          <h3 className="settings-general-heading">{t("settings.lanAccess")}</h3>
          <ConfigDetailActions>
            <ConfigSwitch
              checked={settings?.lanAccess.enabled === true}
              disabled={!settings || lanLockedByEnvironment}
              loading={busy === "lan" || (!settings && !error)}
              label={t("settings.lanAccess")}
              describedBy="settings-lan-access-description"
              onChange={(enabled) => void save({ lanAccess: enabled }, "lan")}
            />
          </ConfigDetailActions>
        </div>
        <p id="settings-lan-access-description" className="settings-general-description">{lanDescription}</p>
        {lanEnabled && activeUrl && (
          <div className="settings-web-access-qr">
            <div
              className="settings-web-access-code"
              role="img"
              aria-label={activeUrl}
              dangerouslySetInnerHTML={{ __html: qrSvg }}
            />
            <div className="settings-web-access-links">
              <p className="settings-general-description">{t("settings.lanAddressScan")}</p>
              <ul className="settings-web-access-addresses">
                {addresses.map((entry) => (
                  <li key={entry.url}>
                    <button
                      type="button"
                      className="settings-web-access-address"
                      aria-pressed={entry.url === activeUrl}
                      onClick={() => {
                        setSelectedUrl(entry.url);
                        setCopied(false);
                      }}
                    >
                      <span className="settings-web-access-iface">
                        <span>{entry.name}</span>
                        {entry.kind === "easytier" && (
                          <span className="settings-web-access-kind is-easytier">EasyTier</span>
                        )}
                        {entry.kind === "vpn" && (
                          <span className="settings-web-access-kind is-vpn">VPN</span>
                        )}
                      </span>
                      <span className="settings-web-access-url">{entry.url}</span>
                    </button>
                  </li>
                ))}
              </ul>
              <div>
                <ConfigButton size="small" onClick={() => void copyLink(activeUrl)}>
                  {copied ? t("i18n.copied") : t("i18n.copy")}
                </ConfigButton>
              </div>
            </div>
          </div>
        )}
        {lanEnabled && addresses.length === 0 && (
          <p className="settings-general-description">{t("settings.lanAddressesEmpty")}</p>
        )}
      </div>

      <form
        className="settings-chat-option"
        onSubmit={(event) => {
          event.preventDefault();
          if (draft.trim()) void save({ password: draft }, "password");
        }}
      >
        <div className="settings-chat-switch-option">
          <h3 className="settings-general-heading">{t("settings.webPassword")}</h3>
          {!passwordFromEnvironment && (
            <ConfigDetailActions>
              {passwordConfigured && (
                <ConfigButton
                  size="small"
                  disabled={busy !== null}
                  onClick={() => { setError(null); void save({ password: null }, "password"); }}
                >
                  {t("settings.webPasswordRemove")}
                </ConfigButton>
              )}
              {draft.trim() && (
                <ConfigButton type="submit" size="small" disabled={busy !== null}>
                  {t("i18n.save")}
                </ConfigButton>
              )}
            </ConfigDetailActions>
          )}
        </div>
        {passwordFromEnvironment ? (
          <p className="settings-general-description">{t("settings.webPasswordFromEnvironment")}</p>
        ) : (
          <input
            className="config-add-source-input"
            type="password"
            aria-label={t("settings.webPassword")}
            autoComplete="new-password"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            disabled={!settings || busy !== null}
            placeholder={passwordConfigured
              ? t("settings.webPasswordChangePlaceholder")
              : t("settings.webPasswordPlaceholder")}
            value={draft}
            onChange={(event) => {
              setDraft(event.target.value);
              setError(null);
            }}
          />
        )}
      </form>

      {error && <p role="alert" className="settings-general-error">{t(ERROR_KEYS[error])}</p>}
    </div>
  );
}
