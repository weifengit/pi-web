import { openSync, readSync, closeSync, readFileSync, readdirSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { SkillInfo, SkillPackageInfo } from "./api-types";
import { parseFrontmatter } from "./frontmatter";
import { getGlobalSettingsPath } from "./global-settings-file";
import { runtimeHome } from "./runtime-home";

/**
 * Group skills into the packages/directories the tree view shows:
 *
 * - `bundle`: one folder under a skill root that holds several skills (nested
 *   SKILL.md files, or a root SKILL.md plus nested ones). It is a single folder
 *   on disk, so it switches on or off as one unit (`atomic`).
 * - `collection`: separately mounted skills whose real folders live side by side
 *   in a `skills/` directory of one project (for example a suite symlinked into
 *   `~/.dsh/skills`). Members stay individually switchable.
 * - `install`: skills installed from one skills.sh/npm package (same source);
 *   members stay individually switchable.
 */

interface RootEntry {
  root: string;
  container: string;
  parked: boolean;
}

function readSettingsSkillPaths(filePath: string, home: string): string[] {
  try {
    const raw = JSON.parse(readFileSync(filePath, "utf8")) as { skills?: unknown };
    if (!Array.isArray(raw?.skills)) return [];
    return raw.skills
      .filter((entry): entry is string => typeof entry === "string" && entry.trim().length > 0)
      .map((entry) => expandHome(entry.trim(), home));
  } catch {
    return [];
  }
}

function expandHome(entry: string, home: string): string {
  if (entry === "~") return home;
  if (entry.startsWith("~/") || entry.startsWith("~\\")) return resolve(home, entry.slice(2));
  return resolve(entry);
}

function skillRootEntries(cwd: string, agentDir: string): RootEntry[] {
  const home = runtimeHome();
  const roots: string[] = [
    join(agentDir, "skills"),
    join(home, ".agents", "skills"),
    join(home, ".dsh", "skills"),
    join(cwd, ".pi", "skills"),
    join(cwd, ".agents", "skills"),
  ];
  for (const settingsPath of [
    getGlobalSettingsPath(agentDir),
    join(cwd, ".pi", "settings.json"),
  ]) {
    for (const entry of readSettingsSkillPaths(settingsPath, home)) roots.push(entry);
  }
  const seen = new Set<string>();
  const entries: RootEntry[] = [];
  for (const root of roots) {
    const normalized = resolve(root);
    if (seen.has(normalized)) continue;
    seen.add(normalized);
    entries.push({ root: normalized, container: normalized, parked: false });
    entries.push({ root: normalized, container: `${normalized}-off`, parked: true });
  }
  return entries;
}

function relativeInside(container: string, filePath: string): string | null {
  const target = resolve(filePath);
  const base = resolve(container);
  if (target === base) return null;
  if (!target.startsWith(base.endsWith(sep) ? base : `${base}${sep}`)) return null;
  return target.slice(base.length + 1);
}

function rootEntryOf(filePath: string, entries: RootEntry[]): { root: string; container: string; entry: string; entryPath: string; parked: boolean } | null {
  let best: RootEntry | null = null;
  let bestRelative = "";
  for (const candidate of entries) {
    const rel = relativeInside(candidate.container, filePath);
    if (rel === null) continue;
    if (!best || candidate.container.length > best.container.length) {
      best = candidate;
      bestRelative = rel;
    }
  }
  if (!best) return null;
  const parts = bestRelative.split(sep).filter(Boolean);
  if (parts.length === 0) return null;
  const entry = parts[0];
  return {
    root: best.root,
    container: best.container,
    entry,
    entryPath: join(best.container, entry),
    parked: best.parked,
  };
}

function readSkillName(filePath: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(filePath, "r");
    const buffer = Buffer.alloc(20_000);
    const bytes = readSync(fd, buffer, 0, buffer.length, 0);
    const content = buffer.subarray(0, bytes).toString("utf8");
    const { data } = parseFrontmatter(content);
    if (!data) return null;
    const name = typeof data.name === "string" ? data.name.trim() : "";
    const description = typeof data.description === "string" ? data.description.trim() : "";
    if (!description) return null;
    return name || basename(dirname(filePath));
  } catch {
    return null;
  } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function isDirectory(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
}

/**
 * Skill names directly in a package folder: its own SKILL.md plus child folders
 * that are themselves skills. Deeper folders (`evals/fixtures/...`,
 * `archive/...`) are not members: only skills pi's loader would treat as
 * siblings (no root SKILL.md) or the direct nested skills of a suite.
 */
function scanBundleContents(entryPath: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const push = (name: string | null) => {
    if (!name || seen.has(name) || names.length >= 200) return;
    seen.add(name);
    names.push(name);
  };
  if (!isDirectory(entryPath)) {
    if (/\.md$/i.test(basename(entryPath))) push(readSkillName(entryPath));
    return names;
  }
  const rootSkill = join(entryPath, "SKILL.md");
  if (statIsFile(rootSkill)) push(readSkillName(rootSkill) ?? basename(entryPath));
  let children: Array<{ name: string; isDirectory(): boolean; isSymbolicLink(): boolean }> = [];
  try {
    children = readdirSync(entryPath, { withFileTypes: true });
  } catch {
    children = [];
  }
  children.sort((a, b) => a.name.localeCompare(b.name));
  for (const child of children) {
    if (child.name.startsWith(".") || child.name === "node_modules") continue;
    let directoryEntry = child.isDirectory();
    if (child.isSymbolicLink()) {
      try {
        directoryEntry = statSync(join(entryPath, child.name)).isDirectory();
      } catch {
        continue;
      }
    }
    if (!directoryEntry) continue;
    const childSkill = join(entryPath, child.name, "SKILL.md");
    if (statIsFile(childSkill)) push(readSkillName(childSkill) ?? child.name);
  }
  return names;
}

function statIsFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function installKey(skill: SkillInfo): string | null {
  const install = skill.install;
  if (!install?.source) return null;
  return `${install.scope}:${install.sourceType ?? ""}:${install.source}`;
}

function installName(source: string): string {
  const cleaned = source.replace(/\.git$/i, "").replace(/\/+$/, "");
  if (/^[^/:]+\/[^/]+$/.test(cleaned)) return cleaned;
  const tail = cleaned.split(/[/:]/).filter(Boolean).pop() ?? cleaned;
  return tail || source;
}

/** Attach package metadata (for the directory tree view) to a skill list. */
export function annotateSkillPackages(
  skills: SkillInfo[],
  { cwd, agentDir }: { cwd: string; agentDir: string },
): SkillInfo[] {
  const entries = skillRootEntries(cwd, agentDir);
  const entryCounts = new Map<string, number>();
  const locations = new Map<SkillInfo, ReturnType<typeof rootEntryOf>>();
  const entryKeys = new Map<SkillInfo, string>();
  for (const skill of skills) {
    const location = rootEntryOf(skill.filePath, entries);
    locations.set(skill, location);
    if (!location) continue;
    const key = `${location.root}\0${location.entry}`;
    entryKeys.set(skill, key);
    entryCounts.set(key, (entryCounts.get(key) ?? 0) + 1);
  }

  const realParents = new Map<string, string[]>();
  const realParentOf = new Map<SkillInfo, string | null>();
  for (const skill of skills) {
    const location = locations.get(skill);
    let realParent: string | null = null;
    if (location) {
      let realEntry: string;
      try {
        realEntry = realpathSync(location.entryPath);
      } catch {
        realEntry = resolve(location.entryPath);
      }
      const parent = dirname(realEntry);
      const sameAsRoot = parent === resolve(location.root) || parent === resolve(location.container);
      const isKnownRoot = entries.some((entry) => resolve(entry.container) === parent || resolve(entry.root) === parent);
      if (!sameAsRoot && !isKnownRoot && basename(parent) === "skills") {
        realParent = parent;
      }
    }
    realParentOf.set(skill, realParent);
    if (realParent) {
      const list = realParents.get(realParent) ?? [];
      list.push(skill.name);
      realParents.set(realParent, list);
    }
  }

  const installKeys = new Map<string, string[]>();
  for (const skill of skills) {
    const key = installKey(skill);
    if (!key) continue;
    const list = installKeys.get(key) ?? [];
    list.push(skill.name);
    installKeys.set(key, list);
  }

  const bundleContents = new Map<string, string[]>();

  return skills.map((skill) => {
    const location = locations.get(skill);
    const entryKey = entryKeys.get(skill);
    let pkg: SkillPackageInfo | null = null;

    if (location && entryKey) {
      let contents = bundleContents.get(location.entryPath);
      if (!contents) {
        contents = scanBundleContents(location.entryPath);
        bundleContents.set(location.entryPath, contents);
      }
      const loadedMembers = entryCounts.get(entryKey) ?? 1;
      const uniqueContents = [...new Set(contents)];
      if (loadedMembers > 1 || uniqueContents.length > 1) {
        pkg = {
          id: `bundle:${location.root}:${location.entry}`,
          name: location.entry,
          kind: "bundle",
          atomic: true,
          contents: uniqueContents,
          path: location.entryPath,
        };
      }
    }

    if (!pkg) {
      const realParent = realParentOf.get(skill);
      if (realParent && (realParents.get(realParent)?.length ?? 0) > 1) {
        pkg = {
          id: `collection:${realParent}`,
          name: basename(dirname(realParent)) || basename(realParent),
          kind: "collection",
          atomic: false,
          path: realParent,
        };
      }
    }

    if (!pkg) {
      const key = installKey(skill);
      if (key && (installKeys.get(key)?.length ?? 0) > 1) {
        pkg = {
          id: `install:${key}`,
          name: installName(skill.install!.source),
          kind: "install",
          atomic: false,
        };
      }
    }

    return pkg ? { ...skill, package: pkg } : skill;
  });
}
