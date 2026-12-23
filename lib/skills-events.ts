export const SKILLS_CHANGED_EVENT = "pi-web:skills-changed";

/** Tell every mounted skills view (settings panel, composer preset bars) to refetch its list. */
export function notifySkillsChanged(): void {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(SKILLS_CHANGED_EVENT));
}

export function onSkillsChanged(listener: () => void): () => void {
  if (typeof window === "undefined") return () => {};
  window.addEventListener(SKILLS_CHANGED_EVENT, listener);
  return () => window.removeEventListener(SKILLS_CHANGED_EVENT, listener);
}
