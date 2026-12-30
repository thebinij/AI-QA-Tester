import type { DatabaseSync } from "node:sqlite";
import { brief } from "./brief.ts";
import { count, escapeHtml as e, when } from "./html.ts";
import { addFact, APP_HEADINGS, fixFact, HEADINGS, listFacts, reviewMemory } from "./memory.ts";
import { addProject, changeProject, loadProject, missingRoles, removeProject, settingsApproved, type Project } from "./projects.ts";
import { loadRules } from "./rules.ts";
import { need, UserError } from "./types.ts";
import { forgetWay, listWays } from "./ways.ts";

type Page = { title: string; body: string };
export const HOME = `<p><a href="/">All projects</a></p>`;
const text = (form: URLSearchParams, name: string) => (form.get(name) ?? "").trim();
const list = (form: URLSearchParams, name: string) => text(form, name).split(",").map(s => s.trim()).filter(Boolean);
const field = (name: string, label: string, value: string, hint = "", attributes = "required") =>
  `<label>${e(label)}<input name="${e(name)}" value="${e(value)}" autocomplete="off" ${attributes}>${hint ? `<small>${hint}</small>` : ""}</label>`;
const problem = (message?: string) => message ? `<p class="FAIL" role="alert">${e(message)}</p>` : "";

export function newProject(form = new URLSearchParams(), message?: string): Page {
  const value = (name: string, other = "") => form.get(name) ?? other;
  return { title: "Add a project", body: `${HOME}<h1>Add a project</h1>${problem(message)}<form method="post" action="/new">
${field("name", "Project name", value("name"), "Lowercase letters, digits and hyphens, for example shop")}
${field("url", "Address of the app", value("url"), "Use a test environment, for example https://uat.example.com")}
${field("env", "Environment name", value("env", "uat"))}
${field("roles", "Roles to test as", value("roles", "admin"), "Separate with commas")}
<button class="main">Add project</button></form>
<p class="muted">The next page shows the command that stores the test password. Passwords are typed only in your terminal.</p>` };
}

export function createProject(db: DatabaseSync, form: URLSearchParams): string {
  const name = text(form, "name");
  addProject(db, name, text(form, "env"), text(form, "url"), list(form, "roles"));
  return name;
}

/** Settings of a project. If its file cannot be read, the page still offers to delete the project. */
export function settings(db: DatabaseSync, name: string, form?: URLSearchParams, message?: string): Page {
  let project: Project | undefined;
  try { project = loadProject(name); } catch (err) {
    if (!(err instanceof UserError)) throw err;
    message ??= err.message;
  }
  return { title: `Settings: ${name}`, body: `${HOME}<h1>${e(name)}: settings</h1>${problem(message)}${project ? pending(db, project) + edit(project, form) : ""}
<section><h2>Delete this project</h2><p>It moves to the <code>removed</code> folder of your workspace, with its results and a copy of the database. Its stored test passwords are erased.</p>
<form method="post" action="/project/${e(name)}/delete">${field("confirm", `Type ${name} to confirm`, "")}<button class="danger">Delete project</button></form></section>` };
}

function pending(db: DatabaseSync, p: Project): string {
  const envs = Object.keys(p.environments).filter(env => !settingsApproved(db, p, env));
  return envs.length ? `<section><h2>Not approved yet</h2><p>Nobody can log in or test on ${e(envs.join(", "))} until you approve these settings. Run in a terminal: <code>qa project approve ${e(p.name)}</code></p></section>` : "";
}

function edit(p: Project, form?: URLSearchParams): string {
  const value = (name: string, saved: string) => form?.get(name) ?? saved;
  const envs = Object.entries(p.environments);
  const pick = (name: string, label: string, saved: string, values: Record<string, string>) =>
    `<label>${label}<select name="${name}">${Object.entries(values).map(([key, what]) => `<option value="${key}"${key === value(name, saved) ? " selected" : ""}>${what}</option>`).join("")}</select></label>`;
  const missing = envs.flatMap(([env]) => missingRoles(p, env).map(role => `<li>${e(role)} on ${e(env)}: <code>qa secret set ${e(p.name)} ${e(env)} ${e(role)}</code></li>`));
  return `<section><h2>Test passwords</h2>${missing.length ? `<p>Missing. Run in a terminal:</p><ul>${missing.join("")}</ul>` : `<p>All stored. To change one: <code>qa secret set ${e(p.name)} &lt;env&gt; &lt;role&gt;</code></p>`}</section>
<form method="post" action="/project/${e(p.name)}/"><section><h2>App</h2>
${envs.map(([env, { url, production }]) => field(`url.${env}`, `Address on ${env}`, value(`url.${env}`, url), production ? "Production: tests never change data here" : "")).join("")}
${field("roles", "Roles to test as", value("roles", p.roles.join(", ")), "Separate with commas")}
<details${form?.get("new_env") || form?.get("new_url") ? " open" : ""}><summary>Add an environment</summary>${field("new_env", "Name", value("new_env", ""), "", "")}${field("new_url", "Address", value("new_url", ""), "", "")}</details></section>
<section><h2>Login page</h2><p class="muted">AI-QA finds the login form by itself. These labels matter only if a page has several forms, or logs in on another address.</p>
${field("username", "Username field", value("username", p.login.username))}${field("password", "Password field", value("password", p.login.password))}${field("submit", "Login button", value("submit", p.login.submit))}</section>
<section><h2>Testing</h2>
${pick("video", "Keep videos of", p.video, { all: "every case", fail: "cases that did not pass", off: "no case" })}
${pick("video_quality", "Video quality", p.video_quality ?? "sharp", { sharp: "sharp (1280 x 720)", small: "small files (960 x 540)" })}
${field("api_prefix", "API paths start with", value("api_prefix", p.api_prefix.join(", ")), "Separate with commas", "")}
${field("session_api", "Paths that only keep the login alive", value("session_api", (p.session_api ?? []).join(", ")), "Requests to these paths are always allowed, for example /api/token/refresh", "")}</section>
<button class="main">Save settings</button></form>`;
}

export function saveSettings(db: DatabaseSync, name: string, form: URLSearchParams) {
  changeProject(db, name, p => {
    for (const [env, settings] of Object.entries(p.environments)) settings.url = text(form, `url.${env}`);
    const env = text(form, "new_env"), url = text(form, "new_url");
    need(Boolean(env) === Boolean(url), "A new environment needs a name and an address.");
    need(!env || !Object.hasOwn(p.environments, env), `Environment ${env} already exists.`);
    if (env) p.environments[env] = { url, ...(env === "production" && { production: true }) };
    p.roles = list(form, "roles");
    p.login = { username: text(form, "username"), password: text(form, "password"), submit: text(form, "submit") };
    p.api_prefix = list(form, "api_prefix");
    p.session_api = list(form, "session_api");
    p.video = text(form, "video") as Project["video"];
    if (form.has("video_quality")) p.video_quality = text(form, "video_quality") as Project["video_quality"];
  });
}

export async function deleteProject(db: DatabaseSync, name: string, form: URLSearchParams) {
  need(text(form, "confirm") === name, `Type ${name} to delete it. Nothing was deleted.`);
  await removeProject(db, name);
}

/** What the agent is told before it works. Each entry can be changed here, and then counts as the developer's word. */
export function memoryPage(db: DatabaseSync, name: string, form?: URLSearchParams, message?: string): Page {
  const project = loadProject(name), rules = loadRules(name), all = listFacts(name), ways = listWays(db, name), review = reviewMemory(project);
  const modules = ["app", ...new Set([...Object.keys(rules.modules), ...all.map(f => f.module), ...ways.map(w => w.module)].filter(m => m !== "app").sort())];
  const action = `method="post" action="/project/${e(name)}/memory"`;
  const pick = (key: string, values: string[]) => values.map(v => `<option${form?.get(key) === v ? " selected" : ""}>${e(v)}</option>`).join("");
  const source = (from: string) => e(from === "owner" ? "you" : from === "app" || from === "observed" ? "seen in the app" : from);
  // a refused change keeps its text and shows the reason beside it
  const refused = message && form?.get("do") === "save" ? all.find(f => f.module === form.get("module") && f.text === form.get("part")) : undefined;
  const adding = message && form?.get("do") === "add" ? form.get("module") : undefined;
  const fact = (f: (typeof all)[number]) => `<form class="fact" ${action}>${f === refused ? problem(message) : ""}<input type="hidden" name="module" value="${e(f.module)}"><input type="hidden" name="part" value="${e(f.text)}">
<label>${e(f.heading)}<textarea name="text" rows="2" required${f === refused ? " autofocus" : ""}>${e(f === refused ? form!.get("text") : f.text)}</textarea><small>${f.from ? `From: ${source(f.from)}, ${e(f.date)}` : ""}</small></label><button name="do" value="save">Save</button><button name="do" value="remove" formnovalidate data-confirm="Remove this note?">Remove</button></form>`;
  const way = (w: (typeof ways)[number]) => `<details><summary>${e(w.case_id)}: ${e(w.what)} <span class="muted">${w.broken ? "no longer works, the agent will find a new way" : `worked ${count(w.worked, "time")}, last ${when(w.last_worked)}`}</span></summary><ol>${w.steps.map(s => `<li><code>${e(s.join(" "))}</code></li>`).join("")}</ol>
<form ${action}><input type="hidden" name="module" value="${e(w.module)}"><input type="hidden" name="case" value="${e(w.case_id)}"><button name="do" value="forget" data-confirm="Forget these steps? The agent has to find them again.">Forget these steps</button></form></details>`;
  const add = (m: string) => `<details${m === adding ? " open" : ""}><summary>Add something</summary><form ${action}>${m === adding ? problem(message) : ""}<input type="hidden" name="module" value="${e(m)}">
<label>Kind<select name="heading">${pick("heading", m === "app" ? APP_HEADINGS : HEADINGS)}</select></label>
<label>What the agent should know<textarea name="text" rows="2" required${m === adding ? " autofocus" : ""}>${e(m === adding ? form!.get("text") : "")}</textarea><small>Write [[orders]] to link to the module orders.</small></label><button class="main" name="do" value="add">Add</button></form></details>`;
  const part = (title: string, items: string[]) => items.length ? `<h3>${title}</h3>${items.join("")}` : "";
  const one = (m: string) => {
    const body = part("How it works", all.filter(f => f.module === m).map(fact))
      + part("What is correct", rules.rules.filter(r => r.module === m).map(r => `<p>${e(r.id)}: ${e(r.text)} <span class="muted">(${source(r.source)})</span></p>`))
      + part("Proven ways", ways.filter(w => w.module === m).map(way));
    return `<section><h2>${m === "app" ? "The whole app" : e(m)}</h2>${body || `<p class="muted">Nothing known yet.</p>`}${add(m)}</section>`;
  };
  return { title: `${name}: memory`, body: `${HOME}<h1>${e(name)}: what the agent knows</h1>${refused || modules.includes(adding ?? "") ? "" : problem(message)}
<p>The agent reads this before it works, and adds to it as it learns. Correct anything here, or tell your agent. What you write counts more than what it finds out.</p>
${modules.map(one).join("")}
${review.length ? `<section><h2>To clean up or learn next</h2><p>The agent does this after a run, or when you ask it to review its memory.</p><ul>${review.map(r => `<li>${e(r)}</li>`).join("")}</ul></section>` : ""}
<details><summary>The text the agent gets</summary><pre>${e(brief(db, project, modules.slice(1)))}</pre></details>` };
}

export function changeMemory(db: DatabaseSync, name: string, form: URLSearchParams) {
  const project = loadProject(name), module = text(form, "module"), part = form.get("part") ?? "";
  switch (form.get("do")) {
    case "add": return need(addFact(db, project, module, text(form, "heading"), text(form, "text"), "owner"), "The agent already knows this.");
    case "save": return fixFact(db, project, module, part, text(form, "text"), "owner");
    case "remove": return fixFact(db, project, module, part, undefined, "owner");
    case "forget": return forgetWay(db, name, module, text(form, "case"));
    default: throw new UserError("Unknown action.");
  }
}
