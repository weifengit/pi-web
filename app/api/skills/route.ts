import { NextResponse } from "next/server";
import { existsSync, readFileSync, writeFileSync } from "fs";
import type { SkillInfo, SkillToggleResult, SkillToggleTarget } from "@/lib/api-types";
import { loadSkillsWithInstallInfo } from "@/lib/skills-service";
import { setDisableModelInvocation } from "@/lib/skill-frontmatter";
import { parkLocationOf, parkSkillFile, unparkSkillFile, SkillParkError } from "@/lib/skill-park";
import { cwdAccessRefusal } from "@/lib/file-access";
import { errorCode, errorMessage } from "@/lib/errors";
import { reloadLiveSessionsForSkills } from "@/lib/rpc-manager";

export const dynamic = "force-dynamic";

// GET /api/skills?cwd=<path>
// Uses DefaultResourceLoader (same logic as AgentSession startup) so settings.json
// skill paths, package skills, and .agents/skills directories are all included.
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const cwd = searchParams.get("cwd") ?? "";

  try {
    const refused = await cwdAccessRefusal(cwd);
    if (refused) return refused;
    return NextResponse.json(await loadSkillsWithInstallInfo(cwd));
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}

const READ_ONLY_CODES = new Set(["EACCES", "EPERM", "EROFS"]);

interface ToggleChanged {
  newFilePath?: string;
  baseDir?: string;
  parked?: boolean;
  /** True only when a file was rewritten or a folder moved (a no-op asks no reload). */
  modified?: boolean;
}

type ToggleOutcome =
  | { changed: ToggleChanged }
  | { refusal: { status: number; error: string; code?: "read_only" | "conflict" } };

function refusalFor(error: unknown): ToggleOutcome | null {
  if (error instanceof SkillParkError) {
    return {
      refusal: {
        status: error.status,
        error: error.message,
        ...(error.code === "read_only" || error.code === "conflict" ? { code: error.code } : {}),
      },
    };
  }
  const code = errorCode(error);
  if (code && READ_ONLY_CODES.has(code)) {
    return { refusal: { status: 409, error: "Skill file is read-only", code: "read_only" } };
  }
  return null;
}

/** Applies one skill's switch, or returns the status and message that refused it. */
function toggleSkillFile(
  filePath: string,
  disableModelInvocation: boolean,
  skills: SkillInfo[],
): ToggleOutcome {
  // The resource loader is the allow-list, as for /api/skills/content: only a
  // file it loads as a skill for this cwd, whatever folder a link puts it in,
  // a link to the skill's folder or to its file alike: the write lands on the
  // file pi read the skill from. A parked skill is in the same list (from the
  // shared `-off` folders) so it can be switched back on.
  if (!skills.some((item) => item.filePath === filePath) || !existsSync(filePath)) {
    return { refusal: { status: 404, error: "Skill not found" } };
  }

  const location = parkLocationOf(filePath);
  const skill = skills.find((item) => item.filePath === filePath);
  if (location && (location.parkable || skill?.package?.atomic)) {
    // Shared global roots (~/.agents/skills, ~/.dsh/skills): the folder a skill
    // sits in is the switch state both Pi Web and assemble's 技能广场 read.
    if (disableModelInvocation) {
      // Off = moved out of the live folder. A parked skill is already off; a
      // live one is parked even when its frontmatter flag was set, so DSH sees off too.
      if (location.parked) return { changed: {} };
      try {
        const moved = parkSkillFile(filePath);
        if (!moved) return { refusal: { status: 404, error: "Skill not found" } };
        return { changed: { newFilePath: moved.filePath, baseDir: moved.baseDir, parked: true, modified: true } };
      } catch (error) {
        const refusal = refusalFor(error);
        if (refusal) return refusal;
        throw error;
      }
    }
    if (location.parked) {
      try {
        // Enabling from -off: clear a lingering frontmatter flag first, so the
        // skill returns visible to pi as well as present for DSH.
        const content = readFileSync(filePath, "utf8");
        const updated = setDisableModelInvocation(content, false);
        if (updated !== content) writeFileSync(filePath, updated, "utf8");
        const moved = unparkSkillFile(filePath);
        if (!moved) return { refusal: { status: 404, error: "Skill not found" } };
        return { changed: { newFilePath: moved.filePath, baseDir: moved.baseDir, parked: false, modified: true } };
      } catch (error) {
        const refusal = refusalFor(error);
        if (refusal) return refusal;
        throw error;
      }
    }
    // Live and enabling: clear a lingering frontmatter flag through the edit below.
  }

  const content = readFileSync(filePath, "utf8");
  const updated = setDisableModelInvocation(content, disableModelInvocation);
  // A skill already in the requested state keeps its file and mtime.
  if (updated === content) return { changed: {} };
  try {
    writeFileSync(filePath, updated, "utf8");
  } catch (error) {
    const refusal = refusalFor(error);
    if (refusal) return refusal;
    throw error;
  }
  return { changed: { modified: true } };
}

function resultFor(filePath: string, outcome: ToggleOutcome): SkillToggleResult {
  if ("refusal" in outcome) {
    const { error, code } = outcome.refusal;
    return { filePath, error, ...(code ? { code } : {}) };
  }
  const { newFilePath, baseDir, parked } = outcome.changed;
  return {
    filePath,
    ...(newFilePath ? { newFilePath } : {}),
    ...(baseDir ? { baseDir } : {}),
    ...(parked !== undefined ? { parked } : {}),
  };
}

function applyToggle(
  filePath: string,
  disableModelInvocation: boolean,
  skills: SkillInfo[],
): { result: SkillToggleResult; modified: boolean } {
  try {
    const outcome = toggleSkillFile(filePath, disableModelInvocation, skills);
    return {
      result: resultFor(filePath, outcome),
      modified: !("refusal" in outcome) && outcome.changed.modified === true,
    };
  } catch (e) {
    return { result: { filePath, error: errorMessage(e) }, modified: false };
  }
}

function isToggleTarget(value: unknown): value is SkillToggleTarget {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return typeof record.filePath === "string" && record.filePath.length > 0
    && typeof record.disableModelInvocation === "boolean";
}

// PATCH /api/skills — switch skills on or off.
// Body: { cwd, filePath, disableModelInvocation } for one skill,
//       { cwd, filePaths, disableModelInvocation } for a group ("Enable all" /
//       "Disable all" of a sidebar group), or
//       { cwd, targets: [{ filePath, disableModelInvocation }] } for per-skill states
//       (presets and category switches, which mix on and off in one request).
// `cwd` is the folder the panel lists skills for. Each file is changed on its
// own and reported every one, so a skill the route refuses does not stop the rest.
export async function PATCH(req: Request) {
  try {
    const body = await req.json() as {
      cwd?: unknown;
      filePath?: unknown;
      filePaths?: unknown;
      targets?: unknown;
      disableModelInvocation?: unknown;
    };
    const { cwd, filePath, filePaths, targets, disableModelInvocation } = body;
    if (cwd !== undefined && typeof cwd !== "string") {
      return NextResponse.json({ error: "cwd must be a path" }, { status: 400 });
    }

    if (targets !== undefined) {
      if (!Array.isArray(targets) || !targets.every(isToggleTarget)) {
        return NextResponse.json({ error: "targets must be a list of { filePath, disableModelInvocation }" }, { status: 400 });
      }
      const refusedCwd = await cwdAccessRefusal(cwd);
      if (refusedCwd) return refusedCwd;
      const { skills } = await loadSkillsWithInstallInfo(cwd!);
      let modified = false;
      const results = (targets as SkillToggleTarget[]).map((target) => {
        const next = applyToggle(target.filePath, target.disableModelInvocation, skills);
        if (next.modified) modified = true;
        return next.result;
      });
      if (modified) await reloadLiveSessionsForSkills();
      return NextResponse.json({ results });
    }

    if (typeof disableModelInvocation !== "boolean") {
      return NextResponse.json({ error: "disableModelInvocation must be a boolean" }, { status: 400 });
    }

    if (filePaths !== undefined) {
      if (!Array.isArray(filePaths) || !filePaths.every((item) => typeof item === "string" && item)) {
        return NextResponse.json({ error: "filePaths must be a list of paths" }, { status: 400 });
      }
      const refusedCwd = await cwdAccessRefusal(cwd);
      if (refusedCwd) return refusedCwd;
      const { skills } = await loadSkillsWithInstallInfo(cwd!);
      const results: SkillToggleResult[] = [];
      let modified = false;
      for (const target of new Set(filePaths as string[])) {
        const next = applyToggle(target, disableModelInvocation, skills);
        if (next.modified) modified = true;
        results.push(next.result);
      }
      if (modified) await reloadLiveSessionsForSkills();
      return NextResponse.json({ results });
    }

    if (typeof filePath !== "string" || !filePath) return NextResponse.json({ error: "filePath required" }, { status: 400 });
    const refusedCwd = await cwdAccessRefusal(cwd);
    if (refusedCwd) return refusedCwd;
    const { skills } = await loadSkillsWithInstallInfo(cwd!);
    let outcome: ToggleOutcome;
    try {
      outcome = toggleSkillFile(filePath, disableModelInvocation, skills);
    } catch (e) {
      return NextResponse.json({ error: errorMessage(e) }, { status: 500 });
    }
    if ("refusal" in outcome) {
      return NextResponse.json(
        { error: outcome.refusal.error, ...(outcome.refusal.code ? { code: outcome.refusal.code } : {}) },
        { status: outcome.refusal.status },
      );
    }
    const answer: Record<string, unknown> = { success: true };
    if (outcome.changed.newFilePath) {
      answer.newFilePath = outcome.changed.newFilePath;
      answer.baseDir = outcome.changed.baseDir;
      answer.parked = outcome.changed.parked;
    }
    if (outcome.changed.modified) await reloadLiveSessionsForSkills();
    return NextResponse.json(answer);
  } catch (e) {
    return NextResponse.json({ error: String(e) }, { status: 500 });
  }
}
