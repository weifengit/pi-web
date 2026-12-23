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
  const tokens = estimateToolDefinitionsTokens(tools);
  assert.ok(tokens > 0);
});

test("context breakdown splits system prompt, tool definitions and conversation shares", () => {
  const systemPrompt = "x".repeat(400); // 100 tokens
  const tools = [{ name: "read", description: "y".repeat(80), active: true, parameters: {} }]; // >0 tokens
  const toolTokens = estimateToolDefinitionsTokens(tools);
  const breakdown = buildContextBreakdown({
    contextTokens: 1000,
    contextWindow: 1_000_000,
    systemPrompt,
    tools,
  });
  assert.equal(breakdown.systemPrompt, 100);
  assert.equal(breakdown.toolDefinitions, toolTokens);
  assert.equal(breakdown.conversation, 1000 - 100 - toolTokens);
  assert.equal(breakdown.total, 1000);
  assert.ok(Math.abs((breakdown.shares.systemPrompt ?? 0) - 10) < 1e-9);
  assert.ok(Math.abs((breakdown.shares.conversation ?? 0) - ((1000 - 100 - toolTokens) / 10)) < 1e-9);
});

test("without reported context tokens the breakdown falls back to known parts and hides missing data", () => {
  assert.equal(buildContextBreakdown({}), null);
  const breakdown = buildContextBreakdown({ systemPrompt: "x".repeat(400) });
  assert.equal(breakdown.total, 100);
  assert.equal(breakdown.systemPrompt, 100);
  assert.equal(breakdown.toolDefinitions, null);
  assert.equal(breakdown.conversation, null);
  assert.equal(breakdown.shares.systemPrompt, 100);
});
