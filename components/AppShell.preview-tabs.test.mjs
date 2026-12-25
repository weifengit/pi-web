import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { createJiti } from "jiti";

const source = await readFile(new URL("./AppShell.tsx", import.meta.url), "utf8");
const dock = await readFile(new URL("./FloatingChatDock.tsx", import.meta.url), "utf8");
const { enLocale } = await createJiti(import.meta.url, { tsconfigPaths: true })
  .import("@/lib/i18n/messages/en.ts");

test("returnToChatCenter exits a center preview and full-width right panel", () => {
  const body = source.slice(source.indexOf("const returnToChatCenter = useCallback("), source.indexOf("}, [isMobile]);", source.indexOf("const returnToChatCenter = useCallback(")) + "}, [isMobile]);".length);
  assert.match(body, /setActivePreviewId\(null\);/);
  assert.match(body, /setRightPanelExpanded\(false\);/);
  assert.match(source, /<FloatingChatDock\s+floating=\{rightPanelFullWidth \|\| activePreviewTab !== null\}[\s\S]*?onReturnToCenter=\{returnToChatCenter\}/);
});

test("switching project and opening another conversation return to the chat-centered view", () => {
  const start = (name) => source.indexOf(`const ${name} = useCallback(`);
  const body = (name) => source.slice(start(name), start(name) + 900);
  assert.match(body("handleSelectSession"), /if \(!isRestore\) returnToChatCenter\(\);/);
  assert.match(body("handleNewSession"), /returnToChatCenter\(\);/);
  assert.match(body("handleOpenProjectSession"), /returnToChatCenter\(\);/);
  assert.match(body("handleSwitchProject"), /returnToChatCenter\(\);/);
  assert.match(body("handleProjectNewSession"), /returnToChatCenter\(\);/);
  // The automatic follow-project preview effect is gone: a project switch returns to chat instead.
  assert.doesNotMatch(source, /previewFollowCwdRef|previewTabForProject/);
});

test("the floating dock has return-to-center controls on the hovered ball and window header", () => {
  assert.equal(dock.match(/data-floating-chat-return="true"/g)?.length, 2, "ball action and window header");
  assert.match(dock, /onClick=\{onReturnToCenter\}/);
  assert.match(dock, /title=\{t\("chat\.floatingReturnToCenter"\)\}/);
});

test("the single collapsed ball reveals main, small and large chat actions on hover", () => {
  assert.match(dock, /const \[ballActionsOpen, setBallActionsOpen\] = useState\(false\)/);
  assert.match(dock, /event\.pointerType === "mouse"\) setBallActionsOpen\(true\)/);
  assert.match(dock, /event\.pointerType === "mouse"\) setBallActionsOpen\(false\)/);
  assert.match(dock, /data-floating-chat-ball-actions=/);
  assert.match(dock, /data-floating-chat-action="main"[\s\S]*?title=\{t\("chat\.floatingMainChat"\)\}/);
  assert.match(dock, /data-floating-chat-action="large"[\s\S]*?onClick=\{expandLargeFromBall\}[\s\S]*?title=\{t\("chat\.floatingLargeChat"\)\}/);
  assert.match(dock, /data-floating-chat-action="small"[\s\S]*?title=\{t\("chat\.floatingSmallChat"\)\}/);
  assert.match(dock, /const expandLargeFromBall = \(\) => openWindowFromBall\(true\)/);
  assert.match(dock, /const expandActionsRight = ballX < actionExtraWidth \+ EDGE/);
  // The idle ball has no separate side button; the actions only render while open.
  assert.match(dock, /\{ballActionsOpen && onReturnToCenter && \(/);
  assert.match(dock, /\{ballActionsOpen && \(/);
});

test("the collapsed ball handles touch pointer moves and releases so its drag shield cannot stick", () => {
  const ballStart = dock.indexOf('data-floating-chat-action="small"');
  const ball = dock.slice(ballStart, dock.indexOf("{running &&", ballStart));
  assert.match(ball, /onPointerMove={handleDragMove}/);
  assert.match(ball, /onPointerUp={handleDragEnd}/);
  assert.match(ball, /onPointerCancel={handleDragCancel}/);
  assert.match(dock, /const ballButtonStyle[\s\S]*?touchAction: "none"/);
  assert.match(dock, /target\.matches\?\.\(":focus-visible"\)/);
  assert.match(dock, /if \(ball\) setBallActionsOpen\(false\)/);
  assert.match(dock, /window\.addEventListener\("pointerup", finish\)/);
  assert.match(dock, /window\.addEventListener\("pointercancel", cancel\)/);
});

test("the maximized chat window can dock on the left or right and remembers the choice", () => {
  assert.match(dock, /data-floating-chat-side=\{floating && maximized \? largeSide : undefined\}/);
  assert.match(dock, /data-floating-chat-side-toggle="true"/);
  assert.match(dock, /largeSide === "left" \? \{ left: LARGE_MARGIN \} : \{ right: LARGE_MARGIN \}/);
  assert.match(dock, /window\.localStorage\.setItem\(FLOATING_CHAT_SIDE_KEY, serializeFloatingChatSide\(next\)\)/);
  assert.match(dock, /t\(largeSide === "left" \? "chat\.floatingMoveRight" : "chat\.floatingMoveLeft"\)/);
});

test("a preview tab toggles both ways: click enters the preview, clicking the active tab returns to chat", () => {
  assert.match(source, /onSelectTab=\{\(id\) => setActivePreviewId\(\(current\) => current === id \? null : id\)\}/);
  assert.match(source, /<FloatingChatDock\s+floating=\{rightPanelFullWidth \|\| activePreviewTab !== null\}/);
});

test("new floating chat labels exist in the message catalog", () => {
  for (const key of [
    "chat.floatingReturnToCenter",
    "chat.floatingMainChat",
    "chat.floatingSmallChat",
    "chat.floatingLargeChat",
    "chat.floatingMoveLeft",
    "chat.floatingMoveRight",
  ]) {
    assert.equal(typeof enLocale.messages[key], "string", key);
  }
});
