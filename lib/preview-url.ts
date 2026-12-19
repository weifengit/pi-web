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

/**
 * Hostnames that name the computer running Pi Web rather than the browser's own
 * device: a preview URL on one of them never works on a phone or another
 * machine until it is rewritten to the address the browser reached Pi Web by.
 */
export function isLoopbackPreviewHostname(hostname: string): boolean {
  const host = hostname.trim().replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (host === "::1" || host === "0.0.0.0" || host === "::") return true;
  return /^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(host);
}

export function isLoopbackPreviewUrl(url: string): boolean {
  try {
    return isLoopbackPreviewHostname(new URL(url).hostname);
  } catch {
    return false;
  }
}

/**
 * Point a loopback preview URL at `hostname`, the host the browser is using to
 * reach Pi Web, keeping its scheme, port and path. Other URLs, and a loopback
 * `hostname` (the browser is on the same computer as Pi Web), come back as they
 * are.
 */
export function rewriteLoopbackPreviewUrl(url: string, hostname: string): string {
  const target = hostname.trim().replace(/^\[|\]$/g, "");
  if (!target || isLoopbackPreviewHostname(target)) return url;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    return url;
  }
  if (!isLoopbackPreviewHostname(parsed.hostname)) return url;
  const host = target.includes(":") ? `[${target}]` : target;
  const port = parsed.port ? `:${parsed.port}` : "";
  return `${parsed.protocol}//${host}${port}${parsed.pathname}${parsed.search}${parsed.hash}`;
}
