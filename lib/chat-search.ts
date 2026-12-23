import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { SIDE_BOUNDARY_MESSAGE_TYPE, SIDE_SESSION_NAME } from "./session-family";
import { parseTerms } from "./search-terms";
import type { ChatCostModelUsage, ChatCostTokens } from "./chat-cost";
import { isOffPeakUsageTime } from "./session-cost";
import type { SessionInfo } from "./types";

const MAX_FILES = 500;
const MAX_RESULT_SESSIONS = 30;
const MAX_RESULT_QUESTIONS = 12;
const MAX_RESULT_PARAGRAPHS = 8;
const MAX_SESSIONS = 400;
const MAX_SESSION_CHARS = 8_000_000;
const MAX_FILE_BYTES = 16 * 1024 * 1024;
const MAX_LINE_CHARS = 1024 * 1024;
const TIME_BUDGET_MS = 6000;
const SNIPPET_CHARS = 150;
const QUESTION_CHARS = 180;
const ANCHOR_CHARS = 80;
const MAX_MESSAGE_FILES = 6;
const CACHE_TEXT_CHARS = 32 * 1024 * 1024;

export type ChatSearchScope = "all" | "session-question" | "session" | "question" | "paragraph";

export interface ChatSearchFilters {
  /** Local calendar day (YYYY-MM-DD), inclusive. */
  since?: string;
  /** Local calendar day (YYYY-MM-DD), inclusive. */
  until?: string;
  /** Latest N turns of each session; 0 or omitted = unlimited. */
  turns?: number;
}

export interface ChatSearchParagraphResult {
  turn: number;
  /** Paragraph number within its turn (1-based); file rows carry 0. */
  index: number;
  kind: "text" | "file";
  entryId?: string;
  blockIndex?: number;
  /** Snippet around the earliest matched term, or empty for a file row. */
  text: string;
  hits: number;
  textMatched: boolean;
  matchedFiles: string[];
  outputFiles: string[];
}

export interface ChatSearchQuestionResult {
  turn: number;
  entryId?: string;
  anchor: string;
  text: string;
  matched: boolean;
  textMatched: boolean;
  inputFiles: string[];
  matchedFiles: string[];
  paragraphTotal: number;
  fileTotal: number;
  paragraphs: ChatSearchParagraphResult[];
}

export interface ChatSearchSessionResult {
  session: SessionInfo;
  /** The session's displayed title. */
  title: string;
  /** Whether the session title itself matched the query. */
  matched: boolean;
  questionTotal: number;
  paragraphTotal: number;
  questions: ChatSearchQuestionResult[];
}

export interface ChatSearchStats {
  sessions: number;
  questions: number;
  paragraphs: number;
  indexed: number;
  truncated: boolean;
  matchMs: number;
  tookMs: number;
}

export interface ChatSearchResponse {
  query: string;
  scope: ChatSearchScope;
  sessions: ChatSearchSessionResult[];
  stats: ChatSearchStats;
}

export interface ChatSearchOptions {
  scope?: ChatSearchScope;
  filters?: ChatSearchFilters;
  /** Search just this session (the in-conversation panel). */
  sessionId?: string;
  requestSignal?: AbortSignal;
}

const SCOPES: Record<ChatSearchScope, { session: boolean; question: boolean; paragraph: boolean }> = {
  all: { session: true, question: true, paragraph: true },
  "session-question": { session: true, question: true, paragraph: false },
  session: { session: true, question: false, paragraph: false },
  question: { session: false, question: true, paragraph: false },
  paragraph: { session: false, question: false, paragraph: true },
};

const SCOPES_VALID = new Set<ChatSearchScope>(Object.keys(SCOPES) as ChatSearchScope[]);
export function isChatSearchScope(value: unknown): value is ChatSearchScope {
  return typeof value === "string" && SCOPES_VALID.has(value as ChatSearchScope);
}

const PATH_KEYS = ["path", "file_path", "filePath", "filepath", "target", "filename"];
const NAME_KEYS = ["title", "name", "filename", "file_name", "path"];

interface ParsedQuestionPart {
  text: string;
  files: string[];
  entryId?: string;
}

interface ParsedParagraph {
  kind: "text" | "file";
  text: string;
  files: string[];
  entryId?: string;
  blockIndex?: number;
  time: number;
}

interface ParsedTurn {
  turn: number;
  time: number;
  parts: ParsedQuestionPart[];
  paragraphs: ParsedParagraph[];
  /** Token and cost usage attached to this turn, grouped by model. */
  usages: Map<string, ChatCostModelUsage>;
}

interface ParsedChatSession {
  turns: ParsedTurn[];
  chars: number;
  side: boolean;
  pastBoundary: boolean;
  capped: boolean;
  /** Returned early or skipped a line while parsing. */
  incomplete?: boolean;
  /** Parsed for usage only (cost stats): no paragraphs, files or text bodies. */
  usageOnly?: boolean;
}

interface CachedChatSession extends ParsedChatSession {
  mtimeMs: number;
  size: number;
  modified: string;
}

interface ScanFlags {
  /** Returned early (deadline, abort) or skipped a line: the parse is incomplete. */
  incomplete: boolean;
  capped: boolean;
  pastBoundary: boolean;
}

const cache = { sessions: new Map<string, CachedChatSession>(), textChars: 0 };

function dropCached(path: string) {
  const entry = cache.sessions.get(path);
  if (!entry) return;
  cache.sessions.delete(path);
  cache.textChars -= entry.chars;
}

function pruneCache(live: ReadonlySet<string>) {
  for (const path of cache.sessions.keys()) if (!live.has(path)) dropCached(path);
}

async function fileStamp(path: string) {
  try {
    const value = await stat(path);
    return { mtimeMs: value.mtimeMs, size: value.size };
  } catch {
    return undefined;
  }
}

function rememberSession(path: string, stamp: { mtimeMs: number; size: number }, modified: string, parsed: ParsedChatSession) {
  if (parsed.chars > CACHE_TEXT_CHARS) return;
  const existing = cache.sessions.get(path);
  const projected = cache.textChars - (existing?.chars ?? 0) + parsed.chars;
  if (projected > CACHE_TEXT_CHARS) {
    // Drop sessions older than this one first: a scan runs newest first, so keeping
    // the newest by modified time matches the order queries reuse them.
    const older: [string, CachedChatSession][] = [];
    for (const entry of cache.sessions) if (entry[0] !== path && entry[1].modified < modified) older.push(entry);
    older.sort((left, right) => (left[1].modified < right[1].modified ? -1 : left[1].modified > right[1].modified ? 1 : 0));
    let needed = projected - CACHE_TEXT_CHARS;
    let count = 0;
    while (count < older.length && needed > 0) needed -= older[count++][1].chars;
    if (needed > 0) return;
    for (let index = 0; index < count; index++) dropCached(older[index][0]);
  }
  dropCached(path);
  cache.sessions.set(path, { ...parsed, mtimeMs: stamp.mtimeMs, size: stamp.size, modified });
  cache.textChars += parsed.chars;
}

async function cachedSession(path: string, side: boolean): Promise<CachedChatSession | undefined> {
  const entry = cache.sessions.get(path);
  if (!entry) return undefined;
  const stamp = await fileStamp(path);
  if (!stamp || stamp.mtimeMs !== entry.mtimeMs || stamp.size !== entry.size || entry.side !== side) {
    dropCached(path);
    return undefined;
  }
  return entry;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;
}

function entryTime(entry: Record<string, unknown>, message?: Record<string, unknown>): number {
  const raw = entry.timestamp ?? message?.timestamp;
  if (typeof raw === "number" && Number.isFinite(raw) && raw > 0) return raw;
  if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) return parsed;
  }
  return 0;
}

function textBlocks(content: unknown): string[] {
  if (typeof content === "string") return [content];
  if (!Array.isArray(content)) return [];
  const blocks: string[] = [];
  for (const block of content) {
    const record = asRecord(block);
    if (!record || record.type !== "text" || typeof record.text !== "string") continue;
    const text = record.text.trim();
    if (text) blocks.push(text);
  }
  return blocks;
}

function textOfContent(content: unknown): string {
  return textBlocks(content).join("\n\n");
}

function splitParagraphs(text: string): string[] {
  return text
    .split(/\n\s*\n/)
    .map((part) => part.replace(/\s+/g, " ").trim())
    .filter((part) => part !== "");
}

function parseArguments(raw: unknown): Record<string, unknown> | undefined {
  const record = asRecord(raw);
  if (record) return record;
  if (typeof raw !== "string" || raw.trim() === "") return undefined;
  try {
    return asRecord(JSON.parse(raw));
  } catch {
    return undefined;
  }
}

function looksLikePath(value: string): boolean {
  const text = value.trim();
  if (text === "" || text.length > 160) return false;
  if (/[\r\n]/.test(text)) return false;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) return false;
  if (/\s/.test(text)) return false;
  return text.includes("/") || text.includes("\\") || /\.[A-Za-z0-9]{1,8}$/.test(text);
}

function basename(value: string): string {
  const text = value.replace(/\\/g, "/");
  const name = text.slice(text.lastIndexOf("/") + 1).trim();
  if (name === "" || name.length > 120 || /[\r\n]/.test(name)) return "";
  return name;
}

function pushUnique(list: string[], value: string, cap: number) {
  if (list.length >= cap || list.includes(value)) return;
  list.push(value);
}

function pathsIn(args: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of PATH_KEYS) {
    const value = args[key];
    if (typeof value === "string" && value !== "") out.push(value);
  }
  for (const key of ["files", "paths"]) {
    const value = args[key];
    if (!Array.isArray(value)) continue;
    for (const item of value) {
      if (typeof item === "string") out.push(item);
      else {
        const record = asRecord(item);
        if (!record) continue;
        for (const pathKey of PATH_KEYS) {
          if (typeof record[pathKey] === "string" && record[pathKey] !== "") out.push(record[pathKey] as string);
        }
      }
    }
  }
  return out.filter(looksLikePath).map(basename).filter((name) => name !== "");
}

function patchPaths(args: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const key of ["patch", "input", "diff", "text"]) {
    const value = args[key];
    if (typeof value !== "string") continue;
    for (const line of value.split("\n")) {
      const match = /^\*\*\* (?:Add|Update|Delete) File: (.+)$/.exec(line.trim());
      if (match) out.push(match[1].trim());
    }
  }
  return out.filter(looksLikePath).map(basename).filter((name) => name !== "");
}

function nameOf(block: Record<string, unknown>): string | undefined {
  const read = (record: Record<string, unknown>): string | undefined => {
    for (const key of NAME_KEYS) {
      const value = record[key];
      if (typeof value === "string" && value.trim() !== "") return basename(value) || value.trim();
    }
    return undefined;
  };
  return read(block) ?? (asRecord(block.attachment) ? read(asRecord(block.attachment)!) : undefined);
}

function inputFilesOf(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const block of content) {
    const record = asRecord(block);
    if (!record || record.type === "text" || record.type === "reasoning") continue;
    const name = nameOf(record);
    if (name) pushUnique(out, name, MAX_MESSAGE_FILES);
  }
  return out;
}

function outputFilesOf(content: unknown): { files: string[]; firstToolBlockIndex?: number } {
  if (!Array.isArray(content)) return { files: [] };
  const files: string[] = [];
  let firstToolBlockIndex: number | undefined;
  for (let index = 0; index < content.length; index++) {
    const block = asRecord(content[index]);
    if (!block || block.type !== "toolCall") continue;
    if (firstToolBlockIndex === undefined) firstToolBlockIndex = index;
    const args = parseArguments(block.arguments ?? block.input);
    if (!args) continue;
    for (const path of pathsIn(args)) pushUnique(files, path, MAX_MESSAGE_FILES);
    for (const path of patchPaths(args)) pushUnique(files, path, MAX_MESSAGE_FILES);
  }
  return { files, ...(firstToolBlockIndex !== undefined ? { firstToolBlockIndex } : {}) };
}

function emptyTokens(): ChatCostTokens {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
}

function emptyUsage(provider: string, modelId: string): ChatCostModelUsage {
  return {
    provider,
    modelId,
    tokens: emptyTokens(),
    timeTokens: { peak: emptyTokens(), offPeak: emptyTokens() },
    cost: 0,
    costBreakdown: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
}

function readUsage(value: unknown, provider: string, modelId: string): ChatCostModelUsage | null {
  const record = asRecord(value);
  if (!record) return null;
  const number = (input: unknown) => typeof input === "number" && Number.isFinite(input) ? input : 0;
  const tokens = {
    input: number(record.input),
    output: number(record.output),
    cacheRead: number(record.cacheRead),
    cacheWrite: number(record.cacheWrite),
  };
  const total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
  const cost = asRecord(record.cost);
  const reported = number(cost?.total);
  const breakdown = {
    input: number(cost?.input),
    output: number(cost?.output),
    cacheRead: number(cost?.cacheRead),
    cacheWrite: number(cost?.cacheWrite),
  };
  if (total <= 0 && reported <= 0 && breakdown.input + breakdown.output + breakdown.cacheRead + breakdown.cacheWrite <= 0) {
    return null;
  }
  return {
    provider,
    modelId,
    tokens: { ...tokens, total },
    cost: reported,
    costBreakdown: breakdown,
  };
}

function modelOf(record: Record<string, unknown>, fallback: { provider: string; modelId: string }): { provider: string; modelId: string } {
  const provider = typeof record.provider === "string" ? record.provider.trim() : "";
  const modelId = typeof record.modelId === "string"
    ? record.modelId.trim()
    : typeof record.model === "string" ? record.model.trim() : "";
  return {
    provider: provider || fallback.provider,
    modelId: modelId || fallback.modelId,
  };
}

function addTokensTo(target: ChatCostTokens, tokens: ChatCostTokens): void {
  target.input += tokens.input;
  target.output += tokens.output;
  target.cacheRead += tokens.cacheRead;
  target.cacheWrite += tokens.cacheWrite;
  target.total = target.input + target.output + target.cacheRead + target.cacheWrite;
}

function addTurnUsage(turn: ParsedTurn, usage: ChatCostModelUsage | null, timeMs: number) {
  if (!usage) return;
  const key = `${usage.provider}\u0000${usage.modelId}`;
  const current = turn.usages.get(key) ?? emptyUsage(usage.provider, usage.modelId);
  addTokensTo(current.tokens, usage.tokens);
  current.timeTokens ??= { peak: emptyTokens(), offPeak: emptyTokens() };
  addTokensTo(isOffPeakUsageTime(timeMs) ? current.timeTokens.offPeak : current.timeTokens.peak, usage.tokens);
  current.cost += usage.cost;
  current.costBreakdown.input += usage.costBreakdown.input;
  current.costBreakdown.output += usage.costBreakdown.output;
  current.costBreakdown.cacheRead += usage.costBreakdown.cacheRead;
  current.costBreakdown.cacheWrite += usage.costBreakdown.cacheWrite;
  turn.usages.set(key, current);
}

async function parseSessionFile(
  path: string,
  side: boolean,
  signal: AbortSignal | undefined,
  deadline: number,
  options: { complete?: boolean; usageOnly?: boolean } = {},
): Promise<ParsedChatSession> {
  const complete = options.complete === true;
  const usageOnly = options.usageOnly === true;
  const flags: ScanFlags = { incomplete: false, capped: false, pastBoundary: !side };
  const turns: ParsedTurn[] = [];
  let current: ParsedTurn | undefined;
  let currentModel = { provider: "", modelId: "" };
  let ordinal = 0;
  let chars = 0;

  const nextTurn = (time: number): ParsedTurn => {
    ordinal += 1;
    const turn: ParsedTurn = { turn: ordinal, time, parts: [], paragraphs: [], usages: new Map() };
    turns.push(turn);
    current = turn;
    return turn;
  };
  const stampTurn = (turn: ParsedTurn, time: number) => {
    if (turn.time === 0 && time > 0) turn.time = time;
  };

  const stream = createReadStream(path, {
    encoding: "utf8",
    ...(complete ? {} : { end: MAX_FILE_BYTES - 1 }),
    ...(signal ? { signal } : {}),
  });
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (signal?.aborted || (!complete && Date.now() >= deadline)) {
        flags.incomplete = true;
        break;
      }
      // A side chat copies its parent's whole history first: lines before its
      // boundary are skipped before parsing, unless they might be the boundary.
      if (!flags.pastBoundary && !line.includes(SIDE_BOUNDARY_MESSAGE_TYPE)) continue;
      if (!complete && line.length > MAX_LINE_CHARS) {
        flags.incomplete = true;
        continue;
      }
      let parsed: unknown;
      try { parsed = JSON.parse(line); } catch { continue; }
      const entry = asRecord(parsed);
      if (!entry) continue;
      if (entry.type === "custom_message" && entry.customType === SIDE_BOUNDARY_MESSAGE_TYPE) {
        flags.pastBoundary = true;
        continue;
      }
      if (!flags.pastBoundary) continue;
      if (entry.type === "model_change") {
        currentModel = modelOf(entry, currentModel);
        continue;
      }
      if (entry.type === "compaction" || entry.type === "branch_summary" || entry.type === "usage") {
        const model = modelOf(entry, currentModel);
        const usage = readUsage(entry.usage, model.provider, model.modelId);
        if (usage) {
          const time = entryTime(entry);
          const turn = current ?? nextTurn(time);
          stampTurn(turn, time);
          addTurnUsage(turn, usage, time);
          chars += usageOnly ? line.length : 32;
        }
        continue;
      }
      if (entry.type !== "message") continue;
      const message = asRecord(entry.message);
      if (!message) continue;
      const role = message.role;
      const content = message.content;
      const entryId = typeof entry.id === "string" && entry.id ? entry.id : undefined;
      const time = entryTime(entry, message);

      if (role === "user") {
        const text = textOfContent(content);
        const files = usageOnly ? [] : inputFilesOf(content);
        if (text === "" && files.length === 0) continue;
        // Every user message starts a turn, as pi-web's transcript groups them.
        const turn = nextTurn(time);
        turn.parts.push({ text: usageOnly ? "" : text, files, ...(entryId ? { entryId } : {}) });
        chars += usageOnly ? line.length : text.length + files.join(" ").length + 64;
        continue;
      }

      if (role === "toolResult") {
        const model = modelOf(message, currentModel);
        const usage = readUsage(message.usage, model.provider, model.modelId);
        if (usage) {
          const turn = current ?? nextTurn(time);
          stampTurn(turn, time);
          addTurnUsage(turn, usage, time);
          chars += usageOnly ? line.length : 32;
        }
        continue;
      }

      if (role === "assistant") {
        const messageModel = modelOf(message, currentModel);
        if (messageModel.provider || messageModel.modelId) currentModel = messageModel;
        const usage = readUsage(message.usage, messageModel.provider, messageModel.modelId);
        if (usageOnly) {
          if (!usage) continue;
          const turn = current ?? nextTurn(time);
          stampTurn(turn, time);
          addTurnUsage(turn, usage, time);
          chars += line.length;
          continue;
        }
        if (!Array.isArray(content) && typeof content !== "string") {
          if (usage) {
            const turn = current ?? nextTurn(time);
            stampTurn(turn, time);
            addTurnUsage(turn, usage, time);
            chars += 32;
          }
          continue;
        }
        const combinedText = textOfContent(content);
        const { files, firstToolBlockIndex } = outputFilesOf(content);
        if (combinedText === "" && files.length === 0 && !usage) continue;
        const turn = current ?? nextTurn(time);
        stampTurn(turn, time);
        if (usage) {
          addTurnUsage(turn, usage, time);
          chars += 32;
        }
        if (combinedText === "" && files.length === 0) continue;
        const blocks = typeof content === "string" ? [{ type: "text", text: content }] : content as unknown[];
        for (let blockIndex = 0; blockIndex < blocks.length; blockIndex++) {
          const block = asRecord(blocks[blockIndex]);
          if (!block || block.type !== "text" || typeof block.text !== "string") continue;
          for (const paragraph of splitParagraphs(block.text)) {
            turn.paragraphs.push({
              kind: "text",
              text: paragraph,
              files: [],
              ...(entryId ? { entryId } : {}),
              blockIndex,
              time,
            });
            chars += paragraph.length + 24;
          }
        }
        /* A tool-only step still names files; give them a row of their own so they are searchable. */
        if (files.length > 0 && !files.every((name) => combinedText.includes(name))) {
          turn.paragraphs.push({
            kind: "file",
            text: "",
            files,
            ...(entryId ? { entryId } : {}),
            ...(firstToolBlockIndex !== undefined ? { blockIndex: firstToolBlockIndex } : {}),
            time,
          });
          chars += files.join(" ").length + 24;
        }
      }
    }
  } catch {
    flags.incomplete = true;
  } finally {
    flags.capped = !complete && stream.bytesRead >= MAX_FILE_BYTES;
    lines.close();
    stream.destroy();
  }

  return {
    turns: turns.filter((turn) => turn.parts.length > 0 || turn.paragraphs.length > 0 || turn.usages.size > 0),
    chars,
    side,
    pastBoundary: flags.pastBoundary,
    capped: flags.capped,
    ...(flags.incomplete ? { incomplete: true } : {}),
    ...(usageOnly ? { usageOnly: true } : {}),
  };
}

function dayStartMs(value: string | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day, 0, 0, 0, 0);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

function dayEndMs(value: string | undefined): number | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const [year, month, day] = value.split("-").map(Number);
  const date = new Date(year, month - 1, day, 23, 59, 59, 999);
  return Number.isNaN(date.getTime()) ? null : date.getTime();
}

function inWindow(time: number, since: number | null, until: number | null): boolean {
  if (since === null && until === null) return true;
  if (time <= 0) return false;
  if (since !== null && time < since) return false;
  if (until !== null && time > until) return false;
  return true;
}

function containsAll(text: string, words: readonly string[]): boolean {
  if (text === "") return false;
  const lower = text.toLowerCase();
  for (const word of words) if (!lower.includes(word)) return false;
  return true;
}

function matchesFiles(files: readonly string[], words: readonly string[]): string[] {
  return files.filter((name) => containsAll(name, words));
}

function countHits(text: string, words: readonly string[]): number {
  const lower = text.toLowerCase();
  let total = 0;
  for (const word of words) {
    let from = 0;
    while (total < 60) {
      const at = lower.indexOf(word, from);
      if (at < 0) break;
      total += 1;
      from = at + word.length;
    }
  }
  return total;
}

function snippetOf(text: string, words: readonly string[], budget: number): string {
  const lower = text.toLowerCase();
  let anchor = -1;
  for (const word of words) {
    const at = lower.indexOf(word);
    if (at >= 0 && (anchor < 0 || at < anchor)) anchor = at;
  }
  if (anchor < 0) anchor = 0;
  const start = Math.max(0, anchor - Math.floor(budget / 4));
  const end = Math.min(text.length, start + budget);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
}

function titleForMatch(session: SessionInfo): string {
  const name = session.name?.trim() ?? "";
  if (session.relation?.kind === "side") return name && name !== SIDE_SESSION_NAME ? name : "";
  return name || session.firstMessage || "";
}

function displayTitle(session: SessionInfo): string {
  const name = session.name?.trim() ?? "";
  if (session.relation?.kind === "side") return name && name !== SIDE_SESSION_NAME ? name : session.firstMessage || session.id;
  return name || session.firstMessage || session.id;
}

function emptyResponse(query: string, scope: ChatSearchScope, indexed: number, started: number): ChatSearchResponse {
  return {
    query,
    scope,
    sessions: [],
    stats: {
      sessions: 0,
      questions: 0,
      paragraphs: 0,
      indexed,
      truncated: false,
      matchMs: 0,
      tookMs: Date.now() - started,
    },
  };
}

export async function searchChatSessions(
  sessions: readonly SessionInfo[],
  query: string,
  options: ChatSearchOptions = {},
): Promise<ChatSearchResponse> {
  const started = Date.now();
  const scope = isChatSearchScope(options.scope) ? options.scope : "all";
  const needle = query.trim();
  if (needle.length > 200) throw new RangeError("Search query exceeds 200 characters");
  if (needle === "") return emptyResponse(query, scope, 0, started);

  const parsedTerms = parseTerms(needle);
  const words = [...new Set(parsedTerms.length > 0 ? parsedTerms : [needle])].map((term) => term.toLowerCase());
  const spec = SCOPES[scope];
  // The in-conversation panel only has question and reply layers; a title hit
  // there would have no row to land on, so it searches content alone.
  const matchSpec = options.sessionId && scope === "all" ? { ...spec, session: false } : spec;
  const sinceMs = dayStartMs(options.filters?.since);
  const untilMs = dayEndMs(options.filters?.until);
  const rawTurns = Number(options.filters?.turns);
  const turnLimit = Number.isFinite(rawTurns) && rawTurns > 0 ? Math.min(Math.floor(rawTurns), 5000) : 0;

  const deadline = Date.now() + TIME_BUDGET_MS;
  const timeout = AbortSignal.timeout(TIME_BUDGET_MS);
  const signal = options.requestSignal ? AbortSignal.any([options.requestSignal, timeout]) : timeout;

  const sessionIds = new Set(sessions.map((session) => session.id));
  const candidates = sessions
    .filter((session) => !session.transient && session.path)
    .filter((session) => !options.sessionId || session.id === options.sessionId)
    .filter((session) => session.relation?.kind !== "side" || sessionIds.has(session.relation.parentSessionId))
    .sort((a, b) => b.modified.localeCompare(a.modified));

  const scoped = candidates.slice(0, MAX_SESSIONS);
  pruneCache(new Set(scoped.map((session) => session.path)));
  const response: ChatSearchResponse = emptyResponse(query, scope, scoped.length, started);
  if (candidates.length > scoped.length) response.stats.truncated = true;

  const matchStarted = Date.now();
  let budget = MAX_SESSION_CHARS;

  for (const session of scoped) {
    if (response.sessions.length >= MAX_RESULT_SESSIONS || signal.aborted || Date.now() >= deadline) {
      response.stats.truncated = true;
      break;
    }
    if (budget <= 0) {
      response.stats.truncated = true;
      break;
    }
    const side = session.relation?.kind === "side";
    let parsed: (ParsedChatSession & { mtimeMs?: number; size?: number }) | undefined;
    let capped = false;
    let incomplete = false;
    const cached = await cachedSession(session.path, side);
    if (cached && !cached.usageOnly) {
      parsed = cached;
      capped = cached.capped;
    } else {
      const before = await fileStamp(session.path);
      if (!before) {
        // Missing/unreadable files must not hide other results; report it as a partial answer.
        response.stats.truncated = true;
        continue;
      }
      const read = await parseSessionFile(session.path, side, signal, deadline);
      incomplete = Boolean(read.incomplete);
      capped = read.capped;
      parsed = read;
      if (!incomplete && !signal.aborted) rememberSession(session.path, before, session.modified, read);
    }
    budget -= parsed.chars;
    if (capped) response.stats.truncated = true;
    if (incomplete) response.stats.truncated = true;
    // A side chat without its boundary wrote no searchable part of its own.
    if (side && !parsed.pastBoundary) continue;

    const title = titleForMatch(session);
    const sessionMatched = matchSpec.session && containsAll(title, words);
    const lastTurn = parsed.turns.length > 0 ? parsed.turns[parsed.turns.length - 1].turn : -1;
    const minTurn = turnLimit > 0 && lastTurn >= 0 ? lastTurn - turnLimit + 1 : Number.NEGATIVE_INFINITY;
    const questions: ChatSearchQuestionResult[] = [];
    let totalParagraphs = 0;

    for (const turn of parsed.turns) {
      totalParagraphs += turn.paragraphs.length;
      if (turn.turn < minTurn) continue;
      if (!inWindow(turn.time, sinceMs, untilMs)) continue;

      const matchedPart = matchSpec.question
        ? turn.parts.find((part) => (part.text !== "" && containsAll(part.text, words)) || matchesFiles(part.files, words).length > 0)
        : undefined;
      const partTextHit = matchSpec.question
        ? turn.parts.find((part) => part.text !== "" && containsAll(part.text, words))
        : undefined;
      const questionMatched = matchedPart !== undefined;
      const questionFiles: string[] = [];
      for (const part of turn.parts) for (const name of part.files) pushUnique(questionFiles, name, MAX_FILES);
      const anchorPart = matchedPart ?? turn.parts[0];
      const anchorText = anchorPart?.text ?? "";
      const matchedFiles = matchedPart && matchSpec.question ? matchesFiles(matchedPart.files, words) : [];

      const matchedParagraphs: ChatSearchParagraphResult[] = [];
      const textRows: ChatSearchParagraphResult[] = [];
      const fileRows: ChatSearchParagraphResult[] = [];
      let paragraphIndex = 0;
      for (const paragraph of turn.paragraphs) {
        const isFile = paragraph.kind === "file";
        if (!isFile) paragraphIndex += 1;
        const textMatched = matchSpec.paragraph && !isFile && containsAll(paragraph.text, words);
        const fileHits = matchSpec.paragraph && isFile ? matchesFiles(paragraph.files, words) : [];
        if (!textMatched && fileHits.length === 0) continue;
        const row: ChatSearchParagraphResult = {
          turn: turn.turn,
          index: isFile ? 0 : paragraphIndex,
          kind: paragraph.kind,
          ...(paragraph.entryId ? { entryId: paragraph.entryId } : {}),
          ...(paragraph.blockIndex !== undefined ? { blockIndex: paragraph.blockIndex } : {}),
          text: isFile ? "" : snippetOf(paragraph.text, words, SNIPPET_CHARS),
          hits: (textMatched ? countHits(paragraph.text, words) : 0) + fileHits.length,
          textMatched,
          matchedFiles: fileHits,
          outputFiles: paragraph.files,
        };
        matchedParagraphs.push(row);
        if (isFile) fileRows.push(row);
        else textRows.push(row);
      }
      if (!questionMatched && matchedParagraphs.length === 0) continue;

      // Text answers first so tool-only steps cannot fill a turn's whole budget with file rows.
      const seenFiles = new Set<string>();
      const uniqueFileRows = fileRows.filter((row) => {
        const key = row.outputFiles.join("|");
        if (seenFiles.has(key)) return false;
        seenFiles.add(key);
        return true;
      });
      const cappedRows = textRows.slice(0, MAX_RESULT_PARAGRAPHS);
      if (cappedRows.length < MAX_RESULT_PARAGRAPHS) {
        cappedRows.push(...uniqueFileRows.slice(0, MAX_RESULT_PARAGRAPHS - cappedRows.length));
      }
      if (matchedParagraphs.length > cappedRows.length) response.stats.truncated = true;

      const firstParagraphEntry = turn.paragraphs.find((paragraph) => paragraph.entryId)?.entryId;
      const entryId = anchorPart?.entryId ?? matchedParagraphs[0]?.entryId ?? firstParagraphEntry;
      questions.push({
        turn: turn.turn,
        ...(entryId ? { entryId } : {}),
        anchor: anchorText !== "" ? anchorText.slice(0, ANCHOR_CHARS) : anchorPart?.files[0] ?? "",
        text: anchorText === "" ? "" : snippetOf(anchorText, words, QUESTION_CHARS),
        matched: questionMatched,
        textMatched: partTextHit !== undefined,
        inputFiles: questionFiles,
        matchedFiles,
        paragraphTotal: matchedParagraphs.length,
        fileTotal: uniqueFileRows.length,
        paragraphs: cappedRows,
      });
    }

    if (!sessionMatched && questions.length === 0) continue;
    if (response.sessions.length >= MAX_RESULT_SESSIONS) {
      response.stats.truncated = true;
      break;
    }
    if (questions.length > MAX_RESULT_QUESTIONS) response.stats.truncated = true;
    const keptQuestions = questions.slice(0, MAX_RESULT_QUESTIONS);
    response.sessions.push({
      session,
      title: displayTitle(session),
      matched: sessionMatched,
      questionTotal: parsed.turns.length,
      paragraphTotal: totalParagraphs,
      questions: keptQuestions,
    });
    response.stats.questions += keptQuestions.length;
    response.stats.paragraphs += keptQuestions.reduce((sum, question) => sum + question.paragraphs.length, 0);
  }

  response.stats.sessions = response.sessions.length;
  response.stats.matchMs = Date.now() - matchStarted;
  response.stats.tookMs = Date.now() - started;
  return response;
}

export interface ChatCostSessionUsage {
  session: SessionInfo;
  title: string;
  turns: number;
  tokens: ChatCostTokens;
  reportedCost: number;
  costBreakdown: { input: number; output: number; cacheRead: number; cacheWrite: number };
  models: ChatCostModelUsage[];
}

export interface ChatCostUsageResponse {
  sessions: ChatCostSessionUsage[];
  truncated: boolean;
  indexed: number;
  tookMs: number;
}

function mergeModelUsage(target: Map<string, ChatCostModelUsage>, usage: ChatCostModelUsage) {
  const key = `${usage.provider}\u0000${usage.modelId}`;
  const current = target.get(key) ?? emptyUsage(usage.provider, usage.modelId);
  addTokensTo(current.tokens, usage.tokens);
  current.timeTokens ??= { peak: emptyTokens(), offPeak: emptyTokens() };
  const sourceTime = usage.timeTokens ?? { peak: usage.tokens, offPeak: emptyTokens() };
  addTokensTo(current.timeTokens.peak, sourceTime.peak);
  addTokensTo(current.timeTokens.offPeak, sourceTime.offPeak);
  current.cost += usage.cost;
  current.costBreakdown.input += usage.costBreakdown.input;
  current.costBreakdown.output += usage.costBreakdown.output;
  current.costBreakdown.cacheRead += usage.costBreakdown.cacheRead;
  current.costBreakdown.cacheWrite += usage.costBreakdown.cacheWrite;
  target.set(key, current);
}

/**
 * Aggregate each session's token and cost usage inside the same date/turn
 * window as the conversation search. Cost statistics scan every session file
 * completely: no file-size/line-length/session-count/character/time budget may
 * drop a turn, and archived sessions stay in (they are still session files).
 */
export async function collectChatCostUsage(
  sessions: readonly SessionInfo[],
  options: { filters?: ChatSearchFilters; requestSignal?: AbortSignal } = {},
): Promise<ChatCostUsageResponse> {
  const started = Date.now();
  const sinceMs = dayStartMs(options.filters?.since);
  const untilMs = dayEndMs(options.filters?.until);
  const rawTurns = Number(options.filters?.turns);
  const turnLimit = Number.isFinite(rawTurns) && rawTurns > 0 ? Math.floor(rawTurns) : 0;
  const signal = options.requestSignal;

  const sessionIds = new Set(sessions.map((session) => session.id));
  const candidates = sessions
    .filter((session) => !session.transient && session.path)
    .filter((session) => session.relation?.kind !== "side" || sessionIds.has(session.relation.parentSessionId))
    .sort((a, b) => b.modified.localeCompare(a.modified));
  pruneCache(new Set(candidates.map((session) => session.path)));
  const result: ChatCostUsageResponse = {
    sessions: [],
    truncated: false,
    indexed: candidates.length,
    tookMs: 0,
  };

  for (const session of candidates) {
    if (signal?.aborted) break;
    const side = session.relation?.kind === "side";
    let parsed: ParsedChatSession;
    let capped = false;
    let incomplete = false;
    const cached = await cachedSession(session.path, side);
    if (cached && !cached.capped && !cached.incomplete) {
      parsed = cached;
    } else {
      const before = await fileStamp(session.path);
      if (!before) {
        result.truncated = true;
        continue;
      }
      const read = await parseSessionFile(session.path, side, signal, Number.POSITIVE_INFINITY, { complete: true, usageOnly: true });
      incomplete = Boolean(read.incomplete);
      capped = read.capped;
      parsed = read;
      if (!incomplete && !signal?.aborted) rememberSession(session.path, before, session.modified, read);
    }
    if (capped || incomplete) result.truncated = true;
    if (side && !parsed.pastBoundary) continue;

    const lastTurn = parsed.turns.length > 0 ? parsed.turns[parsed.turns.length - 1].turn : -1;
    const minTurn = turnLimit > 0 && lastTurn >= 0 ? lastTurn - turnLimit + 1 : Number.NEGATIVE_INFINITY;
    const models = new Map<string, ChatCostModelUsage>();
    let includedTurns = 0;
    for (const turn of parsed.turns) {
      if (turn.turn < minTurn) continue;
      if (!inWindow(turn.time, sinceMs, untilMs)) continue;
      let used = false;
      for (const usage of turn.usages.values()) {
        mergeModelUsage(models, usage);
        used = true;
      }
      if (used) includedTurns += 1;
    }
    if (models.size === 0) continue;

    const tokens: ChatCostTokens = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
    const costBreakdown = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
    let reportedCost = 0;
    for (const usage of models.values()) {
      tokens.input += usage.tokens.input;
      tokens.output += usage.tokens.output;
      tokens.cacheRead += usage.tokens.cacheRead;
      tokens.cacheWrite += usage.tokens.cacheWrite;
      reportedCost += usage.cost;
      costBreakdown.input += usage.costBreakdown.input;
      costBreakdown.output += usage.costBreakdown.output;
      costBreakdown.cacheRead += usage.costBreakdown.cacheRead;
      costBreakdown.cacheWrite += usage.costBreakdown.cacheWrite;
    }
    tokens.total = tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite;
    if (tokens.total <= 0 && reportedCost <= 0) continue;
    result.sessions.push({
      session,
      title: displayTitle(session),
      turns: includedTurns,
      tokens,
      reportedCost,
      costBreakdown,
      models: [...models.values()],
    });
  }
  result.tookMs = Date.now() - started;
  return result;
}

export const CHAT_SEARCH_LIMITS = {
  maxSessions: MAX_RESULT_SESSIONS,
  maxQuestions: MAX_RESULT_QUESTIONS,
  maxParagraphs: MAX_RESULT_PARAGRAPHS,
  maxQueriesLength: 200,
};
