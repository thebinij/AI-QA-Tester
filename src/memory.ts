import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parse } from "yaml";
import { transaction } from "./db.ts";
import { projectDir } from "./paths.ts";
import type { Project } from "./projects.ts";
import { containsSecret } from "./secrets.ts";
import { checkName, need } from "./types.ts";

export const HEADINGS = ["Navigation", "Steps", "Fixtures", "Teardown", "Traps"];
const MAX_LINES = 150;
const STALE_DAYS = 30;

type FrontMatter = { module: string; about: string; last_verified: string; environment: string };
const dirOf = (project: string) => join(projectDir(project), "memory");

function frontMatter(text: string): FrontMatter {
  const block = /^---\n([\s\S]*?)\n---\n/.exec(text)?.[1];
  need(block, "Memory file must start with a --- block: module, about, last_verified, environment.");
  const meta = parse(block) as FrontMatter;
  for (const key of ["module", "about", "last_verified", "environment"] as const)
    need(typeof meta?.[key] === "string" && meta[key].trim(), `Memory file: ${key} is missing.`);
  need(!Number.isNaN(Date.parse(meta.last_verified)), "Memory file: last_verified must be a date, for example 2026-01-31.");
  return meta;
}

/** Saves one module file, or app.md, after checking it. The old version goes to memory_history. */
export function saveMemory(db: DatabaseSync, project: Project, name: string, input: string): string {
  const text = input.replaceAll("\r\n", "\n").trimEnd() + "\n";
  need(text.split("\n").length - 1 <= MAX_LINES, `Memory file is over ${MAX_LINES} lines: shorten it.`);
  need(!containsSecret(text, project.name, Object.keys(project.environments)), "Memory file contains a stored username or password. Remove it.");
  let file = "app.md";
  if (name !== "app") {
    checkName("module name", name);
    need(frontMatter(text).module === name, `Memory file: module must be ${name}.`);
    for (const h of HEADINGS) need(new RegExp(`^## ${h}\\s*$`, "m").test(text), `Memory file: heading "## ${h}" is missing.`);
    file = `modules/${name}.md`;
  }
  const dir = dirOf(project.name);
  const path = join(dir, file);
  mkdirSync(join(dir, "modules"), { recursive: true });
  transaction(db, () => {
    if (existsSync(path))
      db.prepare("INSERT INTO memory_history (project, file, body, replaced_at) VALUES (?, ?, ?, ?)")
        .run(project.name, file, readFileSync(path, "utf8"), new Date().toISOString());
    writeFileSync(path, text);
  });
  writeFileSync(join(dir, "INDEX.md"), index(project.name));
  return path;
}

function index(project: string): string {
  const dir = join(dirOf(project), "modules");
  const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith(".md")).sort() : [];
  const lines = files.map(f => {
    const meta = frontMatter(readFileSync(join(dir, f), "utf8"));
    return `- ${meta.module}: ${meta.about} (verified ${meta.last_verified}, ${meta.environment})`;
  });
  return `# Modules\n${lines.join("\n")}\n`;
}

/** What a run reads: the index, app.md and only the modules it needs. */
export function readMemory(project: string, modules: string[], now = new Date()): string {
  const dir = dirOf(project);
  const parts = [index(project)];
  if (existsSync(join(dir, "app.md"))) parts.push(readFileSync(join(dir, "app.md"), "utf8"));
  for (const name of modules) {
    const path = join(dir, "modules", `${checkName("module name", name)}.md`);
    if (!existsSync(path)) { parts.push(`# ${name}\nNothing known yet.\n`); continue; }
    const text = readFileSync(path, "utf8");
    const days = (now.getTime() - Date.parse(frontMatter(text).last_verified)) / 86_400_000;
    parts.push((days > STALE_DAYS ? `NOTE: ${name} was last verified over ${STALE_DAYS} days ago. It may be outdated, check first.\n` : "") + text);
  }
  return parts.join("\n");
}
