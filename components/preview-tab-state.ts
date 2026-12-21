/** A project preview tab in the right panel: an iframe on the project's dev server. */
export interface PreviewTab {
  id: string;
  /** The loaded address; empty while waiting for a dev server to answer. */
  url: string;
  /** The project folder the tab was opened for; detection asks about it. */
  cwd: string | null;
}

/** This browser tab's full preview state (sessionStorage). */
export const PREVIEW_TABS_KEY = "pi-web:preview-tabs";

/**
 * The browser-wide memory of open project previews (localStorage), merged
 * per project instead of replaced: a tab with no preview must never wipe
 * another tab's preview when it saves its state.
 */
export const PREVIEW_TABS_SHARED_KEY = "pi-web:preview-tabs-shared";

export interface PreviewTabsStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export interface SavedPreviewTabsState {
  tabs: PreviewTab[];
  activeId: string | null;
  open: boolean;
}

export interface SharedPreviewTab {
  id: string;
  url: string;
  cwd: string;
}

export interface SharedPreviewTabsState {
  tabs: SharedPreviewTab[];
  /** The project folder whose preview tab was the active panel tab last. */
  activeCwd: string | null;
}

export function newPreviewTab(cwd: string | null, url = ""): PreviewTab {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { id, url, cwd };
}

function normalizeUrl(url: unknown): string {
  if (typeof url !== "string") return "";
  try {
    const parsed = new URL(url);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.toString() : "";
  } catch {
    return "";
  }
}

/**
 * Restores saved preview tabs after a reload.
 *
 * A tab saved with an empty URL is the deliberate "no dev server yet" preview
 * (the empty-state prompt `preview.empty`); it must survive a reload so the
 * panel does not vanish after restarting. A tab with a malformed/non-http URL
 * is still dropped, and an empty tab without a project folder cannot be
 * re-detected, so it is dropped too.
 */
export function restorePreviewTabs(raw: string | null): SavedPreviewTabsState {
  try {
    const saved = JSON.parse(raw ?? "null");
    const tabs: PreviewTab[] = [];
    for (const tab of Array.isArray(saved?.tabs) ? saved.tabs : []) {
      if (!tab || typeof tab.id !== "string" || !/^[a-f0-9]{32}$/.test(tab.id)
        || tabs.some((existing) => existing.id === tab.id)) continue;
      const cwd = typeof tab.cwd === "string" && tab.cwd.trim() ? tab.cwd : null;
      const rawUrl = typeof tab.url === "string" ? tab.url.trim() : "";
      if (!rawUrl) {
        if (!cwd) continue;
        tabs.push({ id: tab.id, url: "", cwd });
        continue;
      }
      const url = normalizeUrl(rawUrl);
      if (!url) continue;
      tabs.push({ id: tab.id, url, cwd });
    }
    const activeId = tabs.some((tab) => tab.id === saved?.activeId) ? saved.activeId as string : null;
    return { tabs, activeId, open: saved?.open === true };
  } catch {
    return { tabs: [], activeId: null, open: false };
  }
}

/** Parses the per-project browser-wide preview memory, dropping malformed entries. */
export function parseSharedPreviewTabs(raw: string | null): SharedPreviewTabsState {
  try {
    const saved = JSON.parse(raw ?? "null");
    const tabs: SharedPreviewTab[] = [];
    for (const tab of Array.isArray(saved?.tabs) ? saved.tabs : []) {
      if (!tab || typeof tab.id !== "string" || !/^[a-f0-9]{32}$/.test(tab.id)) continue;
      const cwd = typeof tab.cwd === "string" ? tab.cwd.trim() : "";
      if (!cwd) continue;
      if (tabs.some((existing) => existing.id === tab.id || existing.cwd === cwd)) continue;
      const rawUrl = typeof tab.url === "string" ? tab.url.trim() : "";
      const url = rawUrl ? normalizeUrl(rawUrl) : "";
      if (rawUrl && !url) continue;
      tabs.push({ id: tab.id, url, cwd });
    }
    const rawActive = typeof saved?.activeCwd === "string" ? saved.activeCwd.trim() : "";
    const activeCwd = tabs.some((tab) => tab.cwd === rawActive) ? rawActive : null;
    return { tabs, activeCwd };
  } catch {
    return { tabs: [], activeCwd: null };
  }
}

function sharedToSaved(shared: SharedPreviewTabsState): SavedPreviewTabsState {
  const active = shared.tabs.find((tab) => tab.cwd === shared.activeCwd);
  return {
    tabs: shared.tabs.map(({ id, url, cwd }) => ({ id, url, cwd })),
    activeId: active?.id ?? null,
    open: active !== undefined,
  };
}

function safeGet(storage: PreviewTabsStorage | null | undefined, key: string): string | null {
  try {
    const raw = storage?.getItem(key);
    return typeof raw === "string" ? raw : null;
  } catch {
    return null;
  }
}

/**
 * Restores this page's preview tabs. This tab's sessionStorage wins when it
 * still has preview tabs, preserving its own state across a reload. An empty
 * or missing session state falls back to the browser-wide per-project memory
 * (a new tab after a restart, or a stale empty session state), then to the
 * legacy single-key localStorage value written by earlier builds.
 */
export function readPreviewTabsForRestore(
  session: PreviewTabsStorage | null | undefined,
  local: PreviewTabsStorage | null | undefined,
): SavedPreviewTabsState {
  const ownRaw = safeGet(session, PREVIEW_TABS_KEY);
  const own = ownRaw !== null ? restorePreviewTabs(ownRaw) : null;
  if (own && own.tabs.length > 0) return own;
  const shared = parseSharedPreviewTabs(safeGet(local, PREVIEW_TABS_SHARED_KEY));
  if (shared.tabs.length > 0) return sharedToSaved(shared);
  const legacy = restorePreviewTabs(safeGet(local, PREVIEW_TABS_KEY));
  if (legacy.tabs.length > 0) return legacy;
  return own ?? { tabs: [], activeId: null, open: false };
}

/**
 * Merges this tab's preview-tab changes into the browser-wide memory.
 *
 * Only what actually changed in this tab is written: a tab with no preview
 * tabs (or no changed URL/probe result) leaves other tabs' saved previews
 * alone. Closing a preview removes its project entry; a URL or probe result
 * updates it; an active preview records its project so a restart reopens it.
 * `activePreviewCwd` is `undefined` when no preview tab is active in this tab
 * (that must not clear another tab's active preview).
 */
export function updateSharedPreviewTabs(
  current: SharedPreviewTabsState,
  previousTabs: readonly PreviewTab[],
  nextTabs: readonly PreviewTab[],
  activePreviewCwd?: string | null,
): SharedPreviewTabsState {
  let tabs = current.tabs;
  let activeCwd = current.activeCwd;
  let changed = false;
  const setTabs = (next: SharedPreviewTab[]) => {
    tabs = next;
    changed = true;
  };
  const nextById = new Map(nextTabs.map((tab) => [tab.id, tab]));
  const nextCwds = new Set(nextTabs.map((tab) => tab.cwd).filter((cwd): cwd is string => Boolean(cwd)));
  const removedCwds = new Set<string>();
  for (const tab of previousTabs) {
    if (!tab.cwd || nextById.has(tab.id) || nextCwds.has(tab.cwd)) continue;
    removedCwds.add(tab.cwd);
  }
  for (const cwd of removedCwds) {
    const filtered = tabs.filter((tab) => tab.cwd !== cwd);
    if (filtered.length !== tabs.length) setTabs(filtered);
    if (activeCwd === cwd) {
      activeCwd = null;
      changed = true;
    }
  }
  const previousById = new Map(previousTabs.map((tab) => [tab.id, tab]));
  for (const tab of nextTabs) {
    if (!tab.cwd) continue;
    const previous = previousById.get(tab.id);
    const existing = tabs.find((entry) => entry.cwd === tab.cwd);
    const changedInTab = !previous || previous.cwd !== tab.cwd || previous.url !== tab.url;
    if (!changedInTab) {
      // Heal a missing browser-wide entry (for example after an older build wiped it).
      if (!existing) setTabs([...tabs, { id: tab.id, url: tab.url, cwd: tab.cwd }]);
      continue;
    }
    if (existing && existing.id === tab.id && existing.url === tab.url) continue;
    const entry = { id: tab.id, url: tab.url, cwd: tab.cwd };
    setTabs(existing
      ? tabs.map((item) => (item.cwd === tab.cwd ? entry : item))
      : [...tabs, entry]);
  }
  if (activePreviewCwd !== undefined && activeCwd !== activePreviewCwd) {
    activeCwd = activePreviewCwd;
    changed = true;
  }
  return changed ? { tabs, activeCwd } : current;
}

/**
 * Whether the right panel opens after restoring preview tabs. An active
 * preview tab is the project preview page itself: reopening it must show the
 * page (the empty prompt when no dev server answers), even when the saved
 * panel state says hidden — hiding the panel keeps that tab active, and a
 * restart would otherwise leave the preview with no way to be seen.
 */
export function previewPanelOpenOnRestore(saved: SavedPreviewTabsState): boolean {
  return saved.open || saved.tabs.some((tab) => tab.id === saved.activeId);
}

/** The preview tab open for a project folder, if any (one tab per project folder). */
export function previewTabForProject(tabs: readonly PreviewTab[], cwd: string | null): PreviewTab | null {
  if (!cwd) return null;
  return tabs.find((tab) => tab.cwd === cwd) ?? null;
}

/** Applies a server probe to one restored preview tab: live URL, loopback notice, or cleared URL (empty prompt). */
export function applyPreviewProbe(
  tabs: PreviewTab[],
  id: string,
  probe: { url: string | null; loopbackOnly: string | null },
): PreviewTab[] {
  const tab = tabs.find((item) => item.id === id);
  if (!tab) return tabs;
  if (probe.url) return tabs.map((item) => (item.id === id ? { ...item, url: probe.url as string } : item));
  if (probe.loopbackOnly) return tabs.map((item) => (item.id === id ? { ...item, url: probe.loopbackOnly as string } : item));
  if (!tab.url) return tabs;
  return tabs.map((item) => (item.id === id ? { ...item, url: "" } : item));
}
