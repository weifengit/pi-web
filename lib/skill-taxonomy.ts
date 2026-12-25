/**
 * Skill purpose classification and switch presets.
 *
 * The table is shared with assemble's 技能广场 (`workbench/skills_taxonomy.py`):
 * both apps manage the same skill folders, so both must agree on what a skill
 * is for and which presets keep it on. Explicit names first, description
 * keywords second, "other" last — never guess a category wrong.
 */

export type SkillCategoryKey =
  | "ocr_doc"
  | "ppt"
  | "image"
  | "research"
  | "data"
  | "consult"
  | "video"
  | "dev"
  | "meta"
  | "life"
  | "other";

/** Display order of the category switches. */
export const SKILL_CATEGORIES: readonly SkillCategoryKey[] = [
  "ocr_doc",
  "ppt",
  "image",
  "research",
  "data",
  "consult",
  "video",
  "dev",
  "meta",
  "life",
];

const BY_NAME: Record<string, SkillCategoryKey> = {
  // Documents, recognition and conversion
  "ocr-ultra": "ocr_doc",
  docx: "ocr_doc",
  "latest-file-revise": "ocr_doc",
  "pdf-processing-pro": "ocr_doc",
  univer: "ocr_doc",
  "univer-sheet": "ocr_doc",
  "univer-doc": "ocr_doc",
  "univer-slide": "ocr_doc",
  "univer-base": "ocr_doc",
  "univer-board": "ocr_doc",
  "univer-embed": "ocr_doc",
  "univer-cross-unit-formula": "ocr_doc",
  editor: "ocr_doc",
  "youtube-downloader": "ocr_doc",
  // Slides and presentations
  "ppt-builder": "ppt",
  "ppt-master": "ppt",
  "planners-ppt-hell": "ppt",
  "slide-copy": "ppt",
  "baoyu-slide-deck": "ppt",
  // Images and design
  "design-master": "image",
  "baoyu-article-illustrator": "image",
  "baoyu-comic": "image",
  "baoyu-cover-image": "image",
  "baoyu-danger-gemini-web": "image",
  "baoyu-image-gen": "image",
  "baoyu-infographic": "image",
  "baoyu-xhs-images": "image",
  "drawio-skill": "image",
  // Deep research and reviews
  "deep-research-skills": "research",
  "auto-deep-research-guide": "research",
  "deep-searcher-guide": "research",
  "gpt-researcher-guide": "research",
  "in-depth-research-guide": "research",
  "local-deep-research-guide": "research",
  "meta-synthesis-guide": "research",
  "open-researcher-guide": "research",
  "scoping-review-guide": "research",
  "systematic-review-guide": "research",
  "tongyi-deep-research-guide": "research",
  "kosmos-scientist-guide": "research",
  "llm-scientific-discovery-guide": "research",
  "tavily-search": "research",
  "agent-browser": "research",
  "agent-brower": "research",
  "doubao-medical-literature-translation": "research",
  "last30days-cn": "research",
  // Data analysis and visualisation
  "data-analysis-skill": "data",
  "openclaw-skills-data-analysis-skill": "data",
  "huashu-excel": "data",
  "planners-quanti-box": "data",
  "data-visualization": "data",
  // Consulting content and reports
  "planners-proposal-system": "consult",
  "planners-bypage": "consult",
  "planners-fact-check": "consult",
  "planners-quali-box": "consult",
  "planners-method-wiki": "consult",
  "planners-report-kit": "consult",
  "planners-review-core": "consult",
  "planners-source-index": "consult",
  "data-storytelling": "consult",
  storytelling: "consult",
  sparkling: "consult",
  // Video creation
  "video-craft": "video",
  "video-idea-system": "video",
  // Development and engineering
  "dsh-plugin-dev-kb": "dev",
  "requirement-scout": "dev",
  "requirement-negotiation": "dev",
  "crawl4ai-skill": "dev",
  "repo-git": "dev",
  // Skill and workflow management
  "find-skills": "meta",
  "skill-creator": "meta",
  "planning-before-create-skill": "meta",
  "work-with-user": "meta",
  // Everyday tools
  weather: "life",
};

const BY_KEYWORD: ReadonlyArray<[readonly string[], SkillCategoryKey]> = [
  [["ocr", "识别", "扫描件", "pdf 转", "docx"], "ocr_doc"],
  [["ppt", "幻灯片", "slides", "deck", "演示"], "ppt"],
  [["海报", "插画", "配图", "封面", "logo", "image", "信息图", "小红书"], "image"],
  [["research", "综述", "review", "文献", "调研"], "research"],
  [["数据", "excel", "可视化", "分析指标", "csv"], "data"],
  [["报告", "文案", "叙事", "洞察", "proposal", "storyline"], "consult"],
  [["视频", "口播", "剪辑", "字幕"], "video"],
  [["插件", "开发", "代码", "需求", "部署"], "dev"],
  [["技能", "工作流", "skills.md"], "meta"],
];

/** The purpose category of a skill: explicit name, keyword fallback, else `other`. */
export function classifySkill(name: string, description = ""): SkillCategoryKey {
  const key = BY_NAME[(name || "").trim().toLowerCase()];
  if (key) return key;
  const text = `${name || ""} ${description || ""}`.toLowerCase();
  for (const [words, candidate] of BY_KEYWORD) {
    if (words.some((word) => text.includes(word))) return candidate;
  }
  return "other";
}

/**
 * The skills kept on by the minimal and activity presets: git workflow, user
 * collaboration and requirement scouting. Edit this list to change what
 * "Minimal" keeps.
 */
export const ESSENTIAL_SKILLS: readonly string[] = [
  "repo-git",
  "work-with-user",
  "requirement-scout",
];

export function isEssentialSkill(name: string): boolean {
  return ESSENTIAL_SKILLS.includes((name || "").trim().toLowerCase());
}

export type SkillPresetId =
  | "allOn"
  | "allOff"
  | "minimal"
  | "ppt"
  | "report"
  | "video"
  | "research";

/** Presets shown as one-click master switches. */
export const SKILL_PRESETS: ReadonlyArray<{ id: SkillPresetId; category?: SkillCategoryKey }> = [
  { id: "allOn" },
  { id: "allOff" },
  { id: "minimal" },
  { id: "ppt", category: "ppt" },
  { id: "report", category: "consult" },
  { id: "video", category: "video" },
  { id: "research", category: "research" },
];

/**
 * Whether a skill belongs to a preset's own switch group: All on/off cover
 * every skill, Minimal the essential set and each scene its purpose category.
 * Scene and Minimal groups are independent, so several switches stay on
 * together; only All on and All off replace the whole list.
 */
export function presetEnablesSkill(
  skill: { name: string; description?: string },
  presetId: SkillPresetId,
): boolean {
  if (presetId === "allOn") return true;
  if (presetId === "allOff") return false;
  if (presetId === "minimal") return isEssentialSkill(skill.name);
  const preset = SKILL_PRESETS.find((entry) => entry.id === presetId);
  if (!preset?.category) return false;
  return classifySkill(skill.name, skill.description ?? "") === preset.category;
}
