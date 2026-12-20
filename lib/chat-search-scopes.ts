import type { ChatSearchScope } from "./chat-search";
import type { MessageKey } from "./i18n/types";

export interface ChatSearchScopeChoice {
  id: ChatSearchScope;
  labelKey: MessageKey;
}

/** Every scope the global conversation search offers. */
export const GLOBAL_CHAT_SEARCH_SCOPES: readonly ChatSearchScopeChoice[] = [
  { id: "all", labelKey: "chatSearch.scope.all" },
  { id: "session-question", labelKey: "chatSearch.scope.sessionQuestion" },
  { id: "session", labelKey: "chatSearch.scope.session" },
  { id: "question", labelKey: "chatSearch.scope.question" },
  { id: "paragraph", labelKey: "chatSearch.scope.paragraph" },
];

/** The open conversation only has question and reply layers to choose from. */
export const PANEL_CHAT_SEARCH_SCOPES: readonly ChatSearchScopeChoice[] = [
  { id: "all", labelKey: "chatSearch.panelScope.all" },
  { id: "question", labelKey: "chatSearch.panelScope.question" },
  { id: "paragraph", labelKey: "chatSearch.panelScope.paragraph" },
];

export function scopeLabelKey(scope: ChatSearchScope): MessageKey {
  return GLOBAL_CHAT_SEARCH_SCOPES.find((choice) => choice.id === scope)?.labelKey ?? "chatSearch.scope.all";
}

/** Maps a global scope to the panel's three layering choices. */
export function panelScopeFor(scope: ChatSearchScope): ChatSearchScope {
  if (scope === "question" || scope === "paragraph") return scope;
  return "all";
}
