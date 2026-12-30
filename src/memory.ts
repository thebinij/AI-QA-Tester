import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parse } from "yaml";
import { transaction } from "./db.ts";
import { listSources } from "./knowledge.ts";
import { projectDir } from "./paths.ts";
import type { Project } from "./projects.ts";
import { loadRules } from "./rules.ts";
import { containsSecret } from "./secrets.ts";
import { checkName, need } from "./types.ts";

export const HEADINGS = ["Navigation", "Steps", "Fixtures", "Teardown", "Traps"];
/** app.md is the overview of the whole app: what it is for, who uses it, and how its parts work together. */
export const APP_HEADINGS = ["Purpose", "Roles", "Flows", "Navigation", "Traps"];
const MAX_LINES = 150;
const MAX_FACT = 300;
const NEARLY_FULL = 0.8;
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
  const files = existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith(".md")).toSorted() : [];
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

const today = () => new Date().toISOString().slice(0, 10);
const pathOf = (project: string, name: string) => join(dirOf(project), name === "app" ? "app.md" : `modules/${checkName("module name", name)}.md`);
const lineCount = (text: string) => text.trimEnd().split("\n").length;
const same = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\p{M}]+/gu, " ").trim();

/** A line written by addFact or fixFact: "- text [source, date]". Other lines have no source and date. */
type Fact = { line: number; text: string; from?: string; date?: string };
function facts(file: string): Fact[] {
  const lines = file.split("\n");
  const start = lines[0] === "---" ? lines.indexOf("---", 1) + 1 : 0;
  return lines.flatMap((raw, line) => {
    if (line < start || !raw.trim() || raw.startsWith("#")) return [];
    const [, text, from, date] = /^\s*(?:- )?(.*?)(?: \[([^[\],]+), (\d{4}-\d{2}-\d{2})\])?$/.exec(raw)!;
    return [{ line, text: text!, ...(from && { from, date }) }];
  });
}

function factLine(project: Project, text: string, from: string): string {
  const fact = text.replace(/\s+/g, " ").trim();
  need(fact, "The fact is empty.");
  need(fact.length <= MAX_FACT, `One fact is at most ${MAX_FACT} characters. Shorten it, or split it.`);
  need(from === "app" || from === "owner" || listSources(project.name).some(s => from === `knowledge:${s.id}`), `--from must be app (seen in the app), owner, or knowledge:<id>. See: qa knowledge list ${project.name}`);
  return `- ${fact} [${from}, ${today()}]`;
}

function open(project: Project, name: string): string {
  const path = pathOf(project.name, name);
  need(existsSync(path), `Nothing is known about ${name} yet. Add a fact: qa memory add ${project.name} ${name} <heading> <fact>`);
  return readFileSync(path, "utf8");
}
function find(file: string, part: string): Fact {
  need(part.trim(), "Give a part of the fact, as it is written in the memory.");
  const found = facts(file).filter(f => f.text.includes(part.trim()));
  need(found.length, `No fact contains "${part}". See: qa memory show`);
  const [fact] = found.length > 1 ? found.filter(f => f.text === part.trim()) : found;
  need(fact, `${found.length} facts contain "${part}". Give a longer part:\n${found.map(f => `  ${f.text}`).join("\n")}`);
  return fact;
}
/** Every fact with its heading, for showing and editing. */
export const listFacts = (project: string) => existingMemory(project).flatMap(({ name }) => {
  const file = readFileSync(pathOf(project, name), "utf8"), lines = file.split("\n");
  return facts(file).map(f => ({ ...f, module: name, heading: lines.slice(0, f.line).findLast(l => l.startsWith("## "))?.slice(3).trim() ?? "" }));
});

/** Facts that mention another module as [[module]]. */
export const linksOf = (project: string) => listFacts(project).flatMap(f => [...f.text.matchAll(/\[\[([a-z0-9-]+)\]\]/g)].map(m => ({ module: f.module, to: m[1]!, text: f.text })));

/** Every memory file, the overview first, without the block at its top. */
export function existingMemory(project: string): { name: string; text: string }[] {
  const dir = join(dirOf(project), "modules");
  const names = ["app", ...(existsSync(dir) ? readdirSync(dir).filter(f => f.endsWith(".md")).map(f => f.slice(0, -3)).toSorted() : [])];
  return names.filter(n => existsSync(pathOf(project, n))).map(name => ({ name, text: readFileSync(pathOf(project, name), "utf8").replace(/^---\n[\s\S]*?\n---\n/, "") }));
}
const seenToday = (file: string) => file.replace(/^(---\n[\s\S]*?\nlast_verified: ).*$/m, `$1${today()}`);

/** Adds one fact under a heading. Returns false if the file already says it. */
export function addFact(db: DatabaseSync, project: Project, name: string, heading: string, text: string, from: string, about = name): boolean {
  const headings = name === "app" ? APP_HEADINGS : HEADINGS;
  need(headings.includes(heading), `Use one of these headings: ${headings.join(", ")}.`);
  const added = factLine(project, text, from);
  const path = pathOf(project.name, name);
  const file = existsSync(path) ? readFileSync(path, "utf8")
    : (name === "app" ? "" : `---\nmodule: ${name}\nabout: ${JSON.stringify(about)}\nlast_verified: ${today()}\nenvironment: ${Object.keys(project.environments)[0]}\n---\n`) + headings.map(h => `## ${h}\n`).join("");
  if (facts(file).some(f => same(f.text) === same(text))) return false;
  const lines = file.trimEnd().split("\n");
  let at = lines.findIndex(l => l.trimEnd() === `## ${heading}`);
  if (at < 0) at = lines.push(`## ${heading}`) - 1;
  const next = lines.findIndex((l, i) => i > at && l.startsWith("## "));
  let end = next < 0 ? lines.length : next;
  while (!lines[end - 1]!.trim()) end--;
  lines.splice(end, 0, added);
  need(lines.length <= MAX_LINES, `The memory of ${name} is full (${MAX_LINES} lines), so nothing was saved. Merge or remove facts first: qa memory fix, qa memory forget. See: qa memory review ${project.name}`);
  saveMemory(db, project, name, seenToday(lines.join("\n")));
  return true;
}

/** Replaces one fact. The same text again confirms it. Without a new text it is removed. The old file stays in memory_history. */
export function fixFact(db: DatabaseSync, project: Project, name: string, part: string, text?: string, from = "app"): string {
  const file = open(project, name);
  const old = find(file, part);
  need(old.from !== "owner" || from === "owner", `The developer said this: "${old.text}". Ask them before changing it. If they agree, add --from owner.`);
  const lines = file.split("\n");
  lines.splice(old.line, 1, ...(text === undefined ? [] : [factLine(project, text, from)]));
  saveMemory(db, project, name, seenToday(lines.join("\n")));
  return old.text;
}

/** What to clean up or learn next. The program only finds it: the agent looks at the app or the document, and decides. */
export function reviewMemory(project: Project, now = new Date()): string[] {
  const { name } = project;
  const files = existingMemory(name).map(m => m.name);
  const sources = listSources(name);
  const out: string[] = [];
  const seen = new Map<string, string>(), used = new Set<string>();
  const list = (all: Fact[]) => all.slice(0, 5).map(f => `\n    ${f.text}`).join("") + (all.length > 5 ? `\n    and ${all.length - 5} more` : "");
  for (const file of files) {
    const text = readFileSync(pathOf(name, file), "utf8");
    const all = facts(text);
    if (lineCount(text) >= MAX_LINES * NEARLY_FULL) out.push(`${file} is nearly full (${lineCount(text)} of ${MAX_LINES} lines): merge facts that belong together, forget what no test needs`);
    const old = all.filter(f => f.date && f.from !== "owner" && now.getTime() - Date.parse(f.date) > STALE_DAYS * 86_400_000);
    if (old.length) out.push(`${file}: not confirmed for over ${STALE_DAYS} days, look at the app again:${list(old)}`);
    const outdated = all.filter(f => sources.some(s => f.from === `knowledge:${s.id}` && s.changed && f.date! < s.changed));
    if (outdated.length) out.push(`${file}: the document changed since, compare again:${list(outdated)}`);
    const gone = all.filter(f => f.from?.startsWith("knowledge:") && !sources.some(s => f.from === `knowledge:${s.id}`));
    if (gone.length) out.push(`${file}: the document is no longer there:${list(gone)}`);
    for (const f of all) {
      if (f.from) used.add(f.from);
      const key = same(f.text);
      if (seen.has(key)) out.push(`${file}: also written in ${seen.get(key)}, keep one: ${f.text}`);
      else if (key) seen.set(key, file);
    }
  }
  for (const s of sources.filter(x => x.kind === "tutorial" && !used.has(`knowledge:${x.id}`))) out.push(`Nothing learned yet from the tutorial ${s.id}: qa knowledge show ${name} ${s.id}`);
  for (const l of linksOf(name)) if (!files.includes(l.to)) out.push(`${l.module}: links to ${l.to}, about which nothing is known yet: ${l.text}`);
  if (!files.includes("app")) out.push(`No overview of the app yet: qa memory add ${name} app Purpose <fact>`);
  for (const module of Object.keys(loadRules(name).modules).filter(m => !files.includes(m))) out.push(`Nothing known yet about the module ${module}`);
  return out;
}
