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

test("the floating dock has return-to-center controls on the ball itself and window header", () => {
  assert.match(dock, /data-floating-chat-return="true"/);
  assert.match(dock, /data-floating-chat-return=\{ballShowsMain \? "true" : undefined\}/);
  assert.match(dock, /title=\{t\("chat\.floatingReturnToCenter"\)\}/);
});

test("the always-visible ball opens a mode-specific row of circular actions and closes until the next main/preview switch", () => {
  assert.match(dock, /showBall = true/);
  assert.match(dock, /const \[ballActionsOpen, setBallActionsOpen\] = useState\(false\)/);
  assert.match(dock, /const \[ballDismissed, setBallDismissed\] = useState\(false\)/);
  assert.match(dock, /const ballVisible = !ballDismissed && showBall && \(floating \? collapsed : true\)/);
  assert.match(dock, /useEffect\(\(\) => \{\s*setBallDismissed\(false\);\s*setBallActionsOpen\(false\);/);
  assert.match(dock, /data-floating-chat-ball-layer="true"/);
  assert.match(dock, /data-floating-chat-ball-actions=/);
  assert.match(dock, /const expandActionsRight = ballX < actionExtraWidth \+ EDGE/);
  // Close, Large, Small are round buttons beside the ball; the ball itself switches the mode:
  // Project preview in the centered chat, Main chat when already docked (same spot toggles).
  assert.match(dock, /const extraActionCount = floating \? 3 : 1;/);
  assert.match(dock, /data-floating-chat-action="close"[\s\S]*?title=\{t\("chat\.floatingCloseBall"\)\}[\s\S]*?onClick=\{dismissBall\}/);
  assert.match(dock, /data-floating-chat-action="large"[\s\S]*?title=\{t\("chat\.floatingLargeChat"\)\}[\s\S]*?expandLargeFromBall\(\)/);
  assert.match(dock, /data-floating-chat-action="small"[\s\S]*?title=\{t\("chat\.floatingSmallChat"\)\}[\s\S]*?expandFromBall\(\)/);
  assert.match(dock, /const ballShowsPreview = !floating && ballActionsOpen;/);
  assert.match(dock, /const ballShowsMain = floating && ballActionsOpen;/);
  assert.match(dock, /data-floating-chat-action=\{ballShowsPreview \? "preview" : ballShowsMain \? "main" : "ball"\}/);
  assert.match(dock, /const activateBallAction = \(\) => \{\s*setBallActionsOpen\(false\);\s*if \(floating\) \{\s*onReturnToCenter\?\.\(\);\s*return;\s*\}\s*onOpenPreview\?\.\(\);/);
  assert.match(dock, /ballShowsMain\s*\? t\("chat\.floatingMainChat"\)/);
  // Hover opens and leaving collapses the row; outside presses close a touch-opened row.
  assert.match(dock, /event\.pointerType === "mouse"\) setBallActionsOpen\(true\)/);
  assert.match(dock, /event\.pointerType === "mouse"\) setBallActionsOpen\(false\)/);
  assert.match(dock, /document\.addEventListener\("pointerdown", onPointerDown, true\)/);
  assert.match(dock, /\{ballLayer\}/);
  assert.match(source, /showBall=\{showChat\}/);
  assert.match(source, /onOpenPreview=\{currentProjectCwd \? \(\) => \{ void handleOpenPreview\(currentProjectCwd\); \} : undefined\}/);
});

test("the collapsed ball handles touch pointer moves and releases so its drag shield cannot stick", () => {
  const ballStart = dock.indexOf('data-floating-chat-ball="true"');
  const ball = dock.slice(ballStart, dock.indexOf("{running &&", ballStart));
  assert.match(ball, /onPointerMove={handleDragMove}/);
  assert.match(ball, /onPointerUp={handleDragEnd}/);
  assert.match(ball, /onPointerCancel={handleDragCancel}/);
  assert.match(ball, /event\.detail !== 0/);
  assert.match(dock, /const ballButtonStyle[\s\S]*?touchAction: "none"/);
  assert.match(dock, /target\.matches\?\.\(":focus-visible"\)/);
  assert.match(dock, /if \(lastBallPointerTypeRef\.current === "touch" && !ballActionsOpen\) \{\s*setBallActionsOpen\(true\);/);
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
    "chat.floatingCloseBall",
    "chat.floatingProjectPreview",
    "chat.floatingBallMenu",
    "chat.floatingMoveLeft",
    "chat.floatingMoveRight",
  ]) {
    assert.equal(typeof enLocale.messages[key], "string", key);
  }
});
