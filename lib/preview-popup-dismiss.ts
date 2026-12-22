/**
 * A press inside an embedded iframe (the project preview, an HTML preview)
 * never reaches this document's pointer listeners, so popovers and menus that
 * close on an outside press stay open. When focus moves into one of those
 * frames the window blurs and `document.activeElement` becomes the iframe;
 * replaying the press on the page body runs the same outside-press handlers.
 */

type PressTarget = {
  body: EventTarget | null;
  defaultView?: unknown;
};

interface FrameWindow {
  HTMLIFrameElement?: new (...args: never[]) => unknown;
  PointerEvent?: typeof PointerEvent;
  MouseEvent?: typeof MouseEvent;
}

/** True when the document's focus now sits inside an embedded frame. */
export function shouldDismissForPreviewPress(target: Document): boolean {
  const active = target.activeElement;
  const view = target.defaultView as FrameWindow | null;
  if (!active || !view?.HTMLIFrameElement) return false;
  return active instanceof view.HTMLIFrameElement;
}

/** Replay an outside press on the page body so open popovers close. */
export function replayOutsidePress(target: PressTarget = document as unknown as PressTarget): void {
  const body = target.body;
  if (!body) return;
  const view = target.defaultView as FrameWindow | null | undefined;
  const init = { bubbles: true, cancelable: true, composed: true };
  const PointerCtor = view?.PointerEvent ?? (typeof PointerEvent !== "undefined" ? PointerEvent : undefined);
  const MouseCtor = view?.MouseEvent ?? (typeof MouseEvent !== "undefined" ? MouseEvent : undefined);
  if (PointerCtor) {
    body.dispatchEvent(new PointerCtor("pointerdown", { ...init, pointerType: "mouse", button: 0, isPrimary: true }));
  } else if (MouseCtor) {
    body.dispatchEvent(new MouseCtor("pointerdown", { ...init, button: 0 }));
  }
  if (MouseCtor) body.dispatchEvent(new MouseCtor("mousedown", { ...init, button: 0 }));
}
