import { findMatchSpans } from "./chat-search-match";

const MATCH_HIGHLIGHT_NAME = "pi-chat-search-match";
const SELECTED_CLASS = "chat-search-selected";
const FALLBACK_MARK_CLASS = "chat-search-mark";

interface HighlightLike {
  add(range: Range): void;
}

interface HighlightRegistryLike {
  set(name: string, highlight: unknown): void;
  delete(name: string): boolean;
}

interface HighlightConstructorLike {
  new (...ranges: Range[]): HighlightLike;
}

type GlobalWithHighlight = typeof globalThis & {
  CSS?: { highlights?: HighlightRegistryLike };
  Highlight?: HighlightConstructorLike;
};

function highlightApi(): { registry: HighlightRegistryLike; ctor: HighlightConstructorLike } | null {
  const scope = globalThis as GlobalWithHighlight;
  const registry = scope.CSS?.highlights;
  const ctor = scope.Highlight;
  return registry && typeof ctor === "function" ? { registry, ctor } : null;
}

interface PendingMatch {
  node: Text;
  spans: { start: number; end: number }[];
}

let activeCleanup: (() => void) | null = null;

/** Removes the highlight and selected-paragraph mark left by an earlier jump. */
export function clearChatSearchHighlight(): void {
  activeCleanup?.();
  activeCleanup = null;
}

function selectedBlockOf(node: Node, root: HTMLElement): Element | null {
  const element = node.parentElement;
  if (!element) return null;
  const block = element.closest("p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, td, th, figcaption");
  return block && root.contains(block) && block !== root ? block : null;
}

function collectMatches(root: HTMLElement, terms: readonly string[]): PendingMatch[] {
  const matches: PendingMatch[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      if (parent.closest("script, style, .katex-mathml, .chat-search-mark")) return NodeFilter.FILTER_REJECT;
      return (node.nodeValue ?? "").trim() === "" ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT;
    },
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const text = node.nodeValue ?? "";
    const spans = findMatchSpans(text, terms);
    if (spans.length > 0) matches.push({ node: node as Text, spans });
  }
  return matches;
}

/**
 * Highlights the query's words inside `root`, marks the matching paragraph with a
 * tinted background, and returns a range/element to scroll to. Uses the CSS Custom
 * Highlight API where available (no DOM mutation, survives React re-renders); older
 * browsers get inline `<mark>` wrappers, cleaned up on the next jump or close.
 */
export function applyChatSearchHighlight(
  root: HTMLElement,
  terms: readonly string[],
  options: { selected?: boolean } = {},
): { cleanup: () => void; scrollTarget: Range | Element | null } {
  clearChatSearchHighlight();
  if (terms.length === 0 || !root.isConnected) return { cleanup: () => {}, scrollTarget: null };
  const matches = collectMatches(root, terms);
  if (matches.length === 0) return { cleanup: () => {}, scrollTarget: null };

  const api = highlightApi();
  if (api) {
    const ranges: Range[] = [];
    for (const match of matches) {
      for (const span of match.spans) {
        const range = document.createRange();
        range.setStart(match.node, span.start);
        range.setEnd(match.node, span.end);
        ranges.push(range);
      }
    }
    const highlight = new api.ctor(...ranges);
    api.registry.set(MATCH_HIGHLIGHT_NAME, highlight);
    let selectedBlock: Element | null = null;
    if (options.selected !== false) {
      selectedBlock = selectedBlockOf(ranges[0].startContainer, root);
      selectedBlock?.classList.add(SELECTED_CLASS);
    }
    const cleanup = () => {
      api.registry.delete(MATCH_HIGHLIGHT_NAME);
      selectedBlock?.classList.remove(SELECTED_CLASS);
    };
    activeCleanup = cleanup;
    return { cleanup, scrollTarget: ranges[0] ?? null };
  }

  // Fallback for browsers without CSS.highlights: wrap matched words in <mark>.
  const marks: HTMLElement[] = [];
  for (const match of matches) {
    const node = match.node;
    if (!node.parentNode) continue;
    const fragment = document.createDocumentFragment();
    let cursor = 0;
    const text = node.nodeValue ?? "";
    for (const span of match.spans) {
      if (span.start > cursor) fragment.appendChild(document.createTextNode(text.slice(cursor, span.start)));
      const mark = document.createElement("mark");
      mark.className = FALLBACK_MARK_CLASS;
      mark.textContent = text.slice(span.start, span.end);
      marks.push(mark);
      fragment.appendChild(mark);
      cursor = span.end;
    }
    if (cursor < text.length) fragment.appendChild(document.createTextNode(text.slice(cursor)));
    node.parentNode.replaceChild(fragment, node);
  }
  const firstMark = marks[0] ?? null;
  let selectedBlock: Element | null = null;
  if (options.selected !== false && firstMark) {
    selectedBlock = firstMark.closest("p, li, pre, blockquote, h1, h2, h3, h4, h5, h6, td, th, figcaption");
    if (selectedBlock && (!root.contains(selectedBlock) || selectedBlock === root)) selectedBlock = null;
    selectedBlock?.classList.add(SELECTED_CLASS);
  }
  const cleanup = () => {
    const parents = new Set<Node>();
    for (const mark of marks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      parent.replaceChild(document.createTextNode(mark.textContent ?? ""), mark);
      parents.add(parent);
    }
    for (const parent of parents) parent.normalize();
    selectedBlock?.classList.remove(SELECTED_CLASS);
  };
  activeCleanup = cleanup;
  return { cleanup, scrollTarget: firstMark };
}

/** Puts the first match near the top of the transcript, clear of any stuck header. */
export function scrollChatSearchTargetIntoView(container: HTMLElement, target: Range | Element | null, offset = 16): void {
  if (!target) return;
  const rect = target instanceof Element
    ? target.getBoundingClientRect()
    : target.getClientRects()[0] ?? target.getBoundingClientRect();
  if (!rect || (rect.width === 0 && rect.height === 0)) return;
  const containerRect = container.getBoundingClientRect();
  const delta = rect.top - containerRect.top - offset;
  if (Math.abs(delta) > 4) container.scrollTop += delta;
}
