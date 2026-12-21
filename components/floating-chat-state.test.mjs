import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  clampFloatingChatPosition,
  FLOATING_CHAT_KEY,
  FLOATING_CHAT_SIDE_KEY,
  restoreFloatingChat,
  restoreFloatingChatSide,
  serializeFloatingChat,
  serializeFloatingChatSide,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./floating-chat-state.ts");

test("a saved floating chat spot round-trips", () => {
  const saved = serializeFloatingChat({ x: 120, y: 80 });
  assert.equal(FLOATING_CHAT_KEY, "pi-web:floating-chat");
  assert.deepEqual(restoreFloatingChat(saved), { x: 120, y: 80 });
});

test("missing or broken saved state falls back to the bottom-right anchor", () => {
  assert.deepEqual(restoreFloatingChat(null), { x: null, y: null });
  assert.deepEqual(restoreFloatingChat("{"), { x: null, y: null });
  assert.deepEqual(restoreFloatingChat(JSON.stringify({ x: 10, y: "12" })), { x: null, y: null });
});

test("clamping keeps the panel inside the viewport with a margin", () => {
  const size = { width: 400, height: 560 };
  const viewport = { width: 1280, height: 800 };
  assert.deepEqual(clampFloatingChatPosition({ x: -50, y: -20 }, size, viewport), { x: 8, y: 8 });
  assert.deepEqual(clampFloatingChatPosition({ x: 2000, y: 900 }, size, viewport), { x: 872, y: 232 });
  assert.deepEqual(clampFloatingChatPosition({ x: 300, y: 100 }, size, viewport), { x: 300, y: 100 });
});

test("a viewport smaller than the panel keeps the top-left margin", () => {
  assert.deepEqual(
    clampFloatingChatPosition({ x: 100, y: 100 }, { width: 400, height: 560 }, { width: 320, height: 480 }),
    { x: 8, y: 8 },
  );
});

test("the large floating chat remembers whether it docks on the left or right", () => {
  assert.equal(FLOATING_CHAT_SIDE_KEY, "pi-web:floating-chat-side");
  assert.equal(restoreFloatingChatSide(null), "right");
  assert.equal(restoreFloatingChatSide("{"), "right");
  assert.equal(restoreFloatingChatSide(JSON.stringify({ side: "top" })), "right");
  assert.equal(restoreFloatingChatSide(serializeFloatingChatSide("left")), "left");
  assert.equal(restoreFloatingChatSide(serializeFloatingChatSide("right")), "right");
});
