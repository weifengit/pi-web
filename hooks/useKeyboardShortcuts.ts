"use client";

import { useEffect } from "react";
import { isInterruptKey, setInterruptKeys } from "../lib/interrupt-key.ts";

// ---------------------------------------------------------------------------
// Module-level registry — ChatWindow registers the abort handler here so that
// the global Esc listener in AppShell can call it without prop-drilling.
// ---------------------------------------------------------------------------
let globalAbortHandler: (() => void) | null = null;

/**
 * Register (or clear) the abort handler for the global Esc shortcut.
 * Call this from ChatWindow whenever agentRunning or handleAbort changes.
 */
export function registerAbortHandler(handler: (() => void) | null): void {
  globalAbortHandler = handler;
}

/**
 * The global Esc shortcut, or the keys pi's `app.interrupt` names instead
 * (`lib/interrupt-key.ts`): stops the running agent, unless the key belongs to
 * something else. Typed into a textarea or input, it is that field's (ChatInput
 * has its own Esc logic). Marked handled already (`defaultPrevented`), it was
 * something nearer's: Settings, a menu or a viewer that closed on it. Those
 * listen on `document` or below and run before this one on `window`, and
 * closing them must not stop a run as well. Returns whether it stopped the
 * agent.
 */
export function handleGlobalEscape(event: KeyboardEvent): boolean {
  if (event.defaultPrevented || !globalAbortHandler || !isInterruptKey(event)) return false;

  const tag = (event.target as HTMLElement | null)?.tagName;
  // Let textarea/input handle Esc internally (ChatInput menus / stop).
  if (tag === "TEXTAREA" || tag === "INPUT") return false;

  event.preventDefault();
  globalAbortHandler();
  return true;
}

/** The shortcut below, as the tooltip of the sidebar's New button names it. */
export const NEW_SESSION_SHORTCUT = "Ctrl+Alt+N";

/**
 * Whether a keydown is the Ctrl+Alt+N "new session" shortcut.
 *
 * The letter decides (`event.key`), so the shortcut follows the layout. Two
 * platforms bend that:
 * - macOS treats Option as a character-input modifier: `Option+N` is a dead
 *   key (`˜`) in the U.S., ABC and British layouts, and Chrome reports
 *   `key === "Dead"` with `ctrlKey`/`altKey` intact (#1335). A dead key types
 *   nothing yet, so the physical key (`code === "KeyN"`) decides there.
 * - Windows reports AltGr as Ctrl+Alt. When the combination types a character
 *   (Polish AltGr+N is `ń`), that `key` is the user's text: matching `code`
 *   alone would swallow it and open a session instead.
 */
export function isNewSessionShortcut(event: {
  key: string;
  code?: string | null;
  ctrlKey: boolean;
  altKey: boolean;
}): boolean {
  if (!event.ctrlKey || !event.altKey) return false;
  if (event.key.toLowerCase() === "n") return true;
  return event.key === "Dead" && event.code === "KeyN";
}

// ---------------------------------------------------------------------------
// Hook: global keyboard shortcuts
// ---------------------------------------------------------------------------

interface UseGlobalKeyboardShortcutsOptions {
  /** Called when Ctrl+Alt+N is pressed. Receives current cwd. */
  onNewSession?: (cwd: string) => void;
  /** The currently selected project directory (sidebar cwd). */
  activeCwd?: string | null;
  /** Ctrl/Cmd+Alt+K, and Ctrl/Cmd+F outside files and editors: open the open conversation's search. */
  onChatSearch?: () => void;
  /** Whether a session is open to search (Ctrl+F is left to the browser otherwise). */
  chatSearchAvailable?: boolean;
  /** Ctrl/Cmd+Alt+Q: open the all-conversations search page. */
  onGlobalChatSearch?: () => void;
}

/**
 * Whether a keydown is one of the chat search shortcuts (`letter` is "k" or "q"):
 * Ctrl/Cmd+Alt+letter. As with Ctrl+Alt+N, macOS may report a dead or composed
 * key for Option+letter, so the physical key decides when Cmd is held there;
 * Windows AltGr reports Ctrl+Alt with the produced character as `key`, which
 * must not trigger the shortcut unless it is the letter itself.
 */
export function isChatSearchShortcut(
  event: { key: string; code?: string | null; ctrlKey: boolean; altKey: boolean; metaKey?: boolean; shiftKey?: boolean },
  letter: "k" | "q",
): boolean {
  if (!(event.ctrlKey || event.metaKey) || !event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() === letter) return true;
  const code = `Key${letter.toUpperCase()}`;
  if (event.metaKey && event.altKey && event.code === code) return true;
  return event.key === "Dead" && event.code === code;
}

/**
 * Ctrl/Cmd+F opens conversation search in chat areas, while code/text previews,
 * editors, fields and dialogs keep the browser's own find (the plugin's default).
 */
export function isChatFindShortcut(event: {
  key: string;
  code?: string | null;
  ctrlKey: boolean;
  metaKey?: boolean;
  altKey: boolean;
  shiftKey?: boolean;
}, target: EventTarget | null): boolean {
  if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return false;
  if (event.key.toLowerCase() !== "f" && !(event.metaKey && event.code === "KeyF")) return false;
  const element = target !== null && typeof target === "object" && typeof (target as { closest?: unknown }).closest === "function"
    ? target as unknown as { closest: (selector: string) => unknown }
    : null;
  if (!element) return true;
  if (element.closest("#file-panel, [aria-modal='true'], input, textarea, select, [contenteditable='true'], [contenteditable='']")) return false;
  return true;
}

/**
 * Register global keyboard shortcuts for the application.
 *
 * Shortcuts handled here:
 *   Esc          – stop the running agent (via module-level abort handler), or
 *                  the keys pi's keybindings.json binds `app.interrupt` to
 *   Ctrl+Alt+N   – create a new session in the active project directory
 *                  (see `isNewSessionShortcut()` for macOS and AltGr)
 *
 * Note: Esc inside <textarea> or <input> is deliberately NOT handled here.
 * ChatInput manages its own Esc logic (closing slash / @ file menus, stopping
 * the agent when no menu is open) because it needs intimate knowledge of menu
 * state that is local to that component. Nor is an Esc something nearer
 * already handled (see `handleGlobalEscape()`).
 */
export function useGlobalKeyboardShortcuts(
  options: UseGlobalKeyboardShortcutsOptions,
): void {
  const { onNewSession, activeCwd, onChatSearch, chatSearchAvailable, onGlobalChatSearch } = options;

  // Until this answers, and when it cannot, Esc stops the agent, pi's default.
  useEffect(() => {
    fetch("/api/keybindings")
      .then((response) => response.ok ? response.json() : null)
      .then((data: { interrupt?: string[] } | null) => {
        if (Array.isArray(data?.interrupt)) setInterruptKeys(data.interrupt);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    const handler = (e: KeyboardEvent): void => {
      // ---- Esc: stop agent ----
      if (handleGlobalEscape(e)) return;

      // ---- Ctrl+Alt+N: new session ----
      if (isNewSessionShortcut(e)) {
        if (!activeCwd || !onNewSession) return;
        e.preventDefault();
        onNewSession(activeCwd);
        return;
      }

      // ---- Ctrl/Cmd+Alt+K: search the open conversation ----
      if (isChatSearchShortcut(e, "k")) {
        if (!onChatSearch || !chatSearchAvailable) return;
        e.preventDefault();
        onChatSearch();
        return;
      }

      // ---- Ctrl/Cmd+Alt+Q: search all conversations ----
      if (isChatSearchShortcut(e, "q")) {
        if (!onGlobalChatSearch) return;
        e.preventDefault();
        onGlobalChatSearch();
        return;
      }

      // ---- Ctrl/Cmd+F: open conversation search outside files and editors ----
      if (chatSearchAvailable && onChatSearch && !e.defaultPrevented && isChatFindShortcut(e, e.target)) {
        e.preventDefault();
        onChatSearch();
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [activeCwd, onNewSession, onChatSearch, chatSearchAvailable, onGlobalChatSearch]);
}
