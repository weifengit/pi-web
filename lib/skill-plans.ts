import type { SkillToggleResult, SkillToggleTarget } from "./api-types";
import type { MessageKey, Translate } from "./i18n/types";
import {
  classifySkill,
  presetEnablesSkill,
  SKILL_PRESETS,
  type SkillCategoryKey,
  type SkillPresetId,
} from "./skill-taxonomy";

/**
 * Pure plan helpers shared by the Skills settings panel and the composer's
 * preset bar: which skills a preset/category/package switch changes, which
 * preset matches the current states, and how toggle results update the list.
 */

type PlanSkill = {
  name: string;
  description?: string;
  filePath: string;
  disableModelInvocation: boolean;
  package?: {
    id: string;
    atomic: boolean;
  };
};

/** Message keys of the one-click preset buttons. */
export const PRESET_LABEL_KEYS: Record<SkillPresetId, MessageKey> = {
  allOn: "skills.preset.allOn",
  allOff: "skills.preset.allOff",
  minimal: "skills.preset.minimal",
  ppt: "skills.preset.ppt",
  report: "skills.preset.report",
  video: "skills.preset.video",
  research: "skills.preset.research",
};

/** The purpose category of a skill, as the category switches count it. */
export function skillCategoryOf(skill: { name: string; description?: string }): SkillCategoryKey {
  return classifySkill(skill.name, skill.description ?? "");
}

export type SkillPlanTarget = SkillToggleTarget;

/**
 * The switches a plan needs, as mixed-target PATCH entries. A bundle package
 * (one folder holding several skills) is atomic: if any member's plan is
 * defined, the whole bundle gets that state and only one representative is
 * sent, because moving the folder switches every member together. An unchanged
 * bundle or skill emits nothing.
 */
export function planSkillTargets<T extends PlanSkill>(
  skills: T[],
  desired: (skill: T) => boolean | undefined,
): SkillPlanTarget[] {
  const targets: SkillPlanTarget[] = [];
  const handledAtomic = new Set<string>();
  for (const skill of skills) {
    const pkg = skill.package;
    if (pkg?.atomic) {
      if (handledAtomic.has(pkg.id)) continue;
      handledAtomic.add(pkg.id);
      const members = skills.filter((entry) => entry.package?.id === pkg.id);
      const wanted = members
        .map((member) => desired(member))
        .filter((value): value is boolean => value !== undefined);
      if (wanted.length === 0) continue;
      const enable = wanted.some(Boolean);
      if (members.every((member) => (!member.disableModelInvocation) === enable)) continue;
      targets.push({ filePath: members[0].filePath, disableModelInvocation: !enable });
      continue;
    }
    const enable = desired(skill);
    if (enable === undefined) continue;
    if (enable === !skill.disableModelInvocation) continue;
    targets.push({ filePath: skill.filePath, disableModelInvocation: !enable });
  }
  return targets;
}

/**
 * The switches a preset needs: all on, all off, minimal (essential skills) or
 * an activity category (essential skills plus that category).
 */
export function presetTargets<T extends PlanSkill>(
  skills: T[],
  presetId: SkillPresetId,
): SkillPlanTarget[] {
  return planSkillTargets(skills, (skill) => presetEnablesSkill(skill, presetId));
}

/** The preset whose state matches the current skills (all on/off, minimal or a scene), if any. */
export function matchingPreset(
  skills: ReadonlyArray<Pick<PlanSkill, "name" | "description" | "disableModelInvocation">>,
): SkillPresetId | null {
  if (skills.length === 0) return null;
  for (const preset of SKILL_PRESETS) {
    if (skills.every((skill) => presetEnablesSkill(skill, preset.id) === !skill.disableModelInvocation)) {
      return preset.id;
    }
  }
  return null;
}

/** The switches one category's master switch needs (only skills not already in that state). */
export function categoryTargets<T extends PlanSkill>(
  skills: T[],
  category: SkillCategoryKey,
  enabled: boolean,
): SkillPlanTarget[] {
  return planSkillTargets(skills, (skill) => skillCategoryOf(skill) === category ? enabled : undefined);
}

/** The switches a package's switch needs (all members on or off). */
export function packageTargets<T extends PlanSkill>(
  skills: T[],
  packageId: string,
  enabled: boolean,
): SkillPlanTarget[] {
  const members = skills.filter((skill) => skill.package?.id === packageId);
  return planSkillTargets(members, () => enabled);
}

/** Applies a mixed-target PATCH's results; a refused skill keeps its state and path. */
export function applySkillTargetResults<
  T extends { filePath: string; disableModelInvocation: boolean; baseDir?: string; parked?: boolean },
>(skills: T[], targets: readonly SkillPlanTarget[], results: readonly SkillToggleResult[]): T[] {
  const desired = new Map(targets.map((target) => [target.filePath, target.disableModelInvocation]));
  const byPath = new Map(results.map((result) => [result.filePath, result]));
  return skills.map((skill) => {
    const result = byPath.get(skill.filePath);
    const disable = desired.get(skill.filePath);
    if (!result || result.error || disable === undefined) return skill;
    return {
      ...skill,
      disableModelInvocation: disable,
      ...(result.newFilePath ? { filePath: result.newFilePath, baseDir: result.baseDir ?? skill.baseDir } : {}),
      ...(result.parked !== undefined ? { parked: result.parked } : {}),
    };
  });
}

/** Applies a bulk toggle's results; a skill whose file reported an error keeps its state. */
export function applySkillToggleResults<
  T extends { filePath: string; disableModelInvocation: boolean; baseDir?: string; parked?: boolean },
>(skills: T[], results: SkillToggleResult[], disableModelInvocation: boolean): T[] {
  return applySkillTargetResults(
    skills,
    results.map((result) => ({ filePath: result.filePath, disableModelInvocation })),
    results,
  );
}

/** What a refused toggle shows: a read-only file in the page's language, any other refusal as the route words it. */
export function skillToggleError(result: Pick<SkillToggleResult, "error" | "code">, t: Translate): string | undefined {
  return result.code === "read_only" ? t("skills.readOnly") : result.error;
}
