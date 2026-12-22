import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const jiti = createJiti(import.meta.url);
const { shouldDismissForPreviewPress, replayOutsidePress } = await jiti.import("./preview-popup-dismiss.ts");

class FakeFrame {}
class FakePointerEvent extends Event {
  constructor(type, init) {
    super(type, init);
    this.pointerType = init?.pointerType;
  }
}
class FakeMouseEvent extends Event {
  constructor(type, init) {
    super(type, init);
  }
}

function fakeDocument(activeElement, events = []) {
  return {
    activeElement,
    defaultView: { HTMLIFrameElement: FakeFrame, PointerEvent: FakePointerEvent, MouseEvent: FakeMouseEvent },
    body: { dispatchEvent: (event) => { events.push(event); return true; } },
  };
}

test("only focus in an embedded iframe counts as a press on the preview", () => {
  assert.equal(shouldDismissForPreviewPress(fakeDocument(new FakeFrame())), true);
  assert.equal(shouldDismissForPreviewPress(fakeDocument({})), false);
  assert.equal(shouldDismissForPreviewPress(fakeDocument(null)), false);
  assert.equal(shouldDismissForPreviewPress({ activeElement: new FakeFrame(), defaultView: null }), false);
});

test("a preview press is replayed as an outside pointerdown and mousedown on the body", () => {
  const events = [];
  const document = fakeDocument(new FakeFrame(), events);
  replayOutsidePress(document);
  assert.deepEqual(events.map((event) => [event.type, event.bubbles]), [
    ["pointerdown", true],
    ["mousedown", true],
  ]);
  assert.equal(events[0].pointerType, "mouse");
});

test("without PointerEvent the press still reaches mousedown-only handlers", () => {
  const events = [];
  const document = fakeDocument(new FakeFrame(), events);
  document.defaultView.PointerEvent = undefined;
  globalThis.PointerEvent = undefined;
  replayOutsidePress(document);
  assert.equal(events.some((event) => event.type === "mousedown"), true);
  assert.equal(events.every((event) => event.bubbles), true);
});
