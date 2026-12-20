/** Project keys removed from the top bar's project switch list on this browser. */
export const HIDDEN_PROJECTS_KEY = "pi-web:hidden-projects";

/** Restores hidden project keys: an array of non-empty strings, deduplicated. */
export function parseHiddenProjects(raw: string | null): Set<string> {
  try {
    const parsed = JSON.parse(raw ?? "null");
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((key): key is string => typeof key === "string" && key.trim().length > 0));
  } catch {
    return new Set();
  }
}

export function serializeHiddenProjects(keys: ReadonlySet<string>): string | null {
  if (keys.size === 0) return null;
  return JSON.stringify([...keys].sort());
}

export function loadHiddenProjects(): Set<string> {
  try {
    return typeof window === "undefined" ? new Set() : parseHiddenProjects(window.localStorage.getItem(HIDDEN_PROJECTS_KEY));
  } catch {
    return new Set();
  }
}

export function saveHiddenProjects(keys: ReadonlySet<string>): void {
  try {
    if (typeof window === "undefined") return;
    const raw = serializeHiddenProjects(keys);
    if (raw === null) window.localStorage.removeItem(HIDDEN_PROJECTS_KEY);
    else window.localStorage.setItem(HIDDEN_PROJECTS_KEY, raw);
  } catch {
    // Storage is best-effort.
  }
}
