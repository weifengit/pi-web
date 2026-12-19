import { projectNameOf } from "./session-tree";

/** Pure helpers for the project preview tab: accepted URLs and tab labels. */

/**
 * A preview URL the panel may load: http(s) only, with a host. Text without a
 * scheme gets `http://` (people type `localhost:5173`). Anything else — another
 * scheme, a broken host — answers null, so a pasted `javascript:` link never
 * reaches the iframe.
 */
export function normalizePreviewUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    return null;
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
  if (!parsed.hostname) return null;
  return parsed.toString();
}

/** A preview tab's label: the address's host and port (`localhost:5173`), or empty before a URL. */
export function previewTabLabel(url: string): string {
  if (!url) return "";
  try {
    return new URL(url).host;
  } catch {
    return "";
  }
}

/** A preview tab's name: the project folder's name, else the address host. */
export function previewTabTitle(cwd: string | null, url: string): string {
  const name = cwd ? projectNameOf(cwd) : "";
  return name || previewTabLabel(url);
}
