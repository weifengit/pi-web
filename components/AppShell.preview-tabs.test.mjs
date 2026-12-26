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

test("the floating dock has return-to-center controls on the ball menu and window header", () => {
  assert.match(dock, /data-floating-chat-return="true"/);
  assert.match(dock, /data-floating-chat-return=\{item\.returnToCenter \? "true" : undefined\}/);
  assert.match(dock, /returnToCenter: true/);
  assert.match(dock, /title=\{t\("chat\.floatingReturnToCenter"\)\}/);
});

test("the always-visible ball opens a mode-specific menu and closes until the next main/preview switch", () => {
  assert.match(dock, /showBall = true/);
  assert.match(dock, /const \[ballDismissed, setBallDismissed\] = useState\(false\)/);
  assert.match(dock, /const ballVisible = !ballDismissed && showBall && \(floating \? collapsed : true\)/);
  assert.match(dock, /useEffect\(\(\) => \{\s*setBallDismissed\(false\);\s*setBallMenuOpen\(false\);/);
  assert.match(dock, /!floating && ballLayer && typeof document !== "undefined"\s*\? createPortal\(ballLayer, document\.body\)/);
  assert.match(dock, /data-floating-chat-ball="true"/);
  assert.match(dock, /data-floating-chat-menu="true"/);
  assert.match(dock, /key: "close"[\s\S]*?label: t\("chat\.floatingCloseBall"\)[\s\S]*?onClick: dismissBall/);
  // Preview/full-width mode lists Main, Small and Large chat; the centered chat lists Project preview instead.
  assert.match(dock, /\.\.\.\(floating \? \[[\s\S]*?chat\.floatingMainChat[\s\S]*?chat\.floatingSmallChat[\s\S]*?chat\.floatingLargeChat/);
  assert.match(dock, /\] : onOpenPreview \? \[\{[\s\S]*?key: "preview"[\s\S]*?label: t\("chat\.floatingProjectPreview"\)[\s\S]*?onOpenPreview\(\)/);
  assert.match(dock, /data-floating-chat-action=\{item\.key\}/);
  // Mouse hover opens, leaving waits briefly for the mouse to reach the menu.
  assert.match(dock, /event\.pointerType !== "mouse"\) return;\s*clearMenuCloseTimer\(\);\s*setBallMenuOpen\(true\)/);
  assert.match(dock, /closeMenuTimerRef\.current = window\.setTimeout\(\(\) => \{[\s\S]*?setBallMenuOpen\(false\);/);
  assert.match(source, /showBall=\{showChat\}/);
  assert.match(source, /onOpenPreview=\{currentProjectCwd \? \(\) => \{ void handleOpenPreview\(currentProjectCwd\); \} : undefined\}/);
});

test("the collapsed ball handles touch pointer moves and releases so its drag shield cannot stick", () => {
  const ballStart = dock.indexOf('data-floating-chat-ball="true"');
  const ball = dock.slice(ballStart, dock.indexOf("{running &&", ballStart));
  assert.match(ball, /onPointerMove={handleDragMove}/);
  assert.match(ball, /onPointerUp={handleDragEnd}/);
  assert.match(ball, /onPointerCancel={handleDragCancel}/);
  assert.match(ball, /event\.detail === 0/);
  assert.match(dock, /const ballButtonStyle[\s\S]*?touchAction: "none"/);
  assert.match(dock, /target\.matches\?\.\(":focus-visible"\)/);
  assert.match(dock, /if \(lastBallPointerTypeRef\.current === "touch"\) \{\s*setBallMenuOpen\(\(open\) => !open\);/);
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
