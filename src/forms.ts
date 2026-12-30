import type { DatabaseSync } from "node:sqlite";
import { escapeHtml as e } from "./html.ts";
import { addProject, changeProject, loadProject, missingRoles, removeProject, settingsApproved, type Project } from "./projects.ts";
import { need, UserError } from "./types.ts";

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
  const video = value("video", p.video);
  const missing = envs.flatMap(([env]) => missingRoles(p, env).map(role => `<li>${e(role)} on ${e(env)}: <code>qa secret set ${e(p.name)} ${e(env)} ${e(role)}</code></li>`));
  return `<section><h2>Test passwords</h2>${missing.length ? `<p>Missing. Run in a terminal:</p><ul>${missing.join("")}</ul>` : `<p>All stored. To change one: <code>qa secret set ${e(p.name)} &lt;env&gt; &lt;role&gt;</code></p>`}</section>
<form method="post" action="/project/${e(p.name)}/"><section><h2>App</h2>
${envs.map(([env, { url, production }]) => field(`url.${env}`, `Address on ${env}`, value(`url.${env}`, url), production ? "Production: tests never change data here" : "")).join("")}
${field("roles", "Roles to test as", value("roles", p.roles.join(", ")), "Separate with commas")}
<details${form?.get("new_env") || form?.get("new_url") ? " open" : ""}><summary>Add an environment</summary>${field("new_env", "Name", value("new_env", ""), "", "")}${field("new_url", "Address", value("new_url", ""), "", "")}</details></section>
<section><h2>Login page</h2><p class="muted">AI-QA finds the login form by itself. These labels matter only if a page has several forms, or logs in on another address.</p>
${field("username", "Username field", value("username", p.login.username))}${field("password", "Password field", value("password", p.login.password))}${field("submit", "Login button", value("submit", p.login.submit))}</section>
<section><h2>Testing</h2>
<label>Keep videos of<select name="video">${Object.entries({ all: "every case", fail: "cases that did not pass", off: "no case" }).map(([key, label]) => `<option value="${key}"${key === video ? " selected" : ""}>${label}</option>`).join("")}</select></label>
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
  });
}

export async function deleteProject(db: DatabaseSync, name: string, form: URLSearchParams) {
  need(text(form, "confirm") === name, `Type ${name} to delete it. Nothing was deleted.`);
  await removeProject(db, name);
}
