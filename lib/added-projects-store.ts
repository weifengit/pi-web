import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { getAgentDir } from "@earendil-works/pi-coding-agent";
import { parseAddedProjects, type AddedProject } from "./added-projects";
import { writePrivateFileAtomicSync } from "./atomic-file";

/** Where the added projects live: the agent dir, shared by every device and surviving restarts. */
export function addedProjectsFilePath(agentDir = getAgentDir()): string {
  return join(agentDir, "pi-web-added-projects.json");
}

export function readAddedProjects(): AddedProject[] {
  try {
    return parseAddedProjects(readFileSync(addedProjectsFilePath(), "utf8"));
  } catch {
    return [];
  }
}

/** Writes the list and drops the allowed-roots cache so the folder is readable at once. */
export function writeAddedProjects(projects: AddedProject[]): void {
  const filePath = addedProjectsFilePath();
  mkdirSync(dirname(filePath), { recursive: true });
  writePrivateFileAtomicSync(filePath, JSON.stringify(projects, null, 2));
  globalThis.__piAllowedRootsCache = undefined;
}
