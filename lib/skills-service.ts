import { DefaultResourceLoader, getAgentDir } from "@earendil-works/pi-coding-agent";
import type { SkillInfo, SkillsResponse } from "@/lib/api-types";
import { annotateSkillsWithInstallInfo } from "@/lib/skill-lock";
import { listParkedSkills } from "@/lib/skill-park";
import { annotateSkillPackages } from "@/lib/skill-packages";
import { getProjectTrustStatus, projectTrustReloadOptions } from "@/lib/project-trust";

export async function loadSkillsWithInstallInfo(cwd: string): Promise<SkillsResponse> {
  const agentDir = getAgentDir();
  // Extensions add skills only through `resources_discover` at session_start,
  // which a listing never runs, so loading them here would only import every
  // extension for nothing (#1226).
  const loader = new DefaultResourceLoader({ cwd, agentDir, noExtensions: true });
  await loader.reload(projectTrustReloadOptions(cwd, agentDir));
  const { skills, diagnostics } = loader.getSkills();
  // Skills switched off in a shared global folder sit in its `-off` sibling
  // (assemble's 技能广场 moves them the same way); list them as parked so the
  // panel can switch them back and the presets count them.
  const live = skills as SkillInfo[];
  const parked = listParkedSkills({ existingNames: live.map((skill) => skill.name) });
  const annotated = annotateSkillsWithInstallInfo([...live, ...parked], { cwd, agentDir });
  return {
    skills: annotateSkillPackages(annotated, { cwd, agentDir }),
    diagnostics,
    projectResourcesLoaded: getProjectTrustStatus(cwd, agentDir).trusted,
  };
}
