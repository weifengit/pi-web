// Matches the streaming token estimate shown on a reply header: CJK
// characters count about one token each, everything else about four chars a token.
const CJK_PATTERN = /[\u3000-\u30ff\u3400-\u9fff\uf900-\ufaff\u{20000}-\u{2fa1f}\uac00-\ud7af]/u;

export function estimateTokens(text: string): number {
  let cjk = 0;
  let rest = 0;
  for (const ch of text) {
    if (CJK_PATTERN.test(ch)) cjk++;
    else rest++;
  }
  return cjk + rest / 4;
}

function textOfBlock(block: Record<string, unknown>): string | null {
  if (block.type === "text" && typeof block.text === "string") return block.text;
  if (block.type === "thinking" && typeof block.thinking === "string") return block.thinking;
  if (block.type === "toolCall") {
    if (typeof block.rawInput === "string") return block.rawInput;
    return JSON.stringify(block.input ?? block.arguments ?? {}) ?? "";
  }
  return null;
}

/** The same estimate a streaming reply shows, over a stored assistant content list. */
export function estimateContentTokens(content: unknown): number {
  if (typeof content === "string") return estimateTokens(content);
  if (!Array.isArray(content)) return 0;
  let total = 0;
  for (const value of content) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const text = textOfBlock(value as Record<string, unknown>);
    if (text !== null) total += estimateTokens(text);
  }
  return total;
}
