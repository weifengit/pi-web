import type { SessionInfo } from "./types";
import { projectNameOf } from "./session-tree";
import { workspaceKeyOf } from "./workspace-memory";
import type { AddedProject } from "./added-projects";

/**
 * Pure model behind the top bar's project switch, history and new-session
 * controls: which sessions belong to a project, each project's sessions newest
 * first, and the projects newest activity first.
 */

/** Top-level rows of a project: forks stay, side chats and subagents fold away. */
export function isProjectSession(session: SessionInfo): boolean {
  const kind = session.relation?.kind;
  return kind !== "side" && kind !== "subagent";
}

/** A session's last update in ms (its `modified` stamp, ISO string or number); 0 when unreadable. */
export function sessionModifiedTime(session: SessionInfo): number {
  const value = typeof session.modified === "number" ? session.modified : Date.parse(session.modified);
  return Number.isFinite(value) ? value : 0;
}

export interface ProjectSummary {
  /** Project identity: the workspace key sessions group by (`projectKey`, else root/cwd). */
  key: string;
  /** The folder shown as the project's path (`projectRoot` when known, else the session cwd). */
  root: string;
  /** Last path segment of `root`. */
  name: string;
  /** The project's top-level sessions, most recently updated first. */
  sessions: SessionInfo[];
  /** How many of those sessions are running now. */
  running: number;
  /** Last update of the newest session; 0 without sessions. */
  latest: number;
}

/** A project's top-level sessions, most recently updated first. */
export function projectHistory(sessions: readonly SessionInfo[], projectKey: string): SessionInfo[] {
  return sessions
    .filter((session) => isProjectSession(session) && workspaceKeyOf(session) === projectKey)
    .sort((a, b) => sessionModifiedTime(b) - sessionModifiedTime(a) || a.id.localeCompare(b.id));
}

/** Every project the sessions name, newest activity first. */
export function listProjects(sessions: readonly SessionInfo[], runningIds: ReadonlySet<string>): ProjectSummary[] {
  const byKey = new Map<string, ProjectSummary>();
  for (const session of sessions) {
    if (!isProjectSession(session)) continue;
    const key = workspaceKeyOf(session);
    const root = session.projectRoot || session.cwd;
    let project = byKey.get(key);
    if (!project) {
      project = { key, root, name: projectNameOf(root), sessions: [], running: 0, latest: 0 };
      byKey.set(key, project);
    }
    project.sessions.push(session);
  }
  const projects = [...byKey.values()];
  for (const project of projects) {
    project.sessions.sort((a, b) => sessionModifiedTime(b) - sessionModifiedTime(a) || a.id.localeCompare(b.id));
    project.running = project.sessions.filter((session) => runningIds.has(session.id)).length;
    project.latest = project.sessions.length ? sessionModifiedTime(project.sessions[0]) : 0;
  }
  return projects.sort((a, b) => b.latest - a.latest || a.name.localeCompare(b.name));
}

/** What entering a project opens: its newest session, or null to start a fresh composer there. */
export function projectSwitchTarget(project: ProjectSummary): SessionInfo | null {
  return project.sessions[0] ?? null;
}

/** A project row in the switch popup: a session-derived project, or one the user added. */
export interface ProjectListItem extends ProjectSummary {
  /** True for a folder added from the popup that no session names yet (it can be removed). */
  added?: boolean;
  /** True when an added folder no longer validates. */
  missing?: boolean;
}

/**
 * The switch list's projects: every project sessions name (newest activity
 * first), then added folders no session names yet (by name). An added folder a
 * session already names is that project's row.
 */
export function mergeProjects(sessionProjects: readonly ProjectSummary[], added: readonly AddedProject[]): ProjectListItem[] {
  const named = new Set(sessionProjects.map((project) => project.key));
  const extras: ProjectListItem[] = added
    .filter((entry) => !named.has(entry.key))
    .map((entry) => ({
      key: entry.key,
      root: entry.root,
      name: entry.name,
      sessions: [],
      running: 0,
      latest: 0,
      added: true,
      ...(entry.missing ? { missing: true } : {}),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return [...sessionProjects, ...extras];
}
