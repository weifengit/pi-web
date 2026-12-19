import { projectNameOf } from "./session-tree";

/** A project folder the user added to the project switch list from this browser. */
export interface AddedProject {
  /** The validated folder a new session in the project starts in. */
  cwd: string;
  /** The project's root folder (a worktree's cwd has its repo root here). */
  root: string;
  /** The project's identity, the key sessions group by. */
  key: string;
  /** Display name (the root folder's last segment). */
  name: string;
  /** True when the folder no longer validates (gone, or refused); kept so it can be removed. */
  missing?: boolean;
}

export const ADDED_PROJECTS_KEY = "pi-web:added-projects";

/** Restores the saved list: entries without cwd, root and key are ignored, one per key. */
export function parseAddedProjects(raw: string | null): AddedProject[] {
  try {
    const parsed = JSON.parse(raw ?? "null");
    const entries = Array.isArray(parsed) ? parsed : [];
    const seen = new Set<string>();
    const projects: AddedProject[] = [];
    for (const entry of entries) {
      if (!entry || typeof entry !== "object") continue;
      const record = entry as Record<string, unknown>;
      const cwd = typeof record.cwd === "string" ? record.cwd.trim() : "";
      const root = typeof record.root === "string" ? record.root.trim() : "";
      const key = typeof record.key === "string" ? record.key.trim() : "";
      if (!cwd || !root || !key || seen.has(key)) continue;
      seen.add(key);
      const name = typeof record.name === "string" && record.name.trim() ? record.name.trim() : projectNameOf(root);
      projects.push({ cwd, root, key, name, ...(record.missing === true ? { missing: true } : {}) });
    }
    return projects;
  } catch {
    return [];
  }
}

/** Adds a validated folder, replacing an earlier entry of the same project. */
export function addAddedProject(list: readonly AddedProject[], target: { cwd: string; root: string; key: string }): AddedProject[] {
  const project: AddedProject = {
    cwd: target.cwd,
    root: target.root,
    key: target.key,
    name: projectNameOf(target.root),
  };
  return [...list.filter((entry) => entry.key !== target.key), project];
}

/** Removes a folder from the list by its project key. */
export function removeAddedProject(list: readonly AddedProject[], key: string): AddedProject[] {
  return list.filter((entry) => entry.key !== key);
}
