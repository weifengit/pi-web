"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ADDED_PROJECTS_KEY, addAddedProject, parseAddedProjects, removeAddedProject, type AddedProject } from "@/lib/added-projects";

function loadSaved(): AddedProject[] {
  try {
    return parseAddedProjects(window.localStorage.getItem(ADDED_PROJECTS_KEY));
  } catch {
    return [];
  }
}

/**
 * Project folders the user added to the top bar's switch list, kept in this
 * browser (localStorage). After a reload each saved folder is validated again
 * through /api/cwd/validate: that re-allows its root on the server (an
 * in-memory grant) and marks a folder that is gone, instead of offering a
 * switch that cannot open.
 */
export function useAddedProjects() {
  const [projects, setProjects] = useState<AddedProject[]>([]);
  const [loaded, setLoaded] = useState(false);
  const validatedRef = useRef(false);

  useEffect(() => {
    const initial = loadSaved();
    setProjects(initial);
    setLoaded(true);
    if (!initial.length || validatedRef.current) return;
    validatedRef.current = true;
    let cancelled = false;
    void Promise.all(initial.map(async (entry): Promise<{ checked: AddedProject; from: string }> => {
      try {
        const response = await fetch("/api/cwd/validate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cwd: entry.cwd }),
        });
        const data = await response.json().catch(() => ({})) as { cwd?: string; projectRoot?: string; projectKey?: string };
        if (!response.ok || !data.cwd || !data.projectRoot || !data.projectKey) {
          return { checked: { ...entry, missing: true }, from: entry.cwd };
        }
        return {
          checked: {
            cwd: data.cwd,
            root: data.projectRoot,
            key: data.projectKey,
            name: entry.name || (data.projectRoot.split(/[\\/]+/).filter(Boolean).pop() ?? data.projectRoot),
          },
          from: entry.cwd,
        };
      } catch {
        return { checked: { ...entry, missing: true }, from: entry.cwd };
      }
    })).then((answers) => {
      if (cancelled) return;
      const byCwd = new Map(answers.map((answer) => [answer.from, answer.checked]));
      setProjects((current) => {
        const next = current.map((entry) => byCwd.get(entry.cwd) ?? entry);
        return parseAddedProjects(JSON.stringify(next));
      });
    });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    if (!loaded) return;
    try {
      window.localStorage.setItem(ADDED_PROJECTS_KEY, JSON.stringify(projects.map(({ cwd, root, key, name, missing }) => ({
        cwd, root, key, name, ...(missing ? { missing: true } : {}),
      }))));
    } catch {
      // Persistence is best-effort.
    }
  }, [projects, loaded]);

  const addProject = useCallback((target: { cwd: string; root: string; key: string }) => {
    setProjects((current) => addAddedProject(current, target));
  }, []);

  const removeProject = useCallback((key: string) => {
    setProjects((current) => removeAddedProject(current, key));
  }, []);

  return { projects, addProject, removeProject };
}
