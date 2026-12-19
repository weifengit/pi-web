"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ADDED_PROJECTS_KEY, addAddedProject, parseAddedProjects, removeAddedProject, type AddedProject } from "@/lib/added-projects";

async function addOnServer(cwd: string): Promise<AddedProject | null> {
  try {
    const response = await fetch("/api/added-projects", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "add", cwd }),
    });
    if (!response.ok) return null;
    const body = await response.json() as { project?: AddedProject };
    return body.project ?? null;
  } catch {
    return null;
  }
}

/**
 * Project folders added to the top bar's switch list. The list lives in the
 * agent dir (`GET/POST /api/added-projects`), so its folders are allowed for
 * files and previews right after a restart without waiting for a validation
 * round trip; folders saved in localStorage by older builds are migrated once.
 */
export function useAddedProjects() {
  const [projects, setProjects] = useState<AddedProject[]>([]);
  const migratedRef = useRef(false);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      let serverProjects: AddedProject[] = [];
      try {
        const response = await fetch("/api/added-projects", { cache: "no-store" });
        if (response.ok) {
          const body = await response.json() as { projects?: AddedProject[] };
          serverProjects = Array.isArray(body.projects) ? body.projects : [];
        }
      } catch {
        // Server list unavailable: keep whatever local storage holds.
      }
      if (cancelled) return;
      if (serverProjects.length === 0 && !migratedRef.current) {
        migratedRef.current = true;
        let local: AddedProject[] = [];
        try {
          local = parseAddedProjects(window.localStorage.getItem(ADDED_PROJECTS_KEY));
        } catch {
          local = [];
        }
        const migrated: AddedProject[] = [];
        for (const entry of local) {
          const added = await addOnServer(entry.cwd);
          if (added) migrated.push(added);
        }
        if (cancelled) return;
        if (migrated.length > 0) {
          try { window.localStorage.removeItem(ADDED_PROJECTS_KEY); } catch { /* storage optional */ }
          setProjects(migrated);
          return;
        }
      }
      setProjects(serverProjects);
    })();
    return () => { cancelled = true; };
  }, []);

  const addProject = useCallback(async (target: { cwd: string; root: string; key: string }) => {
    const added = await addOnServer(target.cwd);
    if (added) {
      setProjects((current) => [...current.filter((entry) => entry.key !== added.key), added]);
      return;
    }
    setProjects((current) => addAddedProject(current, target));
  }, []);

  const removeProject = useCallback(async (key: string) => {
    setProjects((current) => removeAddedProject(current, key));
    try {
      await fetch("/api/added-projects", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "remove", key }),
      });
    } catch {
      // The list refreshes on the next load.
    }
  }, []);

  return { projects, addProject, removeProject };
}
