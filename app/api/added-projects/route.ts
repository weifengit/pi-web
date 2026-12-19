import { NextResponse } from "next/server";
import { statSync } from "node:fs";
import { isAbsolute, resolve } from "node:path";
import { addAddedProject, removeAddedProject } from "@/lib/added-projects";
import { readAddedProjects, writeAddedProjects } from "@/lib/added-projects-store";
import { errorMessage } from "@/lib/errors";
import { allowFileRoot } from "@/lib/file-access";
import { isHomeRelative } from "@/lib/directory-browser";
import { projectIdentityKey } from "@/lib/project-identity";
import { projectNameOf } from "@/lib/session-tree";
import { resolveProject } from "@/lib/worktree";
import { runtimeHome } from "@/lib/runtime-home";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

function normalizeCwd(cwd: string): string {
  if (cwd === "~") return runtimeHome();
  if (isHomeRelative(cwd)) return resolve(runtimeHome(), cwd.slice(2));
  return isAbsolute(cwd) ? cwd : resolve(cwd);
}

// GET /api/added-projects -> { projects }: folders added to the project switch list, from the agent dir.
export async function GET() {
  const projects = readAddedProjects();
  for (const project of projects) allowFileRoot(project.cwd);
  return NextResponse.json({ projects }, { headers: NO_STORE });
}

// POST /api/added-projects - body { action: "add", cwd } or { action: "remove", key }.
export async function POST(req: Request) {
  try {
    const body = await req.json().catch(() => null) as Record<string, unknown> | null;
    if (!body || typeof body !== "object") return NextResponse.json({ error: "Expected a JSON object" }, { status: 400 });
    const current = readAddedProjects();
    if (body.action === "remove") {
      const key = typeof body.key === "string" ? body.key.trim() : "";
      if (!key) return NextResponse.json({ error: "key is required" }, { status: 400 });
      writeAddedProjects(removeAddedProject(current, key));
      return NextResponse.json({ ok: true }, { headers: NO_STORE });
    }
    if (body.action === "add") {
      const raw = typeof body.cwd === "string" ? body.cwd.trim() : "";
      if (!raw) return NextResponse.json({ error: "cwd is required" }, { status: 400 });
      const cwd = normalizeCwd(raw);
      let stat;
      try {
        stat = statSync(cwd);
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") return NextResponse.json({ error: "Path not found" }, { status: 404 });
        return NextResponse.json({ error: errorMessage(error) }, { status: 400 });
      }
      if (!stat.isDirectory()) return NextResponse.json({ error: "Path is not a directory" }, { status: 400 });
      allowFileRoot(cwd);
      const project = await resolveProject(cwd);
      const root = project.projectRoot;
      const key = projectIdentityKey(root);
      const next = addAddedProject(current, { cwd, root, key });
      writeAddedProjects(next);
      const projectEntry = next.find((entry) => entry.key === key);
      return NextResponse.json({ ok: true, project: projectEntry ?? { cwd, root, key, name: projectNameOf(root) } }, { headers: NO_STORE });
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (error) {
    return NextResponse.json({ error: errorMessage(error) }, { status: 500 });
  }
}
