import { spawn } from "node:child_process";
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, sep } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { brief } from "./brief.ts";
import { changeMemory, createProject, deleteProject, HOME, memoryPage, newProject, saveSettings, settings } from "./forms.ts";
import { count, escapeHtml as e, page, tag, when } from "./html.ts";
import { VERSION, workspace } from "./paths.ts";
import { loadProject } from "./projects.ts";
import { agentOf, launch, needAgent, stopAgent } from "./launcher.ts";
import { livePicture } from "./browser.ts";
import { activeRun, openSession, startRun, status, stopRun, type Run } from "./runner.ts";
import { listRuns, summaryOf } from "./runs.ts";
import { runnable, waiting } from "./todo.ts";
import { need, UserError } from "./types.ts";

const MEDIA: Record<string, string> = { ".webm": "video/webm", ".mp4": "video/mp4", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg" };
const RECENT = 10;

/** Refreshes a page marked data-live every second if it changed, and the live picture as fast as it can be taken. */
const SCRIPT = `addEventListener("click", ev => { // a step below a video moves that video
  const at = ev.target.closest?.("figure a[href*='#t=']"), video = at?.closest("figure").querySelector("video");
  if (!video) return;
  ev.preventDefault();
  video.currentTime = Number(at.hash.slice(3));
  video.play();
  video.scrollIntoView({ block: "nearest" });
});
addEventListener("submit", ev => { const q = ev.submitter?.dataset.confirm ?? ev.target.dataset.confirm; if (q && !confirm(q)) ev.preventDefault(); });
let last;
const live = () => document.querySelector("[data-live]") && !document.hidden;
setInterval(async () => {
  if (!live()) return;
  try {
    const r = await fetch(location.href);
    if (!r.ok) return;
    const fresh = new DOMParser().parseFromString(await r.text(), "text/html"), next = fresh.querySelector("main");
    const html = next.innerHTML;
    if (html === last || (last === undefined && html === document.querySelector("main").innerHTML)) return;
    last = html;
    const old = document.querySelector("[data-picture]"), place = next.querySelector("[data-picture]");
    if (old && place && old.dataset.picture === place.dataset.picture) place.replaceWith(old);
    const focused = document.activeElement?.id;
    for (const was of document.querySelectorAll("main select[id], main details[id]")) { // keep what the person chose
      const now = next.querySelector("#" + CSS.escape(was.id));
      if (was.matches("details")) { if (now) now.open = was.open; }
      else if ([...now?.options ?? []].some(o => o.value === was.value)) now.value = was.value;
    }
    document.title = fresh.title;
    document.querySelector("main").replaceWith(next);
    if (focused) document.getElementById(focused)?.focus({ preventScroll: true });
  } catch {} // the server was stopped: keep showing the last state
}, 1000);
(async () => {
  for (;; await new Promise(done => setTimeout(done, 1000))) {
    const place = live() && document.querySelector("[data-picture]");
    if (!place) continue;
    const picture = new Image();
    picture.src = place.dataset.picture + "?" + Date.now();
    try { await picture.decode(); } catch { continue; } // no browser is open at this moment
    picture.dataset.picture = place.dataset.picture;
    picture.alt = place.alt;
    document.querySelector("[data-picture]")?.replaceWith(picture);
  }
})();`;
const shell = (title: string, body: string) => page(title, body, `<script src="/app.js" defer></script>`);

const options = (values: string[]) => values.map(v => `<option>${e(v)}</option>`).join("");
const runForm = (name: string, { releases, envs }: ReturnType<typeof runnable>) => releases.length && envs.length ? `<form class="run" method="post" action="/project/${e(name)}/run" data-confirm="Start the tests? Claude Code runs them in the background and uses your plan.">
<label>Release<select id="release-${e(name)}" name="release">${options(releases)}</select></label><label>Environment<select id="env-${e(name)}" name="env">${options(envs)}</select></label>
<label>Cases<select id="cases-${e(name)}" name="cases"><option value="all">All</option><option value="failed">Only those that did not pass last time</option></select></label><button class="main">Run tests</button></form>` : "";

function projects(db: DatabaseSync): string {
  const progress = (name: string, env: string) => {
    try {
      const { open, cases } = status(db, activeRun(db, name, env));
      return `, ${cases.filter(c => c.status !== "to do").length} of ${cases.length} cases done${open ? `, now ${e(open)}` : ""}`;
    } catch (err) {
      if (err instanceof UserError) return ""; // its files cannot be read: the project shows why
      throw err;
    }
  };
  const names = db.prepare("SELECT name FROM projects ORDER BY name").all().map(r => r.name as string);
  const one = (name: string) => {
    let todo: string, start = "";
    try {
      const p = loadProject(name);
      const items = waiting(db, p);
      start = runForm(name, runnable(db, p));
      todo = items.length ? `<p>Waiting for you. Run in a terminal:</p><ul>${items.map(i => `<li>${e(i.what)}: <code>${e(i.command)}</code></li>`).join("")}</ul>` : "";
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      todo = `<p class="FAIL">${e(err.message)}</p>`;
    }
    const active = db.prepare("SELECT id, run_id, release_id, environment FROM runs WHERE project = ? AND status = 'running'").all(name) as { id: number; release_id: string; environment: string }[];
    const done = listRuns(db, name).filter(r => !active.some(x => x.id === r.id)).toSorted((a, b) => (b.finished_at ?? "").localeCompare(a.finished_at ?? ""));
    const results = db.prepare("SELECT count(*) AS total, count(*) FILTER (WHERE status = 'PASS') AS passed FROM case_results WHERE run = ?");
    const passed = (id: number) => { const n = results.get(id) as { passed: number; total: number }; return `${n.passed} of ${n.total} passed`; };
    const table = (rows: typeof done) => `<table>${rows.map(r => `<tr><td><a href="/run/${r.id}/">${e(r.release_id)}</a></td><td>${e(r.environment)}</td><td>${tag(r.verdict)}</td><td>${passed(r.id)}</td><td class="muted">${when(r.finished_at)}</td></tr>`).join("")}</table>`;
    return `<section><div class="row"><h2>${e(name)}</h2><span><a href="/project/${e(name)}/memory">What the agent knows</a> &nbsp; <a href="/project/${e(name)}/">Settings</a></span></div>${todo}
${active.map(r => `<p><span class="tag">Running now:</span> <a href="/run/${r.id}/">${e(r.release_id)} on ${e(r.environment)}</a>${progress(name, r.environment)}</p>`).join("")}${start}
${done.length ? table(done.slice(0, RECENT)) : `<p class="muted">No finished runs yet. Tell your agent: test this release for ${e(name)}</p>`}
${done.length > RECENT ? `<details id="older-${e(name)}"><summary>${count(done.length - RECENT, "older run")}</summary>${table(done.slice(RECENT))}</details>` : ""}</section>`;
  };
  return shell("AI-QA", `<div data-live></div><div class="row"><h1>AI-QA</h1><a class="button main" href="/new">Add a project</a></div>${names.map(one).join("") || "<p>No projects yet.</p>"}
<p class="muted">Version ${e(VERSION)}. Your data is in ${e(workspace())}</p>`);
}

function liveRun(db: DatabaseSync, id: number, project: string, env: string): string {
  const run = activeRun(db, project, env);
  const { open, actions, cases } = status(db, run);
  const agent = agentOf(run.row);
  const note = !agent ? "" : agent.working ? "<p>Claude Code is working in the background.</p>"
    : `<section><h2>The agent ended before the run was finished</h2>${agent.said ? `<p>${e(agent.said)}</p>` : ""}<form method="post" action="/run/${id}/continue"><button class="main">Continue the run</button></form></section>`;
  const now = !open ? "" : `<section><h2>Now: ${e(open)}</h2>${actions.length ? `<img data-picture="/run/${id}/live.png" alt="The page the agent sees now"><ol start="${Math.max(1, actions.length - 4)}">${actions.slice(-5).map(a => `<li><code>${e(a.join(" "))}</code></li>`).join("")}</ol>` : "<p>Logging in and opening the page.</p>"}</section>`;
  const finished = cases.filter(c => c.status !== "to do").length;
  const mark = (matched?: boolean) => matched === undefined ? "to do" : matched ? `<span class="PASS">matched</span>` : `<span class="FAIL">did not match</span>`;
  const row = (c: (typeof cases)[number]) => `<article><h3>${e(c.id)} ${c.id === open ? `<span class="tag">Running, ${count(actions.length, "action")}</span>` : c.status === "to do" ? `<span class="muted">To do</span>` : tag(c.status)}</h3>
<p>${e(c.expected)}</p>${c.reason ? `<p class="muted">${e(c.reason)}</p>` : ""}<ul>${c.checks.map(k => `<li>${e(k.what)}: ${mark(k.matched)}</li>`).join("")}</ul></article>`;
  return shell(`Running: ${project}`, `<div data-live></div>${HOME}<h1>${e(project)} on ${e(env)}: running</h1><p>${finished} of ${cases.length} cases done</p>
<form method="post" action="/run/${id}/stop" data-confirm="Stop this run? Cases that did not run are listed as not run."><button class="danger">Stop the run</button></form>${note}${now}${cases.map(row).join("")}`);
}

/** Starts the agent with what is known about the modules it will test. */
const launchAgent = (db: DatabaseSync, run: Run) => launch(run, brief(db, run.project, [...new Set(run.plan.cases.map(c => c.module))]));

/** Sends a video or image from the run's folder. Video needs ranges to seek. */
function media(req: IncomingMessage, res: ServerResponse, folder: string, path: string): boolean {
  const type = MEDIA[extname(path).toLowerCase()];
  const file = join(folder, path);
  if (!type || !existsSync(file) || !realpathSync(file).startsWith(realpathSync(folder) + sep)) return false;
  const { size } = statSync(file);
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range ?? "");
  let start = 0, end = size - 1;
  if (range && (range[1] || range[2])) {
    if (range[1]) { start = Number(range[1]); if (range[2]) end = Math.min(end, Number(range[2])); }
    else start = Math.max(0, size - Number(range[2]));
    if (start > end) { res.writeHead(416, { "content-range": `bytes */${size}` }).end(); return true; }
    res.writeHead(206, { "content-type": type, "accept-ranges": "bytes", "content-length": end - start + 1, "content-range": `bytes ${start}-${end}/${size}` });
  } else res.writeHead(200, { "content-type": type, "accept-ranges": "bytes", "content-length": size });
  if (req.method === "HEAD" || !size) res.end();
  else createReadStream(file, { start, end }).on("error", () => res.destroy()).pipe(res);
  return true;
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  let body = "";
  for await (const chunk of req.setEncoding("utf8")) need((body += chunk).length < 100_000, "The form is too long.");
  return new URLSearchParams(body);
}

/** The dashboard. Approving settings or data changes, and storing passwords, stay in the terminal, because an agent could call this address too. */
export function serve(db: DatabaseSync, port: number): Promise<Server> {
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const send = (code: number, body: string, type = "text/html") => res.writeHead(code, { "content-type": `${type}; charset=utf-8` }).end(req.method === "HEAD" ? undefined : body);
    const { port: own } = server.address() as { port: number };
    const hosts = [`127.0.0.1:${own}`, `localhost:${own}`];
    // another website must not reach this through the browser, under its own name or with a form
    if (!hosts.includes(req.headers.host ?? "")) return send(403, "Wrong host.", "text/plain");
    res.setHeader("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'; script-src 'self'; connect-src 'self'; img-src 'self'; media-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("cache-control", "no-store");
    const url = new URL(req.url ?? "/", "http://x");
    const path = decodeURIComponent(url.pathname);
    const saved = (body: string) => url.searchParams.has("saved") ? body.replace("</h1>", `</h1><p class="PASS" role="status">Saved.</p>`) : body;
    const [, id, rest] = /^\/run\/(\d+)\/(.*)$/.exec(path) ?? [];
    const run = id && db.prepare("SELECT id, project, environment, status, folder FROM runs WHERE id = ?").get(Number(id)) as { id: number; project: string; environment: string; status: string; folder: string } | undefined;
    const [, name, action] = /^\/project\/([^/]+)\/(.*)$/.exec(path) ?? [];
    const project = name && db.prepare("SELECT 1 FROM projects WHERE name = ?").get(name) ? name : undefined;

    if (req.method === "POST") {
      if (!hosts.some(h => req.headers.origin === `http://${h}`)) return send(403, "Wrong origin.", "text/plain");
      const go = (to: string) => void res.writeHead(303, { location: to }).end();
      const again = async (work: () => unknown, to: string, form: (message: string) => { title: string; body: string }) => {
        try { await work(); } catch (err) {
          if (!(err instanceof UserError)) throw err;
          const { title, body } = form(err.message);
          return send(400, shell(title, body));
        }
        go(to);
      };
      if (path === "/new") { const form = await readForm(req); return again(() => createProject(db, form), "/", message => newProject(form, message)); }
      if (project && action === "") { const form = await readForm(req); return again(() => saveSettings(db, project, form), `/project/${project}/?saved`, message => settings(db, project, form, message)); }
      if (project && action === "memory") { const form = await readForm(req); return again(() => changeMemory(db, project, form), `/project/${project}/memory?saved`, message => memoryPage(db, project, form, message)); }
      if (project && action === "run") {
        const form = await readForm(req);
        needAgent();
        const started = startRun(db, loadProject(project), form.get("release") ?? "", form.get("env") ?? "", { failed: form.get("cases") === "failed" });
        launchAgent(db, started);
        return go(`/run/${started.row.id}/`);
      }
      if (project && action === "delete") { const form = await readForm(req); return again(() => deleteProject(db, project, form), "/", message => settings(db, project, undefined, message)); }
      if (run && run.status === "running" && rest === "continue") {
        needAgent();
        launchAgent(db, activeRun(db, run.project, run.environment));
        return go(`/run/${run.id}/`);
      }
      if (!run || rest !== "stop") return send(404, "Not found.", "text/plain");
      stopAgent(run.id);
      if (run.status === "running") await stopRun(db, activeRun(db, run.project, run.environment));
      return go(`/run/${run.id}/`);
    }
    if (req.method !== "GET" && req.method !== "HEAD") return send(405, "Not allowed.", "text/plain");
    if (path === "/") return send(200, projects(db));
    if (path === "/new" || (project && action === "")) {
      const { title, body } = project ? settings(db, project) : newProject();
      return send(200, shell(title, saved(body)));
    }
    if (project && action === "memory") { const { title, body } = memoryPage(db, project); return send(200, shell(title, saved(body))); }
    if (path === "/health") return send(200, JSON.stringify({ pid: process.pid, workspace: workspace(), version: VERSION }), "application/json");
    if (path === "/app.js") return send(200, SCRIPT, "text/javascript");
    if (run && rest === "") return send(200, run.status === "running" ? liveRun(db, run.id, run.project, run.environment) : summaryOf(db, run.id).replace("<main>", `<main>${HOME}`).replace("</head>", `<script src="/app.js" defer></script></head>`));
    if (run && rest === "live.png") {
      const open = run.status === "running" && openSession(db, activeRun(db, run.project, run.environment));
      const picture = open && await livePicture(open);
      return picture ? void res.writeHead(200, { "content-type": "image/png" }).end(picture) : send(404, "No browser is open.", "text/plain");
    }
    if (run && rest && media(req, res, run.folder, rest)) return;
    send(404, shell("Not found", `${HOME}<p>Not found.</p>`));
  };
  const server = createServer((req, res) => {
    handle(req, res).catch(err => {
      if (!(err instanceof UserError || err instanceof URIError)) console.error(err);
      const message = err instanceof UserError ? err.message : err instanceof URIError ? "Bad address." : "Something went wrong. See the terminal.";
      if (res.headersSent) res.destroy();
      else res.writeHead(err instanceof UserError || err instanceof URIError ? 400 : 500, { "content-type": "text/html; charset=utf-8" }).end(shell("Problem", `${HOME}<p>${e(message)}</p>`));
    });
  });
  return new Promise((done, fail) => {
    server.once("error", (err: NodeJS.ErrnoException) => fail(err.code === "EADDRINUSE" ? new UserError(`Port ${port} is in use. Try: qa serve --port ${port + 1}`) : err));
    server.listen(port, "127.0.0.1", () => done(server));
  });
}

const stateFile = () => join(workspace(), "dashboard.json");
const address = (port: number) => `http://127.0.0.1:${port}`;

/** The background dashboard of this workspace, if it answers. A leftover file or another program does not count. */
export async function running(): Promise<{ pid: number; port: number; version?: string } | undefined> {
  if (!existsSync(stateFile())) return undefined;
  const { pid, port } = JSON.parse(readFileSync(stateFile(), "utf8"));
  try {
    const health = await (await fetch(`${address(port)}/health`, { signal: AbortSignal.timeout(2000) })).json() as { pid: number; workspace: string; version?: string };
    return health.pid === pid && health.workspace === workspace() ? { pid, port, version: health.version } : undefined;
  } catch {
    return undefined;
  }
}

/** Starts the dashboard in the background, or finds the one already running. One from another version is replaced, on its port. */
export async function startBackground(cli: string, port: number): Promise<{ url: string; started: boolean }> {
  const found = await running();
  if (found?.version === VERSION) return { url: address(found.port), started: false };
  if (found) {
    process.kill(found.pid);
    for (const end = Date.now() + 5000; Date.now() < end && await running();) await new Promise(done => setTimeout(done, 50));
    port = found.port;
  }
  mkdirSync(workspace(), { recursive: true, mode: 0o700 });
  const logFile = join(workspace(), "dashboard.log");
  const log = openSync(logFile, "w", 0o600);
  const child = spawn(process.execPath, [cli, "serve", "--foreground", "--port", String(port)], { detached: true, stdio: ["ignore", log, log] });
  closeSync(log);
  child.unref();
  writeFileSync(stateFile(), JSON.stringify({ pid: child.pid, port }));
  for (const end = Date.now() + 10_000; Date.now() < end && child.exitCode === null;) {
    if (await running()) return { url: address(port), started: true };
    await new Promise(done => setTimeout(done, 100));
  }
  child.kill();
  rmSync(stateFile(), { force: true });
  throw new UserError(`The dashboard did not start.\n${readFileSync(logFile, "utf8").trim()}`);
}

export async function stopBackground(): Promise<boolean> {
  const found = await running();
  if (found) process.kill(found.pid);
  rmSync(stateFile(), { force: true });
  return Boolean(found);
}
