"use client";

import { useState, useEffect, useCallback, useLayoutEffect, useMemo, useRef } from "react";
import { useI18n } from "@/hooks/useI18n";
import type {
  SkillContentResponse,
  SkillInfo as Skill,
  SkillInstallScope,
  SkillSearchResult,
  SkillsResponse,
  SkillToggleResult,
  SkillToggleTarget,
  SkillUpdateResult,
  ProjectTrustStatus,
} from "@/lib/api-types";
import { displayPathWithin, shortenPath } from "@/lib/display-path";
import { parseFrontmatter } from "@/lib/frontmatter";
import {
  getLastSettingsSelection,
  setLastSettingsSelection,
} from "@/lib/settings-navigation";
import {
  ConfigAddSourceHeading,
  ConfigButton,
  ConfigDetail,
  ConfigDetailActions,
  ConfigDetailHeader,
  ConfigDetailHeaderInfo,
  ConfigDetailStack,
  ConfigEmptyState,
  ConfigField,
  ConfigFooter,
  ConfigFooterStatus,
  ConfigListAction,
  ConfigPanelShell,
  ConfigSaveTarget,
  ConfigScopeTag,
  ConfigSidebar,
  ConfigSidebarGroupLabel,
  ConfigSidebarGroupStatus,
  ConfigSidebarGroupSwitch,
  ConfigSidebarItem,
  ConfigSidebarList,
  ConfigSidebarText,
  ConfigSplitView,
  ConfigStatusDot,
  ConfigSwitch,
  ConfigTrustNotice,
} from "./SettingsUi";
import { itemsToSwitch, projectTrustReloadKey } from "./settings-ui-helpers";
import { MarkdownBody } from "./MarkdownBody";
import type { MessageKey, Translate } from "@/lib/i18n/types";
import { readJsonOrThrow } from "@/lib/fetch-json";
import { errorMessage } from "@/lib/errors";
import {
  classifySkill,
  isEssentialSkill,
  presetEnablesSkill,
  SKILL_CATEGORIES,
  SKILL_PRESETS,
  type SkillCategoryKey,
  type SkillPresetId,
} from "@/lib/skill-taxonomy";

type SkillScope = "global" | "project" | "path";
function sourceLabel(skill: Skill): SkillScope {
  const src = skill.sourceInfo?.source;
  const scope = skill.sourceInfo?.scope;
  if (scope === "user" || src === "user") return "global";
  if (scope === "project" || src === "project") return "project";
  return "path";
}

function scopeLabel(scope: SkillScope, t: Translate): string {
  if (scope === "project") return t("skills.scope.project");
  if (scope === "global") return t("skills.scope.global");
  return t("skills.scope.path");
}

export function orderSkillsByDormancy<
  T extends Pick<Skill, "disableModelInvocation">,
>(skills: T[]): T[] {
  return [
    ...skills.filter((skill) => !skill.disableModelInvocation),
    ...skills.filter((skill) => skill.disableModelInvocation),
  ];
}

/**
 * The skills a group switch would change: those of the group not already in
 * the requested state.
 */
export function skillsToSwitch<
  T extends Pick<Skill, "disableModelInvocation">,
>(skills: T[], enabled: boolean): T[] {
  return itemsToSwitch(skills, enabled, (skill) => !skill.disableModelInvocation);
}

/** The purpose category of a skill, as the category switches count it. */
export function skillCategoryOf(skill: Pick<Skill, "name" | "description">): SkillCategoryKey {
  return classifySkill(skill.name, skill.description ?? "");
}

export type SkillPlanTarget = SkillToggleTarget;
type PlanSkill = Pick<Skill, "name" | "description" | "filePath" | "disableModelInvocation">
  & Partial<Pick<Skill, "package">>;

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
  skills: ReadonlyArray<Pick<Skill, "name" | "description" | "disableModelInvocation">>,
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

export interface SkillTreePackage {
  id: string;
  name: string;
  kind: "bundle" | "collection" | "install";
  atomic: boolean;
  path?: string;
  skills: Skill[];
  /** Bundle contents that are not loaded as separate skills (shown muted under the package). */
  extras: string[];
}

export interface SkillTreeGroup {
  label: string;
  packages: SkillTreePackage[];
  skills: Skill[];
  all: Skill[];
}

/**
 * Build the directory tree's groups: scope groups, inside each the packages
 * (bundles, collections, install packages) with their member rows, then the
 * loose single skills.
 */
export function buildSkillTree(
  skills: Skill[],
  groups: ReadonlyArray<{ label: string; matches: (skill: Skill) => boolean }>,
): SkillTreeGroup[] {
  const tree: SkillTreeGroup[] = [];
  for (const { label, matches } of groups) {
    const groupSkills = skills.filter(matches);
    if (groupSkills.length === 0) continue;
    const packages: SkillTreePackage[] = [];
    const byId = new Map<string, SkillTreePackage>();
    const singles: Skill[] = [];
    for (const skill of groupSkills) {
      const pkg = skill.package;
      if (!pkg) {
        singles.push(skill);
        continue;
      }
      let node = byId.get(pkg.id);
      if (!node) {
        node = {
          id: pkg.id,
          name: pkg.name,
          kind: pkg.kind,
          atomic: pkg.atomic,
          ...(pkg.path ? { path: pkg.path } : {}),
          skills: [],
          extras: [],
        };
        byId.set(pkg.id, node);
        packages.push(node);
      }
      node.skills.push(skill);
    }
    for (const node of packages) {
      const loaded = new Set(node.skills.map((skill) => skill.name));
      const contents = groupSkills.find((skill) => skill.package?.id === node.id)?.package?.contents ?? [];
      node.extras = [...new Set(contents)].filter((name) => !loaded.has(name));
    }
    packages.sort((a, b) => a.name.localeCompare(b.name));
    singles.sort((a, b) => a.name.localeCompare(b.name));
    tree.push({ label, packages, skills: singles, all: groupSkills });
  }
  return tree;
}

/** Applies a mixed-target PATCH's results; a refused skill keeps its state and path. */
export function applySkillTargetResults<
  T extends Pick<Skill, "filePath" | "disableModelInvocation"> & Partial<Pick<Skill, "baseDir" | "parked">>,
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
  T extends Pick<Skill, "filePath" | "disableModelInvocation"> & Partial<Pick<Skill, "baseDir" | "parked">>,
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

const PRESET_LABELS: Record<SkillPresetId, MessageKey> = {
  allOn: "skills.preset.allOn",
  allOff: "skills.preset.allOff",
  minimal: "skills.preset.minimal",
  ppt: "skills.preset.ppt",
  report: "skills.preset.report",
  video: "skills.preset.video",
  research: "skills.preset.research",
};

const CATEGORY_LABELS: Record<SkillCategoryKey, MessageKey> = {
  ocr_doc: "skills.category.ocr_doc",
  ppt: "skills.category.ppt",
  image: "skills.category.image",
  research: "skills.category.research",
  data: "skills.category.data",
  consult: "skills.category.consult",
  video: "skills.category.video",
  dev: "skills.category.dev",
  meta: "skills.category.meta",
  life: "skills.category.life",
  other: "skills.category.other",
};

const PACKAGE_KIND_LABELS: Record<SkillTreePackage["kind"], MessageKey> = {
  bundle: "skills.packageKind.bundle",
  collection: "skills.packageKind.collection",
  install: "skills.packageKind.install",
};

/**
 * One line of the footer's diagnostics, worded as the Plugins panel words its
 * own. A name collision's `path` is the file pi skipped, with nothing wrong in
 * it, so that line names both copies: the one kept and the one skipped.
 */
export function skillDiagnosticText(
  { type, message, path, collision }: SkillsResponse["diagnostics"][number],
  cwd: string,
  t: Translate,
): string {
  if (collision) {
    return t("skills.nameCollision", {
      name: collision.name,
      kept: displayPathWithin(collision.winnerPath, cwd),
      skipped: displayPathWithin(collision.loserPath, cwd),
    });
  }
  return `${type}: ${path ? `${displayPathWithin(path, cwd)}: ` : ""}${message}`;
}

function updateKey(skill: Skill): string | null {
  return skill.install
    ? `${skill.install.scope}\0${skill.install.package}`
    : null;
}

function shortVersion(version: string | undefined, unknown: string): string {
  return version ? version.slice(0, 8) : unknown;
}

/**
 * The Markdown under a skill's frontmatter. Given the skill's name, a first
 * heading that only repeats it is dropped: the pane already shows the name.
 */
export function skillInstructionsBody(content: string, name?: string): string {
  const body = parseFrontmatter(content).rest.trim();
  if (!name) return body;
  const firstLine = body.match(/^#{1,6}[ \t]+(.*?)[ \t]*#*[ \t]*(?:\r?\n|$)/);
  if (!firstLine || firstLine[1].trim().toLowerCase() !== name.trim().toLowerCase()) return body;
  return body.slice(firstLine[0].length).trim();
}

/**
 * A link in a skill document: a path in the skill folder, from the linking
 * document's folder as pi resolves a skill's relative paths, and a heading.
 * An absolute path or a `..` past the folder stays, for the route to refuse.
 */
export function resolveSkillLink(href: string, fromDocument: string): { document: string; anchor: string } {
  const hash = href.indexOf("#");
  const [linkPath, anchor] = [hash < 0 ? href : href.slice(0, hash), hash < 0 ? "" : href.slice(hash + 1)]
    .map((part) => { try { return decodeURIComponent(part); } catch { return part; } });
  if (!linkPath) return { document: fromDocument, anchor };
  if (linkPath.startsWith("/")) return { document: linkPath, anchor };
  const parts = fromDocument.split("/").slice(0, -1);
  for (const part of linkPath.split("/")) {
    if (part === ".." && parts.length && parts[parts.length - 1] !== "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return { document: parts.join("/"), anchor };
}

function SkillDetail({
  skill,
  cwd,
  onToggle,
  toggling,
  saveError,
  updateStatus,
  checkingUpdate,
  updating,
  updateError,
  onCheckUpdate,
  onUpdate,
}: {
  skill: Skill;
  cwd: string;
  onToggle: (skill: Skill) => void;
  toggling: boolean;
  saveError: string | null;
  updateStatus?: SkillUpdateResult;
  checkingUpdate: boolean;
  updating: boolean;
  updateError: string | null;
  onCheckUpdate: () => void;
  onUpdate: () => void;
}) {
  const { t } = useI18n();
  const label = sourceLabel(skill);
  const enabled = !skill.disableModelInvocation;
  const [instructions, setInstructions] = useState<string | null>(null);
  const [instructionsError, setInstructionsError] = useState<string | null>(null);
  // Documents opened from the instructions' links; the last one shows.
  const rootDocument = skill.filePath.split(/[\\/]/).pop()!;
  const [documents, setDocuments] = useState<string[]>([]);
  const documentPath = documents.at(-1) ?? rootDocument;
  const instructionsRef = useRef<HTMLDivElement>(null);
  // The heading to bring into view once its document shows; "" is the top.
  const pendingAnchor = useRef<string | null>(null);
  const [anchorRequest, setAnchorRequest] = useState(0);

  const openLink = useCallback((href: string) => {
    const link = resolveSkillLink(href, documentPath);
    pendingAnchor.current = link.anchor;
    if (link.document === documentPath) setAnchorRequest((request) => request + 1);
    else setDocuments((open) => [...open, link.document]);
  }, [documentPath]);

  useLayoutEffect(() => {
    const anchor = pendingAnchor.current;
    const root = instructionsRef.current;
    if (anchor === null || (instructions === null && !instructionsError) || !root) return;
    pendingAnchor.current = null;
    const heading = anchor ? root.querySelector(`[data-heading-anchor="${CSS.escape(anchor)}"]`) : null;
    (heading ?? root).scrollIntoView({ block: "start" });
  }, [instructions, instructionsError, anchorRequest]);

  useEffect(() => {
    const controller = new AbortController();
    setInstructions(null);
    setInstructionsError(null);

    const load = async () => {
      try {
        const params = new URLSearchParams({ cwd, filePath: skill.filePath });
        if (documentPath !== rootDocument) params.set("document", documentPath);
        const response = await fetch(`/api/skills/content?${params}`, { signal: controller.signal });
        const data = await readJsonOrThrow<Partial<SkillContentResponse>>(response);
        if (typeof data.content !== "string") throw new Error(`HTTP ${response.status}`);
        setInstructions(skillInstructionsBody(data.content, documentPath === rootDocument ? skill.name : undefined));
      } catch (error) {
        if (controller.signal.aborted) return;
        setInstructionsError(errorMessage(error));
      }
    };

    void load();
    return () => controller.abort();
  }, [cwd, skill.filePath, skill.name, documentPath, rootDocument]);

  return (
    <ConfigDetailStack>
      {/* Path + tag + toggle, with a stable status row below. */}
      <div className="skill-detail-heading">
        <ConfigDetailHeader>
          <ConfigDetailHeaderInfo>
            <ConfigScopeTag scope={label}>{scopeLabel(label, t)}</ConfigScopeTag>
            <span className="config-detail-path">
              {label === "project" ? displayPathWithin(skill.filePath, cwd) : shortenPath(skill.filePath)}
            </span>
            {isEssentialSkill(skill.name) && (
              <span className="skill-essential-tag">{t("skills.essential")}</span>
            )}
          </ConfigDetailHeaderInfo>
          <ConfigDetailActions>
            <ConfigSwitch
              checked={enabled}
              loading={toggling}
              label={enabled ? t("i18n.visibleInPrompt") : t("i18n.hiddenFromPrompt")}
              onChange={() => onToggle(skill)}
            />
          </ConfigDetailActions>
        </ConfigDetailHeader>
        <div className="skill-detail-status-row">
          {!enabled && (
            <span style={{ fontSize: 11, color: "var(--text-dim)" }}>
              {skill.parked ? t("skills.parkedNote") : t("i18n.hiddenButInvocable")}
            </span>
          )}
          {saveError && (
            <span style={{ fontSize: 12, color: "var(--danger)", overflowWrap: "anywhere" }}>
              {saveError}
            </span>
          )}
        </div>
      </div>

      {skill.install?.skillsShUrl && (
        <ConfigField label={t("config.source")}>
          <a
            href={skill.install.skillsShUrl}
            target="_blank"
            rel="noreferrer"
            title={skill.install.skillsShUrl}
            className="skill-source-link"
          >
            <span className="skill-source-link-text">
              {skill.install.skillsShUrl.replace(/^https?:\/\//, "")} ↗
            </span>
          </a>
        </ConfigField>
      )}

      {skill.install && (
        <ConfigField label={t("i18n.version")}>
          <div className="skill-version-row">
            <span className="skill-version-value">
              {shortVersion(updateStatus?.currentVersion ?? skill.install.versionHash, t("i18n.unknown"))}
            </span>
            {skill.install.canCheckForUpdates && (
              <ConfigButton
                size="small"
                onClick={onCheckUpdate}
                disabled={checkingUpdate || updating}
              >
                 {t("i18n.check")}
              </ConfigButton>
            )}
            {updateStatus?.state === "update-available" && (
              <span className="skill-version-value is-update">
                {shortVersion(updateStatus.latestVersion, t("i18n.unknown"))}
              </span>
            )}
            {(checkingUpdate ||
              (updateStatus && updateStatus.state !== "update-available")) && (
              <span
                className={`skill-update-status ${checkingUpdate
                  ? "is-checking"
                  : updateStatus?.state === "up-to-date"
                    ? "is-success"
                    : updateStatus?.state === "error"
                      ? "is-error"
                      : "is-muted"}`}
              >
                {checkingUpdate
                   ? t("i18n.checking")
                  : updateStatus?.state === "up-to-date"
                     ? t("i18n.upToDate")
                    : updateStatus?.state === "unsupported"
                         ? t("i18n.automaticChecksUnavailable")
                         : updateStatus?.message || t("i18n.checkFailed")}
              </span>
            )}
            {updateStatus?.state === "update-available" && (
              <ConfigButton
                variant="primary"
                size="small"
                onClick={onUpdate}
                disabled={updating || checkingUpdate}
              >
                 {updating ? t("i18n.updating") : t("i18n.update")}
              </ConfigButton>
            )}
          </div>
          {updateError && (
            <span style={{ fontSize: 12, color: "var(--danger)" }}>{updateError}</span>
          )}
        </ConfigField>
      )}

      <ConfigField label={t("config.name")}>
        <span className="skill-name-value">
          {skill.name}
        </span>
      </ConfigField>

      <ConfigField label={t("i18n.description")}>
        <span className="skill-description">
          {skill.description}
        </span>
      </ConfigField>

      <ConfigField label={t("skills.instructions")} ref={instructionsRef}>
        {documents.length > 0 && (
          <ConfigDetailHeader>
            <ConfigDetailHeaderInfo>
              <ConfigButton size="small" onClick={() => { pendingAnchor.current = ""; setDocuments((open) => open.slice(0, -1)); }}>
                {t("skills.documentBack")}
              </ConfigButton>
              <span className="config-detail-path" title={documentPath}>{documentPath}</span>
            </ConfigDetailHeaderInfo>
          </ConfigDetailHeader>
        )}
        {instructionsError ? (
          <span role="alert" className="skill-instructions-status is-error">{instructionsError}</span>
        ) : instructions === null ? (
          <span role="status" className="skill-instructions-status">{t("i18n.loading")}</span>
        ) : instructions ? (
          <MarkdownBody className="skill-instructions" cwd={[skill.baseDir, ...documentPath.split("/").slice(0, -1)].join("/")} onNavigateLink={openLink}>
            {instructions}
          </MarkdownBody>
        ) : (
          <span className="skill-instructions-status">{t("skills.noInstructions")}</span>
        )}
      </ConfigField>
    </ConfigDetailStack>
  );
}

function AddSkillPanel({
  cwd,
  installedPackages,
  projectResourcesLoaded,
  onInstalled,
}: {
  cwd: string;
  installedPackages: Record<SkillInstallScope, ReadonlySet<string>>;
  projectResourcesLoaded: boolean;
  onInstalled: () => void;
}) {
  const { t } = useI18n();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<SkillSearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchError, setSearchError] = useState<string | null>(null);
  const [installing, setInstalling] = useState<string | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const [newlyInstalledPkgs, setNewlyInstalledPkgs] = useState<Set<string>>(
    new Set(),
  );
  const [scope, setScope] = useState<"global" | "project">("global");
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
  }, []);

  const search = useCallback(async (q: string) => {
    if (!q.trim()) return;
    setSearching(true);
    setSearchError(null);
    setResults([]);
    try {
      const res = await fetch("/api/skills/search", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ query: q.trim() }),
      });
      const d = (await res.json()) as {
        results?: SkillSearchResult[];
        error?: string;
      };
      if (d.error) {
        setSearchError(d.error);
        return;
      }
      setResults(d.results ?? []);
      if ((d.results ?? []).length === 0) setSearchError(t("i18n.noSkills"));
    } catch (e) {
      setSearchError(String(e));
    } finally {
      setSearching(false);
    }
  }, [t]);

  const install = useCallback(
    async (pkg: string) => {
      setInstalling(pkg);
      setInstallError(null);
      try {
        const res = await fetch("/api/skills/install", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ package: pkg, scope, cwd }),
        });
        const d = (await res.json()) as { success?: boolean; error?: string };
        if (!res.ok || d.error) {
          setInstallError(d.error ?? `HTTP ${res.status}`);
          return;
        }
        setNewlyInstalledPkgs((prev) =>
          new Set(prev).add(`${scope}:${pkg}`),
        );
        onInstalled();
      } catch (e) {
        setInstallError(String(e));
      } finally {
        setInstalling(null);
      }
    },
    [onInstalled, scope, cwd],
  );

  const installPath =
    scope === "global"
      ? "~/.pi/agent/skills/"
      : `${shortenPath(cwd)}/.pi/skills/`;

  return (
    <ConfigDetailStack className="is-full-height">
      {/* ── Header area ── */}
      <div
        style={{
          display: "flex",
          flexDirection: "column",
          gap: 12,
          marginBottom: 20,
        }}
      >
        <ConfigAddSourceHeading
          title={t("i18n.addSkill")}
          catalogs={[{ href: "https://skills.sh", label: "skills.sh" }]}
          target={
            <ConfigSaveTarget
              value={scope}
              label={t("config.saveTo")}
              options={[
                { value: "global", label: scopeLabel("global", t) },
                { value: "project", label: scopeLabel("project", t), disabled: !projectResourcesLoaded },
              ]}
              path={installPath}
              disabledReason={t("trust.projectScopeUnavailable")}
              onChange={setScope}
            />
          }
        />

        {/* Search row */}
        <div style={{ display: "flex", gap: 8 }}>
          <input
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "Enter" && !searching) void search(query);
            }}
             placeholder={t("i18n.skillSearchPlaceholder")}
            style={{
              flex: 1,
              padding: "7px 10px",
              fontSize: 12,
              background: "var(--bg-panel)",
              border: "1px solid var(--border)",
              borderRadius: 6,
              color: "var(--text)",
              outline: "none",
            }}
          />
          <ConfigButton
            variant="primary"
            onClick={() => search(query)}
            disabled={searching || !query.trim()}
          >
             {searching ? t("i18n.searching") : t("i18n.search")}
          </ConfigButton>
        </div>

        {/* Errors */}
        {searchError && (
          <div style={{ fontSize: 12, color: "var(--danger)" }}>{searchError}</div>
        )}
        {installError && (
          <div
            style={{ fontSize: 12, color: "var(--danger)", wordBreak: "break-word" }}
          >
            {installError}
          </div>
        )}
      </div>

      {/* ── Results list ── */}
      {results.length > 0 && (
        <div style={{ flex: 1, overflowY: "auto" }}>
          {results.map((r) => {
            const isInstalled =
              installedPackages[scope].has(r.package) ||
              newlyInstalledPkgs.has(`${scope}:${r.package}`);
            const isInstalling = installing === r.package;
            // split "owner/repo@skill" for cleaner display
            const atIdx = r.package.indexOf("@");
            const repopart = atIdx > -1 ? r.package.slice(0, atIdx) : r.package;
            const skillpart = atIdx > -1 ? r.package.slice(atIdx + 1) : null;
            return (
              <div
                key={r.package}
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: 14,
                  padding: "12px 0",
                  borderBottom: "1px solid var(--border)",
                }}
              >
                <div style={{ flex: 1, minWidth: 0 }}>
                  {/* skill name prominent */}
                  <div
                    style={{
                      fontSize: 13,
                      fontWeight: 600,
                      color: "var(--text)",
                      marginBottom: 3,
                    }}
                  >
                    {skillpart ?? repopart}
                  </div>
                  {/* repo + installs + link row */}
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 10,
                      flexWrap: "wrap",
                    }}
                  >
                    <span
                      style={{
                        fontFamily: "var(--font-mono)",
                        fontSize: 11,
                        color: "var(--text-dim)",
                      }}
                    >
                      {repopart}
                    </span>
                    <span
                      style={{
                        fontSize: 12,
                        color: "var(--text-muted)",
                        fontWeight: 500,
                      }}
                    >
                      {r.installs}
                    </span>
                    {r.url && (
                      <a
                        href={r.url}
                        target="_blank"
                        rel="noreferrer"
                        style={{
                          fontSize: 12,
                          color: "var(--accent)",
                          textDecoration: "none",
                        }}
                      >
                        skills.sh ↗
                      </a>
                    )}
                  </div>
                </div>
                <ConfigButton
                  size="small"
                  onClick={() =>
                    !isInstalled && !isInstalling && install(r.package)
                  }
                  disabled={isInstalled || isInstalling || installing !== null}
                  style={{
                    flexShrink: 0,
                    background: isInstalled ? "rgba(34,197,94,0.1)" : "none",
                    color: isInstalled
                      ? "var(--success)"
                      : isInstalling
                        ? "var(--accent)"
                        : "var(--text-muted)",
                  }}
                >
                  {isInstalled
                     ? `✓ ${t("i18n.installed")}`
                    : isInstalling
                       ? t("i18n.installing")
                       : t("i18n.install")}
                </ConfigButton>
              </div>
            );
          })}
        </div>
      )}
    </ConfigDetailStack>
  );
}

export function SkillsConfig({
  cwd,
  onClose,
  embedded = false,
  trust,
}: {
  cwd: string;
  onClose: () => void;
  embedded?: boolean;
  /** The page's trust status for `cwd`; a new decision loads the list again. */
  trust?: ProjectTrustStatus | null;
}) {
  const { t } = useI18n();
  const [skills, setSkills] = useState<Skill[]>([]);
  const [diagnostics, setDiagnostics] = useState<SkillsResponse["diagnostics"]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(() => getLastSettingsSelection("skills", cwd));
  const [toggling, setToggling] = useState<Set<string>>(new Set());
  const [saveError, setSaveError] = useState<string | null>(null);
  // The group switch that is running, and what the last one left undone.
  const [bulkGroup, setBulkGroup] = useState<string | null>(null);
  const [groupStatus, setGroupStatus] = useState<{ group: string; error: string } | null>(null);
  const [masterStatus, setMasterStatus] = useState<{ group: string; error: string } | null>(null);
  const [collapsedPackages, setCollapsedPackages] = useState<Set<string>>(() => new Set());
  const [addMode, setAddMode] = useState(false);
  const [updateStatuses, setUpdateStatuses] = useState<Record<string, SkillUpdateResult>>({});
  const [checkingUpdates, setCheckingUpdates] = useState<Set<string>>(new Set());
  const [checkingAll, setCheckingAll] = useState(false);
  const [updatingSkill, setUpdatingSkill] = useState<string | null>(null);
  const [updateError, setUpdateError] = useState<string | null>(null);
  const [projectResourcesLoaded, setProjectResourcesLoaded] = useState(true);

  const loadSkills = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/skills?cwd=${encodeURIComponent(cwd)}`);
      const d = await readJsonOrThrow<Partial<SkillsResponse>>(res);
      const list = d.skills ?? [];
      setSkills(list);
      setDiagnostics(d.diagnostics ?? []);
      setProjectResourcesLoaded(d.projectResourcesLoaded ?? true);
      setSelected((current) => {
        if (current && list.some((skill) => skill.filePath === current)) return current;
        const initialSkill = list.find((skill) => !skill.disableModelInvocation) ?? list[0];
        return initialSkill?.filePath ?? null;
      });
      return list;
    } catch (e) {
      setError(String(e));
      return [];
    } finally {
      if (!silent) setLoading(false);
    }
  }, [cwd]);

  useEffect(() => {
    setUpdateStatuses({});
    setUpdateError(null);
    void loadSkills();
  }, [cwd]); // eslint-disable-line react-hooks/exhaustive-deps

  // Whether the project's skills load follows its trust, which can change while
  // this section stays mounted (hidden) in Settings: trusting from Settings ›
  // MCP. A new decision loads the list again in place, keeping the selection and
  // any update checks; the first load is the effect above.
  const trustKey = projectTrustReloadKey(trust);
  const loadedTrustKeyRef = useRef(trustKey);
  useEffect(() => {
    if (loadedTrustKeyRef.current === trustKey) return;
    loadedTrustKeyRef.current = trustKey;
    void loadSkills();
  }, [trustKey, loadSkills]);

  useEffect(() => {
    if (selected) setLastSettingsSelection("skills", selected, cwd);
  }, [cwd, selected]);

  const checkForUpdates = useCallback(async (skill?: Skill) => {
    const targets = skill
      ? [skill]
      : skills.filter((item) => Boolean(item.install));
    const keys = targets
      .map(updateKey)
      .filter((key): key is string => Boolean(key));
    if (keys.length === 0) return;

    setUpdateError(null);
    setCheckingUpdates((current) => new Set([...current, ...keys]));
    if (!skill) setCheckingAll(true);
    try {
      const res = await fetch("/api/skills/check", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          package: skill?.install?.package,
          scope: skill?.install?.scope,
        }),
      });
      const data = await readJsonOrThrow<{ updates?: SkillUpdateResult[] }>(res);
      setUpdateStatuses((current) => {
        const next = { ...current };
        for (const update of data.updates ?? []) {
          next[`${update.scope}\0${update.package}`] = update;
        }
        return next;
      });
    } catch (e) {
      setUpdateError(errorMessage(e));
    } finally {
      setCheckingUpdates((current) => {
        const next = new Set(current);
        for (const key of keys) next.delete(key);
        return next;
      });
      if (!skill) setCheckingAll(false);
    }
  }, [cwd, skills]);

  const updateInstalledSkill = useCallback(async (skill: Skill) => {
    if (!skill.install) return;
    const key = updateKey(skill)!;
    setUpdatingSkill(key);
    setUpdateError(null);
    try {
      const res = await fetch("/api/skills/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          package: skill.install.package,
          scope: skill.install.scope,
        }),
      });
      const data = (await res.json()) as {
        success?: boolean;
        skill?: Skill;
        error?: string;
      };
      if (!res.ok || data.error || !data.success) {
        throw new Error(data.error ?? `HTTP ${res.status}`);
      }
      await loadSkills();
      const versionHash = data.skill?.install?.versionHash;
      setUpdateStatuses((current) => ({
        ...current,
        [key]: {
          package: skill.install!.package,
          scope: skill.install!.scope,
          state: "up-to-date",
          currentVersion: versionHash,
          latestVersion: versionHash,
        },
      }));
    } catch (e) {
      setUpdateError(errorMessage(e));
    } finally {
      setUpdatingSkill(null);
    }
  }, [cwd, loadSkills]);

  const toggle = useCallback(async (skill: Skill) => {
    const next = !skill.disableModelInvocation;
    setToggling((s) => new Set(s).add(skill.filePath));
    setSaveError(null);
    setGroupStatus(null);
    try {
      if (skill.package?.atomic) {
        // A bundle folder cannot split its skills: switching any member
        // switches the whole package through one representative target, then
        // the list reloads for every member's new path and state.
        const targets = packageTargets(skills, skill.package.id, next);
        if (targets.length > 0) {
          const res = await fetch("/api/skills", {
            method: "PATCH",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ cwd, targets }),
          });
          const d = await readJsonOrThrow<{ results?: SkillToggleResult[] }>(res);
          const failure = d.results?.find((result) => result.error);
          if (failure) {
            setSaveError(skillToggleError(failure, t) ?? failure.error ?? `HTTP ${res.status}`);
            return;
          }
        }
        await loadSkills(true);
        return;
      }
      const res = await fetch("/api/skills", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          cwd,
          filePath: skill.filePath,
          disableModelInvocation: next,
        }),
      });
      const d = (await res.json()) as {
        success?: boolean;
        newFilePath?: string;
        baseDir?: string;
        parked?: boolean;
      } & Pick<SkillToggleResult, "error" | "code">;
      if (!res.ok || d.error) {
        setSaveError(skillToggleError(d, t) ?? `HTTP ${res.status}`);
        return;
      }
      setSkills((prev) => applySkillTargetResults(
        prev,
        [{ filePath: skill.filePath, disableModelInvocation: next }],
        [{
          filePath: skill.filePath,
          ...(d.newFilePath ? { newFilePath: d.newFilePath, baseDir: d.baseDir, parked: d.parked } : {}),
        }],
      ));
      if (d.newFilePath) {
        setSelected((current) => (current === skill.filePath ? d.newFilePath! : current));
      }
    } catch (e) {
      setSaveError(String(e));
    } finally {
      setToggling((s) => {
        const n = new Set(s);
        n.delete(skill.filePath);
        return n;
      });
    }
  }, [cwd, t, loadSkills, skills]);

  // One PATCH for a set of skills (a sidebar group, a preset or a category
  // master switch): each file is changed on its own and reported separately,
  // so the skills the route refuses keep their state and are named while the
  // rest switch.
  const applySkillPlan = useCallback(async (
    statusKey: string,
    targets: SkillPlanTarget[],
    sourceSkills: Skill[],
    setStatus: (status: { group: string; error: string } | null) => void,
  ) => {
    if (targets.length === 0) return;
    const filePaths = targets.map((target) => target.filePath);
    setToggling((current) => new Set([...current, ...filePaths]));
    setBulkGroup(statusKey);
    setSaveError(null);
    setStatus(null);
    try {
      const res = await fetch("/api/skills", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ cwd, targets }),
      });
      const d = await readJsonOrThrow<{ results?: SkillToggleResult[] }>(res);
      if (!d.results) throw new Error(`HTTP ${res.status}`);
      const results = d.results;
      const sourceByPath = new Map(sourceSkills.map((skill) => [skill.filePath, skill]));
      const atomicTouched = targets.some((target) => sourceByPath.get(target.filePath)?.package?.atomic);
      if (atomicTouched) {
        // A bundle folder's switch moves all its members: reload for authoritative paths and states.
        await loadSkills(true);
      } else {
        setSkills((prev) => applySkillTargetResults(prev, targets, results));
        setSelected((current) => {
          if (!current) return current;
          const moved = results.find((result) => result.filePath === current && result.newFilePath);
          return moved?.newFilePath ?? current;
        });
      }
      const failures = results.filter((result) => result.error);
      if (failures.length > 0) {
        const names = new Map(sourceSkills.map((skill) => [skill.filePath, skill.name]));
        setStatus({
          group: statusKey,
          error: [
            t("skills.bulkFailed", { count: failures.length, total: results.length }),
            ...failures.map((failure) => `${names.get(failure.filePath) ?? failure.filePath}: ${skillToggleError(failure, t)}`),
          ].join("\n"),
        });
      }
    } catch (e) {
      setStatus({ group: statusKey, error: errorMessage(e) });
    } finally {
      setBulkGroup(null);
      setToggling((current) => {
        const next = new Set(current);
        for (const filePath of filePaths) next.delete(filePath);
        return next;
      });
    }
  }, [cwd, t, loadSkills]);

  const setGroupSkills = useCallback((group: string, groupSkills: Skill[], enabled: boolean) => {
    const targets = planSkillTargets(groupSkills, () => enabled);
    return applySkillPlan(group, targets, groupSkills, setGroupStatus);
  }, [applySkillPlan]);

  const setPackageSkills = useCallback((pkg: SkillTreePackage, enabled: boolean) => {
    const targets = packageTargets(skills, pkg.id, enabled);
    return applySkillPlan(`package:${pkg.id}`, targets, skills, setMasterStatus);
  }, [applySkillPlan, skills]);

  // Presets and category switches act on every skill the panel lists, parked ones included.
  const applyPreset = useCallback((presetId: SkillPresetId) => {
    return applySkillPlan(`preset:${presetId}`, presetTargets(skills, presetId), skills, setMasterStatus);
  }, [applySkillPlan, skills]);

  const applyCategory = useCallback((category: SkillCategoryKey, enabled: boolean) => {
    return applySkillPlan(`category:${category}`, categoryTargets(skills, category, enabled), skills, setMasterStatus);
  }, [applySkillPlan, skills]);

  const selectedSkill = skills.find((s) => s.filePath === selected) ?? null;
  const activePreset = useMemo(() => matchingPreset(skills), [skills]);
  const bulkBusy = loading || toggling.size > 0 || updatingSkill !== null;

  return (
    <ConfigPanelShell embedded={embedded} title={t("common.skills")} subtitle={shortenPath(cwd)} closeLabel={t("i18n.close")} onClose={onClose}>

        {!projectResourcesLoaded && <ConfigTrustNotice message={t("trust.skillsNotLoaded")} />}

        {skills.length > 0 && (() => {
          const categories = [...SKILL_CATEGORIES, "other" as const]
            .map((key) => {
              const items = skills.filter((skill) => skillCategoryOf(skill) === key);
              return { key, total: items.length, on: items.filter((skill) => !skill.disableModelInvocation).length };
            })
            .filter((entry) => entry.total > 0);
          return (
            <div className="skill-masters" data-skill-masters="true">
              <div className="skill-masters-group">
                <span className="skill-masters-label">{t("skills.presets")}</span>
                <div className="skill-masters-buttons">
                  {SKILL_PRESETS.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      className={`skill-master-button${activePreset === preset.id ? " is-active" : ""}`}
                      data-skill-preset={preset.id}
                      aria-pressed={activePreset === preset.id}
                      disabled={bulkBusy}
                      onClick={() => void applyPreset(preset.id)}
                    >
                      {t(PRESET_LABELS[preset.id])}
                    </button>
                  ))}
                </div>
              </div>
              <div className="skill-masters-group">
                <span className="skill-masters-label">{t("skills.categories")}</span>
                <div className="skill-masters-buttons">
                  {categories.map((entry) => (
                    <button
                      key={entry.key}
                      type="button"
                      className="skill-master-button skill-category-button"
                      data-skill-category={entry.key}
                      aria-pressed={entry.on === entry.total}
                      data-partial={entry.on > 0 && entry.on < entry.total ? "true" : undefined}
                      disabled={bulkBusy}
                      title={t("skills.categoryToggle", {
                        category: t(CATEGORY_LABELS[entry.key]),
                        on: entry.on,
                        total: entry.total,
                      })}
                      onClick={() => void applyCategory(entry.key, entry.on < entry.total)}
                    >
                      {t(CATEGORY_LABELS[entry.key])}
                      <span className="skill-master-count">{entry.on}/{entry.total}</span>
                    </button>
                  ))}
                </div>
              </div>
              {masterStatus && <ConfigSidebarGroupStatus error={masterStatus.error} />}
            </div>
          );
        })()}

        {/* Body */}
        <ConfigSplitView>
          {/* Left: skill list */}
          <ConfigSidebar>
            <ConfigSidebarList>
              {loading ? (
                <div className="config-sidebar-message">
                   {t("i18n.loading")}
                </div>
              ) : error ? (
                <div className="config-sidebar-message is-error">
                  {error}
                </div>
              ) : skills.length === 0 ? (
                <div className="config-sidebar-message is-empty">
                   {t("i18n.noSkills")}
                </div>
              ) : (
                (() => {
                  const scopeLabels = {
                    project: t("skills.scope.project"),
                    global: t("skills.scope.global"),
                    path: t("skills.scope.path"),
                  };
                  const groupDefinitions = [
                    {
                      label: `${scopeLabels.project} / skills.sh`,
                      matches: (skill: Skill) =>
                        sourceLabel(skill) === "project" &&
                        Boolean(skill.install?.skillsShUrl),
                    },
                    {
                      label: scopeLabels.project,
                      matches: (skill: Skill) =>
                        sourceLabel(skill) === "project" &&
                        !skill.install?.skillsShUrl,
                    },
                    {
                      label: `${scopeLabels.global} / skills.sh`,
                      matches: (skill: Skill) =>
                        sourceLabel(skill) === "global" &&
                        Boolean(skill.install?.skillsShUrl),
                    },
                    {
                      label: scopeLabels.global,
                      matches: (skill: Skill) =>
                        sourceLabel(skill) === "global" &&
                        !skill.install?.skillsShUrl,
                    },
                    {
                      label: scopeLabels.path,
                      matches: (skill: Skill) => sourceLabel(skill) === "path",
                    },
                  ];
                  const groups = buildSkillTree(skills, groupDefinitions);
                  const renderSkillRow = (skill: Skill) => {
                    const isSelected =
                      !addMode && selected === skill.filePath;
                    const disabled = skill.disableModelInvocation;
                    return (
                      <ConfigSidebarItem
                        key={skill.filePath}
                        className="skill-tree-leaf"
                        active={isSelected}
                        onClick={() => {
                          setSelected(skill.filePath);
                          setAddMode(false);
                        }}
                      >
                        <ConfigStatusDot active={!disabled} />
                        <ConfigSidebarText className={`is-grow${disabled ? " is-muted" : ""}`}>
                          {skill.name}
                        </ConfigSidebarText>
                        {isEssentialSkill(skill.name) && (
                          <span
                            className="skill-essential-mark"
                            title={t("skills.essential")}
                            aria-label={t("skills.essential")}
                          >
                            ★
                          </span>
                        )}
                        {(() => {
                          const key = updateKey(skill);
                          const status = key ? updateStatuses[key] : undefined;
                          if (status?.state !== "update-available") return null;
                          return (
                            <span title={t("i18n.updateAvailable")} className="skill-update-indicator">
                              ↑
                            </span>
                          );
                        })()}
                      </ConfigSidebarItem>
                    );
                  };
                  const renderPackage = (pkg: SkillTreePackage) => {
                    const collapsed = collapsedPackages.has(pkg.id);
                    const enabled = pkg.skills.filter((skill) => !skill.disableModelInvocation).length;
                    const total = pkg.skills.length;
                    const packageOn = total > 0 && enabled === total;
                    return (
                      <div key={pkg.id} className="skill-tree-package" data-skill-package={pkg.id}>
                        <div className="skill-tree-package-head">
                          <button
                            type="button"
                            className="skill-tree-toggle"
                            aria-expanded={!collapsed}
                            aria-label={t(collapsed ? "skills.expandPackage" : "skills.collapsePackage", { name: pkg.name })}
                            title={t("skills.expandPackage", { name: pkg.name })}
                            onClick={() => setCollapsedPackages((previous) => {
                              const next = new Set(previous);
                              if (next.has(pkg.id)) next.delete(pkg.id);
                              else next.add(pkg.id);
                              return next;
                            })}
                          >
                            <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                              <polyline points={collapsed ? "9 6 15 12 9 18" : "6 9 12 15 18 9"} />
                            </svg>
                          </button>
                          <span className="skill-tree-package-name" title={pkg.path ?? pkg.name}>{pkg.name}</span>
                          <span className="skill-tree-package-kind" title={t("skills.packageKindTitle")}>
                            {t(PACKAGE_KIND_LABELS[pkg.kind])}
                          </span>
                          <ConfigSidebarGroupSwitch
                            enabled={enabled}
                            total={total}
                            disabled={bulkBusy}
                            loading={bulkGroup === `package:${pkg.id}`}
                            label={t(packageOn ? "skills.packageSwitchOff" : "skills.packageSwitchOn", { name: pkg.name })}
                            onChange={(next) => void setPackageSkills(pkg, next)}
                          />
                        </div>
                        {!collapsed && (
                          <div className="skill-tree-children">
                            {orderSkillsByDormancy(pkg.skills).map(renderSkillRow)}
                            {pkg.extras.map((name) => (
                              <div key={`extra:${name}`} className="skill-tree-extra" title={t("skills.packageExtraTitle", { name })}>
                                <ConfigStatusDot active={packageOn} />
                                <ConfigSidebarText className="is-grow is-muted">{name}</ConfigSidebarText>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    );
                  };
                  return groups.map((group) => {
                    const visible = group.all.filter((skill) => !skill.disableModelInvocation).length;
                    const allVisible = visible === group.all.length;
                    return (
                      <div key={group.label} className="config-sidebar-group skill-tree-group">
                        <ConfigSidebarGroupLabel
                          aside={
                            <ConfigSidebarGroupSwitch
                              enabled={visible}
                              total={group.all.length}
                              disabled={bulkBusy}
                              loading={bulkGroup === group.label}
                              label={t(allVisible ? "skills.groupSwitchOn" : "skills.groupSwitchOff", { group: group.label })}
                              onChange={(enabled) => void setGroupSkills(group.label, group.all, enabled)}
                            />
                          }
                        >
                          {group.label}
                        </ConfigSidebarGroupLabel>
                        {groupStatus?.group === group.label && <ConfigSidebarGroupStatus error={groupStatus.error} />}
                        <div className="skill-tree-branch-list">
                          {group.packages.map(renderPackage)}
                          {group.skills.map(renderSkillRow)}
                        </div>
                      </div>
                    );
                  });
                })()
              )}
            </ConfigSidebarList>
            {/* Add skill button */}
            <ConfigListAction
                onClick={() => setAddMode(true)}
                active={addMode}
              >
                 {t("i18n.addSkill")}
            </ConfigListAction>
          </ConfigSidebar>

          {/* Right: detail or add panel */}
          <ConfigDetail>
            <ConfigDetailStack className="is-fill">
              {addMode ? (
              <AddSkillPanel
                cwd={cwd}
                projectResourcesLoaded={projectResourcesLoaded}
                installedPackages={{
                  global: new Set(
                    skills
                      .filter((skill) => skill.install?.scope === "global")
                      .map((skill) => skill.install!.package),
                  ),
                  project: new Set(
                    skills
                      .filter((skill) => skill.install?.scope === "project")
                      .map((skill) => skill.install!.package),
                  ),
                }}
                onInstalled={() => {
                  void loadSkills();
                }}
              />
            ) : loading ? null : selectedSkill ? (
              <SkillDetail
                key={selectedSkill.filePath}
                skill={selectedSkill}
                cwd={cwd}
                onToggle={toggle}
                toggling={toggling.has(selectedSkill.filePath)}
                saveError={saveError}
                updateStatus={
                  updateKey(selectedSkill)
                    ? updateStatuses[updateKey(selectedSkill)!]
                    : undefined
                }
                checkingUpdate={
                  updateKey(selectedSkill)
                    ? checkingUpdates.has(updateKey(selectedSkill)!)
                    : false
                }
                updating={updatingSkill === updateKey(selectedSkill)}
                updateError={updateError}
                onCheckUpdate={() => void checkForUpdates(selectedSkill)}
                onUpdate={() => void updateInstalledSkill(selectedSkill)}
              />
              ) : (
                <ConfigEmptyState>{t("i18n.selectSkill")}</ConfigEmptyState>
              )}
            </ConfigDetailStack>
          </ConfigDetail>
        </ConfigSplitView>

        {/* Footer */}
        <ConfigFooter status={
            Object.values(updateStatuses).filter(
              (status) => status.state === "update-available",
            ).length > 0 ? (
              <span style={{ fontSize: 12, color: "var(--warning)" }}>
                {
                  Object.values(updateStatuses).filter(
                    (status) => status.state === "update-available",
                  ).length
                }{" "}
                {Object.values(updateStatuses).filter(
                  (status) => status.state === "update-available",
                ).length === 1
                   ? t("i18n.update")
                   : t("i18n.updates")}
              </span>
            ) : diagnostics.length > 0 && (
              <ConfigFooterStatus
                tone={diagnostics.some((d) => d.type === "error") ? "error" : "warning"}
                summary={diagnostics.length === 1
                  ? t("plugins.diagnostic")
                  : t("plugins.diagnostics", { count: diagnostics.length })}
                details={diagnostics.map((d) => skillDiagnosticText(d, cwd, t))}
              />
            )}
        >
          {!embedded && <ConfigButton onClick={onClose}>{t("i18n.close")}</ConfigButton>}
          {skills.some((skill) => Boolean(skill.install)) && (
            <ConfigButton variant="secondary" onClick={() => void checkForUpdates()} disabled={checkingAll || updatingSkill !== null}>
              {checkingAll ? t("i18n.checking") : t("i18n.checkUpdates")}
            </ConfigButton>
          )}
        </ConfigFooter>
    </ConfigPanelShell>
  );
}
