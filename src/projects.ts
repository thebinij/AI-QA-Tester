import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parse, parseDocument, stringify } from "yaml";
import { approve, isApproved } from "./approvals.ts";
import { closeAllBrowsers } from "./browser.ts";
import { transaction } from "./db.ts";
import { projectDir, workspace } from "./paths.ts";
import { getSecrets, removeSecrets } from "./secrets.ts";
import { checkName, need, UserError } from "./types.ts";

export type Project = {
  name: string;
  environments: Record<string, { url: string; production?: boolean }>;
  roles: string[];
  login: { username: string; password: string; submit: string };
  api_prefix: string[];
  video: "all" | "fail" | "off";
  /** Sharp is the default. Small videos have half the pixels. */
  video_quality?: "sharp" | "small";
  /** Write requests that only keep the login alive, such as a token refresh. Allowed when writes are blocked. */
  session_api?: string[];
};

const ROLE = /^[a-z0-9][a-z0-9_-]*$/;
const LOCAL = new Set(["localhost", "127.0.0.1", "[::1]"]);

function checkUrl(url: string) {
  const parsed = URL.canParse(url) ? new URL(url) : undefined;
  need(parsed && (parsed.protocol === "https:" || (parsed.protocol === "http:" && LOCAL.has(parsed.hostname))),
    `URL must start with https:// (http:// only for localhost): ${url}`);
  need(!parsed.username && !parsed.password, "Do not put credentials in the URL.");
}

export function checkProject(p: Project): Project {
  need(p && typeof p === "object", "project.yaml is empty.");
  checkName("project name", p.name);
  need(p.environments && Object.keys(p.environments).length, "project.yaml: add at least one environment.");
  for (const [env, settings] of Object.entries(p.environments)) {
    checkName("environment", env);
    checkUrl(settings?.url);
  }
  need(Array.isArray(p.roles) && p.roles.length && p.roles.every(r => ROLE.test(r)), "project.yaml: roles must be lowercase names, for example admin.");
  need(p.login?.username && p.login.password && p.login.submit, "project.yaml: login needs username, password and submit labels.");
  need(Array.isArray(p.api_prefix) && p.api_prefix.every(a => typeof a === "string" && a.startsWith("/")), "project.yaml: api_prefix must be a list of paths starting with /.");
  need(p.session_api === undefined || (Array.isArray(p.session_api) && p.session_api.every(a => typeof a === "string" && /^\/[^/*]/.test(a))), "project.yaml: session_api must be a list of paths starting with /, for example /api/token/refresh.");
  need(["all", "fail", "off"].includes(p.video), "project.yaml: video must be all, fail or off.");
  need(p.video_quality === undefined || ["sharp", "small"].includes(p.video_quality), "project.yaml: video_quality must be sharp or small.");
  return p;
}

export function addProject(db: DatabaseSync, name: string, env: string, url: string, roles: string[]): string {
  const dir = projectDir(name);
  need(!existsSync(join(dir, "project.yaml")), `Project ${name} already exists: ${dir}`);
  const project = checkProject({
    name,
    environments: { [env]: { url, ...(env === "production" && { production: true }) } },
    roles,
    login: { username: "Email", password: "Password", submit: "Log in" },
    api_prefix: ["/api"],
    video: "all",
  });
  for (const folder of ["memory/modules", "knowledge/originals", "knowledge/text", "releases/inbox", "releases/plans", "replays", "drafts", "reports"])
    mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, "rules.yaml"), "version: 1\nmodules: {}\nrules: []\nguidance: []\nnever_run: []\n");
  writeFileSync(join(dir, "knowledge/sources.yaml"), "[]\n");
  db.prepare("INSERT OR IGNORE INTO projects VALUES (?, ?)").run(name, new Date().toISOString());
  writeFileSync(join(dir, "project.yaml"), stringify(project));
  return dir;
}

export function loadProject(name: string): Project {
  const file = join(projectDir(name), "project.yaml");
  need(existsSync(file), `No project named ${name}. Run: qa project add ${name}`);
  let data: Project;
  try { data = parse(readFileSync(file, "utf8")); } catch (e) { throw new UserError(`project.yaml: ${(e as Error).message}`); }
  const project = checkProject(data);
  need(project.name === name, `project.yaml: name must be ${name}, the folder name.`);
  return project;
}

/** The settings that decide where the password goes, what may be changed, and which API calls count as proof. */
export const protectedSettings = (p: Project, env: string) =>
  ({ url: p.environments[env]!.url, production: p.environments[env]!.production === true, login: p.login, api_prefix: p.api_prefix, session_api: p.session_api ?? [] });
export const settingsApproved = (db: DatabaseSync, p: Project, env: string) => isApproved(db, p.name, "settings", env, protectedSettings(p, env));
export const approveSettings = (db: DatabaseSync, p: Project, env: string) => approve(db, p.name, "settings", env, protectedSettings(p, env));
export const needSettings = (db: DatabaseSync, p: Project, env: string) =>
  need(settingsApproved(db, p, env), `The settings of ${p.name} on ${env} are not approved, or they changed. The developer runs: qa project approve ${p.name}`);

const needNoRun = (db: DatabaseSync, name: string) =>
  need(!db.prepare("SELECT 1 FROM runs WHERE project = ? AND status = 'running'").get(name), `A run of ${name} is active. Finish or stop it first.`);

/** Changes project.yaml and keeps the comments in it. */
export function changeProject(db: DatabaseSync, name: string, change: (p: Project) => void) {
  needNoRun(db, name);
  const before = loadProject(name);
  const after = structuredClone(before);
  change(after);
  if (!after.session_api?.length && !before.session_api) delete after.session_api;
  checkProject(after);
  const file = join(projectDir(name), "project.yaml");
  const doc = parseDocument(readFileSync(file, "utf8"));
  const set = (path: string[], was: unknown, now: unknown) => {
    if (JSON.stringify(was) === JSON.stringify(now)) return;
    if (was && now && typeof was === "object" && typeof now === "object" && !Array.isArray(now))
      for (const [key, value] of Object.entries(now)) set([...path, key], (was as Record<string, unknown>)[key], value);
    else doc.setIn(path, doc.createNode(now));
  };
  set([], before, after);
  writeFileSync(file, doc.toString());
}

/** Moves a project out of the workspace, with a copy of the database, and forgets it. Its passwords are erased. */
export async function removeProject(db: DatabaseSync, name: string): Promise<string> {
  const dir = projectDir(name);
  need(existsSync(dir) || db.prepare("SELECT 1 FROM projects WHERE name = ?").get(name), `No project named ${name}. See: qa project list`);
  needNoRun(db, name);
  await closeAllBrowsers(name);
  const kept = join(workspace(), "removed", `${name}-${new Date().toISOString().replace(/\D/g, "")}`);
  mkdirSync(kept, { recursive: true, mode: 0o700 });
  db.prepare("VACUUM INTO ?").run(join(kept, "qa.db"));
  transaction(db, () => {
    needNoRun(db, name);
    for (const table of ["runs", "approvals", "releases", "memory_history", "knowledge_text", "ways"]) db.prepare(`DELETE FROM ${table} WHERE project = ?`).run(name);
    db.prepare("DELETE FROM projects WHERE name = ?").run(name);
    if (existsSync(dir)) renameSync(dir, join(kept, "project"));
  });
  removeSecrets(name);
  return kept;
}

/** Roles without a stored username and password. Names only, never values. */
export function missingRoles(project: Project, env: string): string[] {
  need(project.environments[env], `Unknown environment ${env}. Known: ${Object.keys(project.environments).join(", ")}`);
  const stored = getSecrets(project.name, env);
  return project.roles.filter(role => !stored[role]);
}
