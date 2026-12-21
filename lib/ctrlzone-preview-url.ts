/** Helpers for embedding the Ctrl-Zone console (its `/api/intel/web/` pages) in Pi Web. */

export function isCtrlZonePreviewUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return (parsed.protocol === "http:" || parsed.protocol === "https:")
      && parsed.pathname.startsWith("/api/intel/web");
  } catch {
    return false;
  }
}

/**
 * The preview iframe runs Ctrl-Zone's console with its host-side music ball and
 * video PiP proxy mounted by Pi Web's own top-level page instead. The flag tells
 * the console's script not to mount a second copy inside the iframe.
 */
export function withPiWebHostBridge(url: string): string {
  if (!isCtrlZonePreviewUrl(url)) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.set("piwebHost", "1");
    return parsed.toString();
  } catch {
    return url;
  }
}

/** The transparent iframe document that mounts only the floating music ball. */
export function ctrlZoneFloatFrameUrl(url: string): string | null {
  if (!isCtrlZonePreviewUrl(url)) return null;
  try {
    const parsed = new URL(url);
    return new URL("/api/intel/web/float.html", parsed.origin).toString();
  } catch {
    return null;
  }
}

/** The script that mounts the video PiP proxy in Pi Web's own top-level page. */
export function ctrlZonePipHostScriptUrl(url: string): string | null {
  if (!isCtrlZonePreviewUrl(url)) return null;
  try {
    const parsed = new URL(url);
    return new URL("/api/intel/web/js/piweb-host.js", parsed.origin).toString();
  } catch {
    return null;
  }
}
