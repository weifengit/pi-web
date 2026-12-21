import { lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import type { SkillInfo } from "./api-types";
import { isValidDirectoryName } from "./directory-browser";
import { parseFrontmatter } from "./frontmatter";
import { runtimeHome } from "./runtime-home";

/**
 * Switching a shared global skill off by parking its folder, the same way
 * assemble's 技能广场 does (sibling `skills-off/` directory).
 *
 * pi's own `disable-model-invocation` frontmatter hides a skill from pi's
 * prompt, but DSH (and therefore assemble's 技能广场) only respects what is in
 * the skills folder. The two apps share `~/.agents/skills` and `~/.dsh/skills`;
 * moving the entry to the sibling `-off` folder is the one state both read, so
 * a switch in either app shows up in the other and neither rewrites the other's
 * idea of "off". Other roots (project skills, packages, pi's agent folder)
 * keep the frontmatter switch, since assemble does not see them.
 */

export const PARK_SUFFIX = "-off";
/** A copy a third-party installer put back into the live folder; archived, never listed. */
export const RESURRECTED_MARK = ".resurrected-";

/** The global skill folders shared with assemble's 技能广场. */
export function sharedSkillRoots(home = runtimeHome()): string[] {
  return [join(home, ".agents", "skills"), join(home, ".dsh", "skills")];
}

export function parkDirOf(root: string): string {
  return `${root}${PARK_SUFFIX}`;
}

export interface ParkLocation {
  /** Live skill root (without the `-off` suffix). */
  root: string;
  /** Sibling folder holding switched-off entries. */
  parkRoot: string;
  /** Top-level entry under its folder (directory or root `.md` file). */
  entry: string;
  /** True when the skill currently sits in the `-off` folder. */
  parked: boolean;
  /** Only a skill that is its root's direct entry can be moved as a whole. */
  parkable: boolean;
  /** Path of the entry itself (live or parked). */
  entryPath: string;
  /** Path from the current container root to the skill file. */
  relativePath: string;
}

function isWithin(root: string, filePath: string): string | null {
  const rel = relative(resolve(root), resolve(filePath));
  if (!rel || rel === ".." || rel.startsWith(`..${sep}`) || resolve(root, rel) !== resolve(filePath)) return null;
  return rel;
}

/** Where a skill file lives relative to the shared roots, and whether it can be parked. */
export function parkLocationOf(filePath: string, roots = sharedSkillRoots()): ParkLocation | null {
  for (const root of roots) {
    for (const [container, parked] of [[root, false], [parkDirOf(root), true]] as const) {
      const rel = isWithin(container, filePath);
      if (!rel) continue;
      const parts = rel.split(sep).filter(Boolean);
      if (parts.length === 0) return null;
      const entry = parts[0];
      // A direct child directory with SKILL.md, or a root-level .md skill file.
      const parkable = isValidDirectoryName(entry)
        && ((parts.length === 2 && parts[1] === "SKILL.md") || (parts.length === 1 && /\.md$/i.test(entry)));
      return {
        root,
        parkRoot: parkDirOf(root),
        entry,
        parked,
        parkable,
        entryPath: join(container, entry),
        relativePath: rel,
      };
    }
  }
  return null;
}

export class SkillParkError extends Error {
  constructor(message: string, readonly status: number, readonly code?: string) {
    super(message);
    this.name = "SkillParkError";
  }
}

function moveEntry(fromRoot: string, toRoot: string, entry: string): void {
  if (!isValidDirectoryName(entry)) {
    throw new SkillParkError("Skill name must be a single folder name", 400);
  }
  const source = join(fromRoot, entry);
  const target = join(toRoot, entry);
  try {
    lstatSync(source);
  } catch {
    throw new SkillParkError("Skill folder not found", 404);
  }
  try {
    lstatSync(target);
    throw new SkillParkError(
      `Another skill named "${entry}" is already in ${toRoot}`,
      409,
      "conflict",
    );
  } catch (error) {
    if (error instanceof SkillParkError) throw error;
    // ENOENT is expected: the target must not exist.
  }
  try {
    mkdirSync(toRoot, { recursive: true });
    renameSync(source, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    const message = error instanceof Error ? error.message : String(error);
    if (code && ["EACCES", "EPERM", "EROFS"].includes(code)) {
      throw new SkillParkError("Skill folder is read-only", 409, "read_only");
    }
    throw new SkillParkError(`Could not move the skill folder: ${message}`, 500);
  }
}

/**
 * Move the skill's top-level entry out of the live folder into `-off`; gives
 * the new file path. Works for a nested skill too: its whole entry folder moves
 * (atomic bundles switch together).
 */
export function parkSkillFile(filePath: string, roots = sharedSkillRoots()): { filePath: string; baseDir: string } | null {
  const location = parkLocationOf(filePath, roots);
  if (!location || location.parked) return null;
  moveEntry(location.root, location.parkRoot, location.entry);
  const next = join(location.parkRoot, location.relativePath);
  return { filePath: next, baseDir: dirname(next) };
}

/** Move a parked entry back into the live folder; gives the new file path. */
export function unparkSkillFile(filePath: string, roots = sharedSkillRoots()): { filePath: string; baseDir: string } | null {
  const location = parkLocationOf(filePath, roots);
  if (!location || !location.parked) return null;
  moveEntry(location.parkRoot, location.root, location.entry);
  const next = join(location.root, location.relativePath);
  return { filePath: next, baseDir: dirname(next) };
}

/**
 * Switched-off skills from the shared roots' `-off` folders, shaped like pi's
 * loaded skills (`parked: true`, hidden from the model). A name already live
 * is skipped: the live copy wins, as pi's own loader keeps the first one.
 */
export function listParkedSkills({
  roots = sharedSkillRoots(),
  existingNames = new Set<string>(),
}: { roots?: string[]; existingNames?: Iterable<string> } = {}): SkillInfo[] {
  const seen = new Set(existingNames);
  const parked: SkillInfo[] = [];

  const loadOne = (skillFile: string, entryPath: string): boolean => {
    let content: string;
    try {
      content = readFileSync(skillFile, "utf8");
    } catch {
      return false;
    }
    const { data } = parseFrontmatter(content);
    if (!data) return false;
    const description = typeof data.description === "string" ? data.description.trim() : "";
    if (!description) return false;
    const frontmatterName = typeof data.name === "string" && data.name.trim() ? data.name.trim() : "";
    const name = frontmatterName || basename(entryPath).replace(/\.md$/i, "");
    if (!name || seen.has(name)) return false;
    seen.add(name);
    parked.push({
      name,
      description,
      filePath: skillFile,
      baseDir: dirname(skillFile),
      disableModelInvocation: true,
      parked: true,
      sourceInfo: { source: "local", scope: "user", origin: "top-level" },
    });
    return true;
  };

  // Mirrors pi's loader: a folder with its own SKILL.md is one skill and is not
  // searched further; a folder without one contributes its nested skills.
  const walkDir = (directory: string, depth: number): void => {
    if (depth > 6) return;
    const rootSkill = join(directory, "SKILL.md");
    let rootIsFile = false;
    try {
      rootIsFile = statSync(rootSkill).isFile();
    } catch {
      rootIsFile = false;
    }
    if (rootIsFile) {
      loadOne(rootSkill, directory);
      return;
    }
    let children: string[];
    try {
      children = readdirSync(directory).sort((a, b) => a.localeCompare(b));
    } catch {
      return;
    }
    for (const child of children) {
      if (child.startsWith(".") || child === "node_modules") continue;
      const childPath = join(directory, child);
      let directoryStat;
      try {
        directoryStat = statSync(childPath);
      } catch {
        continue;
      }
      if (directoryStat.isDirectory()) walkDir(childPath, depth + 1);
      else if (directoryStat.isFile() && /\.md$/i.test(child)) loadOne(childPath, childPath);
    }
  };

  for (const root of roots) {
    const parkRoot = parkDirOf(root);
    let names: string[];
    try {
      names = readdirSync(parkRoot).sort((a, b) => a.localeCompare(b));
    } catch {
      continue;
    }
    for (const entry of names) {
      if (entry.startsWith(".") || entry.includes(RESURRECTED_MARK)) continue;
      const entryPath = join(parkRoot, entry);
      let entryStat;
      try {
        entryStat = statSync(entryPath);
      } catch {
        continue;
      }
      if (entryStat.isDirectory()) walkDir(entryPath, 0);
      else if (entryStat.isFile() && /\.md$/i.test(entry)) loadOne(entryPath, entry);
    }
  }
  return parked;
}

/** True when `filePath` currently sits in one of the shared `-off` folders. */
export function isParkedSkillFile(filePath: string, roots = sharedSkillRoots()): boolean {
  const location = parkLocationOf(filePath, roots);
  return Boolean(location?.parkable && location.parked);
}
