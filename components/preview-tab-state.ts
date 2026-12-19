/** A project preview tab in the right panel: an iframe on the project's dev server. */
export interface PreviewTab {
  id: string;
  /** The loaded address; empty while waiting for a dev server to answer. */
  url: string;
  /** The project folder the tab was opened for; detection asks about it. */
  cwd: string | null;
}

export const PREVIEW_TABS_KEY = "pi-web:preview-tabs";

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

/** Restores saved preview tabs after a reload: a tab without a usable http(s) URL is dropped, never an empty panel. */
export function restorePreviewTabs(raw: string | null): { tabs: PreviewTab[]; activeId: string | null; open: boolean } {
  try {
    const saved = JSON.parse(raw ?? "null");
    const tabs: PreviewTab[] = [];
    for (const tab of Array.isArray(saved?.tabs) ? saved.tabs : []) {
      if (tab && typeof tab.id === "string" && /^[a-f0-9]{32}$/.test(tab.id)
        && !tabs.some((existing) => existing.id === tab.id)) {
        const url = normalizeUrl(tab.url);
        if (!url) continue;
        tabs.push({
          id: tab.id,
          url,
          cwd: typeof tab.cwd === "string" && tab.cwd.trim() ? tab.cwd : null,
        });
      }
    }
    const activeId = tabs.some((tab) => tab.id === saved?.activeId) ? saved.activeId as string : null;
    return { tabs, activeId, open: saved?.open === true };
  } catch {
    return { tabs: [], activeId: null, open: false };
  }
}
