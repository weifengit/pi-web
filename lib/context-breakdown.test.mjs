import assert from "node:assert/strict";
import test from "node:test";
import { createJiti } from "jiti";

const {
  buildContextBreakdown,
  estimateTextTokens,
  estimateToolDefinitionsTokens,
} = await createJiti(import.meta.url, { tsconfigPaths: true }).import("./context-breakdown.ts");

test("text and tool-definition token estimates follow pi's chars/4 heuristic", () => {
  assert.equal(estimateTextTokens(null), null);
  assert.equal(estimateTextTokens(""), 0);
  assert.equal(estimateTextTokens("1234"), 1);
  assert.equal(estimateTextTokens("12345"), 2);
  assert.equal(estimateToolDefinitionsTokens(null), null);
  assert.equal(estimateToolDefinitionsTokens([]), 0);
  const tools = [
    { name: "read", description: "Read a file", active: true, parameters: { type: "object" } },
    { name: "hidden", description: "Not sent", active: false, parameters: {} },
    { name: "codemode", description: "Script", active: true, declarationHidden: true, parameters: {} },
    { name: "grep", description: "Search", active: true, promptGuidelines: ["use it"], parameters: {} },
  ];
  assert.ok(estimateToolDefinitionsTokens(tools) > 0);
});

test("splits pi prompt, global/project agents + skills and tool definitions", () => {
  const systemPrompt = [
    "You are a coding assistant inside pi.",
    `<tools>\n- read: Read files\n</tools>`,
    `<project_instructions path="/Users/me/.pi/agent/AGENTS.md">\n${"g".repeat(400)}\n</project_instructions>`,
    `<project_instructions path="/work/repo/AGENTS.md">\n${"p".repeat(200)}\n</project_instructions>`,
    `<skills>\nThe following skills...\n<available_skills>\n<skill>\n<name>global</name>\n<description>d</description>\n<location>/Users/me/.pi/agent/skills/g/SKILL.md</location>\n</skill>\n<skill>\n<name>proj</name>\n<description>d</description>\n<location>/work/repo/.pi/skills/p/SKILL.md</location>\n</skill>\n</available_skills>\n</skills>`,
  ].join("\n");
  const tools = [{ name: "read", description: "Read", active: true, parameters: {} }];
  const breakdown = buildContextBreakdown({
    contextTokens: 5000,
    contextWindow: 1_000_000,
    systemPrompt,
    tools,
    projectRoot: "/work/repo",
    agentDir: "/Users/me/.pi/agent",
  });
  assert.ok(breakdown.piPrompt > 0);
  assert.ok(breakdown.piAgents > 100);
  assert.ok(breakdown.projectAgents > 50);
  assert.ok(breakdown.piSkills > 10);
  assert.ok(breakdown.projectSkills > 5);
  assert.equal(breakdown.piTools, estimateToolDefinitionsTokens(tools));
  assert.equal(breakdown.total, 5000);
  assert.equal(breakdown.conversation, 5000 - (
    breakdown.piPrompt + breakdown.piTools + breakdown.piAgents + breakdown.piSkills + breakdown.projectAgents + breakdown.projectSkills
  ));
  assert.equal(breakdown.other, 0);
  const shareSum = breakdown.piPrompt + breakdown.piTools + breakdown.piAgents + breakdown.piSkills
    + breakdown.projectAgents + breakdown.projectSkills + breakdown.conversation;
  assert.ok(Math.abs(shareSum - 5000) < 1e-6);
});

test("without reported context tokens the breakdown falls back to known parts and hides missing data", () => {
  assert.equal(buildContextBreakdown({}), null);
  const breakdown = buildContextBreakdown({ systemPrompt: "x".repeat(400) });
  assert.equal(breakdown.total, 100);
  assert.equal(breakdown.piPrompt, 100);
  assert.equal(breakdown.piTools, null);
  assert.equal(breakdown.conversation, null);
  assert.equal(breakdown.shares.piPrompt, 100);
});
