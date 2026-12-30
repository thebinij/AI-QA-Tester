import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { parse, stringify } from "yaml";
import { projectDir } from "./paths.ts";
import { getSecrets } from "./secrets.ts";
import { checkName, need } from "./types.ts";

export type Project = {
  name: string;
  environments: Record<string, { url: string; production?: boolean }>;
  roles: string[];
  login: { username: string; password: string; submit: string };
  api_prefix: string[];
  video: "all" | "fail" | "off";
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
  checkName("project name", p.name);
  need(p.environments && Object.keys(p.environments).length, "project.yaml: add at least one environment.");
  for (const [env, { url }] of Object.entries(p.environments)) {
    checkName("environment", env);
    checkUrl(url);
  }
  need(Array.isArray(p.roles) && p.roles.length && p.roles.every(r => ROLE.test(r)), "project.yaml: roles must be lowercase names, for example admin.");
  need(p.login?.username && p.login.password && p.login.submit, "project.yaml: login needs username, password and submit labels.");
  need(Array.isArray(p.api_prefix) && p.api_prefix.every(a => typeof a === "string" && a.startsWith("/")), "project.yaml: api_prefix must be a list of paths starting with /.");
  need(p.session_api === undefined || (Array.isArray(p.session_api) && p.session_api.every(a => typeof a === "string" && /^\/[^/*]/.test(a))), "project.yaml: session_api must be a list of paths starting with /, for example /api/token/refresh.");
  need(["all", "fail", "off"].includes(p.video), "project.yaml: video must be all, fail or off.");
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
  const project = checkProject(parse(readFileSync(file, "utf8")));
  need(project.name === name, `project.yaml: name must be ${name}, the folder name.`);
  return project;
}

/** Roles without a stored username and password. Names only, never values. */
export function missingRoles(project: Project, env: string): string[] {
  need(project.environments[env], `Unknown environment ${env}. Known: ${Object.keys(project.environments).join(", ")}`);
  const stored = getSecrets(project.name, env);
  return project.roles.filter(role => !stored[role]);
}
