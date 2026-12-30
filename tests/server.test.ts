import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { after, before, test } from "node:test";
import { approveCase, draftCases, loadCases } from "../src/cases.ts";
import { openDb } from "../src/db.ts";
import { addProject, approveSettings, changeProject, loadProject, settingsApproved } from "../src/projects.ts";
import { loadRules, replaceRules } from "../src/rules.ts";
import { activeRun, startRun } from "../src/runner.ts";
import { importRun, listRuns } from "../src/runs.ts";
import { addFact } from "../src/memory.ts";
import { VERSION } from "../src/paths.ts";
import { getSecrets, setSecret } from "../src/secrets.ts";
import { serve } from "../src/server.ts";

const tmp = mkdtempSync(join(tmpdir(), "ai-qa-server-"));
process.env.AI_QA_HOME = join(tmp, "home");
process.env.AI_QA_CONFIG = join(tmp, "config");
const db = openDb();
let server: Server, port: number, done: number;

type Answer = { status: number; headers: IncomingHttpHeaders; body: string };
const ask = (path: string, options: { method?: string; headers?: Record<string, string>; form?: Record<string, string> } = {}) => new Promise<Answer>((ok, fail) =>
  request({ host: "127.0.0.1", port, path, ...options }, res => {
    let body = "";
    res.setEncoding("latin1").on("data", d => body += d).on("end", () => ok({ status: res.statusCode!, headers: res.headers, body }));
  }).on("error", fail).end(options.form && new URLSearchParams(options.form).toString()));
const submit = (path: string, form: Record<string, string>) => ask(path, { method: "POST", headers: { origin: `http://127.0.0.1:${port}` }, form });

before(async () => {
  addProject(db, "shop", "uat", "https://shop.example.com", ["admin"]);
  approveSettings(db, loadProject("shop"), "uat");
  replaceRules("shop", "version: 1\nmodules:\n  orders: {api: [/orders]}\nrules:\n  - {id: ORD-1, module: orders, text: t, source: owner}\n");
  draftCases(loadProject("shop"), loadRules("shop"), "v1", JSON.stringify([{ id: "A", role: "admin", module: "orders", expected: "<b>works</b>", action: "create", rules: ["ORD-1"], checks: [{ id: "c", what: "Title", equals: "x" }] }]));
  const folder = join(tmp, "old");
  mkdirSync(join(folder, "evidence"), { recursive: true });
  writeFileSync(join(folder, "evidence/A.webm"), "0123456789");
  writeFileSync(join(tmp, "outside.png"), "secret");
  symlinkSync(join(tmp, "outside.png"), join(folder, "evidence/link.png"));
  writeFileSync(join(folder, "results.json"), JSON.stringify({ run_id: "run-1", release_id: "v0", environment: "uat", verdict: "HOLD", gaps: [], finished_at: "2026-01-01T00:00:00Z",
    cases: [{ id: "A", status: "FAIL", expected: "e", actual: "x", reason: "", evidence: ["evidence/A.webm"], attempts: 1 }] }));
  importRun(db, "shop", join(folder, "results.json"));
  done = listRuns(db, "shop")[0]!.id;
  server = await serve(db, 0);
  port = (server.address() as AddressInfo).port;
});
after(() => { server.close(); db.close(); rmSync(tmp, { recursive: true, force: true }); });

test("dashboard: lists projects, what waits for the developer, and results with video", async () => {
  const home = await ask("/");
  for (const text of ["shop", "qa secret set shop uat admin", "qa cases approve shop v1", `/run/${done}/`, "0 of 1 passed"]) assert.ok(home.body.includes(text), text);
  assert.match((await ask(`/run/${done}/`)).body, /<video controls[^>]*src="evidence\/A\.webm"/);
  const part = await ask(`/run/${done}/evidence/A.webm`, { headers: { range: "bytes=2-4" } });
  assert.deepEqual([part.status, part.body, part.headers["content-range"]], [206, "234", "bytes 2-4/10"]);
  assert.equal((await ask(`/run/${done}/evidence/A.webm`, { headers: { range: "bytes=-3" } })).body, "789");
  assert.equal((await ask(`/run/${done}/evidence/A.webm`, { headers: { range: "bytes=20-" } })).status, 416);
});

test("dashboard: one bad cases file does not hide the rest", async () => {
  const folder = join(process.env.AI_QA_HOME!, "projects/shop/releases/old");
  mkdirSync(folder, { recursive: true });
  for (const bad of ['{"cases": []}', "not json", "[null]"]) {
    writeFileSync(join(folder, "cases.json"), bad);
    const home = await ask("/");
    assert.equal(home.status, 200, bad);
    for (const text of ["releases/old/cases.json", "qa secret set shop uat admin", "qa cases approve shop v1"]) assert.ok(home.body.includes(text), `${bad}: ${text}`);
  }
  rmSync(folder, { recursive: true });
});

test("dashboard: serves nothing outside a run, and refuses other websites", async () => {
  for (const path of ["results.json", "evidence/link.png", "..%2f..%2foutside.png", "%2e%2e/outside.png"]) assert.equal((await ask(`/run/${done}/${path}`)).status, 404, path);
  assert.equal((await ask("/run/999/")).status, 404);
  assert.equal((await ask("/%")).status, 400);
  assert.equal((await ask("/", { headers: { host: "evil.example.com" } })).status, 403);
  assert.equal((await ask("/", { method: "DELETE" })).status, 405);
  assert.match(String((await ask("/")).headers["content-security-policy"]), /default-src 'none'/);
});

test("dashboard: shows a running run and stops it", async () => {
  const [c] = loadCases(loadProject("shop"), loadRules("shop"), "v1");
  approveCase(db, "shop", "v1", c!);
  const run = startRun(db, loadProject("shop"), "v1", "uat");
  const path = `/run/${run.row.id}/`;
  const live = await ask(path);
  assert.match(live.body, /0 of 1 cases done/);
  assert.match(live.body, /&lt;b&gt;works/);
  for (const headers of [{}, { origin: "https://evil.example.com" }, { origin: "null" }] as Record<string, string>[]) assert.equal((await ask(`${path}stop`, { method: "POST", headers })).status, 403);
  assert.equal(activeRun(db, "shop").row.id, run.row.id);
  assert.equal((await ask(`${path}stop`, { method: "POST", headers: { origin: `http://127.0.0.1:${port}` } })).status, 303);
  assert.throws(() => activeRun(db, "shop"), /No run is active/);
  assert.match((await ask(path)).body, /Hold/);
});

test("dashboard: a live refresh keeps what the person chose", async () => {
  const dir = join(tmp, "view");
  mkdirSync(join(dir, ".playwright"), { recursive: true });
  const cli = fileURLToPath(import.meta.resolve("@playwright/cli/playwright-cli.js"));
  const view = (...args: string[]) => new Promise<string>((ok, fail) => execFile(process.execPath, [cli, "-s=view", ...args], { cwd: dir }, (err, out) => err ? fail(new Error(out)) : ok(out)));
  addProject(db, "live", "uat", "https://live.example.com", ["admin"]);
  changeProject(db, "live", p => { p.environments.dev = { url: "https://live.example.com" }; });
  const project = loadProject("live");
  for (const env of ["uat", "dev"]) { approveSettings(db, project, env); setSecret("live", env, "admin", "a", "s3cret-pass"); }
  replaceRules("live", "version: 1\nmodules:\n  orders: {api: [/orders]}\nrules:\n  - {id: ORD-1, module: orders, text: t, source: owner}\n");
  draftCases(project, loadRules("live"), "v1", JSON.stringify([{ id: "A", role: "admin", module: "orders", expected: "e", rules: ["ORD-1"], checks: [{ id: "c", what: "Title", equals: "x" }] }]));
  try {
    await view("open", "--browser=chromium", `http://127.0.0.1:${port}/`);
    await view("select", "#cases-live", "failed");
    await view("eval", "() => document.querySelector('#cases-live').focus()");
    const run = startRun(db, project, "v1", "uat");
    const seen = `() => new Promise(done => { const end = Date.now() + 8000; const look = () => document.body.innerText.includes("Running now") || Date.now() > end
      ? done([document.body.innerText.includes("Running now"), document.querySelector("#cases-live").value, document.activeElement.id].join()) : setTimeout(look, 100); look(); })`;
    assert.match(await view("--raw", "eval", seen), /true,failed,cases-live/);
    await view("goto", `http://127.0.0.1:${port}/run/${run.row.id}/`);
    await submit(`/run/${run.row.id}/stop`, {});
    const title = `() => new Promise(done => { const end = Date.now() + 8000; const look = () => !document.title.startsWith("Running") || Date.now() > end ? done(document.title) : setTimeout(look, 100); look(); })`;
    assert.match(await view("--raw", "eval", title), /v1 on uat/);
  } finally {
    await view("close");
  }
});

test("dashboard: adds a project and changes its settings", async () => {
  const form = { name: "blog", url: "https://uat.example.com", env: "uat", roles: "admin, editor" };
  assert.equal((await ask("/new", { method: "POST", headers: { origin: "https://evil.example.com" }, form })).status, 403);
  const wrong = await submit("/new", { ...form, url: "http://<b>.example.com" });
  assert.equal(wrong.status, 400);
  assert.match(wrong.body, /URL must start with https[\s\S]*value="blog"[\s\S]*value="http:\/\/&lt;b&gt;/);
  assert.match((await submit("/new", { ...form, name: "../evil" })).body, /Invalid project name/);
  assert.equal((await submit("/new", form)).status, 303);
  assert.match((await submit("/new", form)).body, /already exists/);
  assert.match((await ask("/")).body, /qa secret set blog uat editor/);

  const file = join(process.env.AI_QA_HOME!, "projects/blog/project.yaml");
  approveSettings(db, loadProject("blog"), "uat");
  assert.doesNotMatch((await ask("/project/blog/")).body, /Not approved yet/);
  writeFileSync(file, `# my note\n${readFileSync(file, "utf8")}`);
  const change = { "url.uat": "https://new.example.com", roles: "admin", username: "User", password: "Password", submit: "Sign in", video: "fail", api_prefix: "/api, /v2", session_api: "", new_env: "production", new_url: "https://example.com" };
  assert.match((await submit("/project/blog/", { ...change, video: "sometimes" })).body, /video must be/);
  assert.equal(loadProject("blog").video, "all");
  assert.match((await submit("/project/blog/", { ...change, video_quality: "huge" })).body, /video_quality must be/);
  assert.equal((await submit("/project/blog/", change)).status, 303);
  assert.deepEqual(loadProject("blog"), { name: "blog", environments: { uat: { url: "https://new.example.com" }, production: { url: "https://example.com", production: true } },
    roles: ["admin"], login: { username: "User", password: "Password", submit: "Sign in" }, api_prefix: ["/api", "/v2"], video: "fail" });
  assert.match(readFileSync(file, "utf8"), /^# my note/);
  assert.equal((await submit("/project/blog/", { ...change, "url.production": "https://example.com", new_env: "", new_url: "", video_quality: "small" })).status, 303);
  assert.match((await ask("/project/blog/")).body, /<option value="small" selected>/);
  assert.match((await ask("/project/blog/")).body, /Not approved yet[\s\S]*uat, production[\s\S]*qa project approve blog/);
  assert.equal(settingsApproved(db, loadProject("blog"), "uat"), false);
  assert.match((await ask("/project/blog/")).body, /value="https:\/\/new\.example\.com"/);
  assert.equal((await ask("/project/none/")).status, 404);
  addFact(db, loadProject("blog"), "app", "Purpose", "Writers <b>publish</b> posts", "owner");
  const memory = "/project/blog/memory";
  assert.match((await ask(memory)).body, /The whole app[\s\S]*Writers &lt;b&gt;publish/);
  assert.equal((await ask(memory, { method: "POST", headers: { origin: "https://evil.example.com" }, form: { do: "add" } })).status, 403);
  const add = { do: "add", module: "app", heading: "Flows", text: "A post is <i>checked</i> first" };
  assert.equal((await submit(memory, add)).status, 303);
  assert.match((await submit(memory, add)).body, /already knows this/);
  assert.match((await submit(memory, { ...add, heading: "Steps" })).body, /Use one of these headings/);
  // only kinds that are accepted are offered
  assert.doesNotMatch((await ask(memory)).body, /<option>Steps/);
  // a refused change keeps what the person typed
  const long = `A <long> note ${"x".repeat(300)}`;
  for (const refused of [{ ...add, text: long }, { do: "save", module: "app", part: add.text, text: long }] as Record<string, string>[]) {
    const { status, body } = await submit(memory, refused);
    assert.equal(status, 400);
    assert.match(body, /role="alert">One fact is at most 300[\s\S]*autofocus>A &lt;long&gt; note x{300}</);
  }
  assert.equal((await submit(memory, { do: "save", module: "app", part: add.text, text: "A post is read first" })).status, 303);
  assert.match((await ask(memory)).body, /A post is read first<\/textarea><small>From: you/);
  assert.equal((await submit(memory, { do: "remove", module: "app", part: "A post is read first" })).status, 303);
  assert.doesNotMatch((await ask(memory)).body, /A post is read first|checked/);
});

test("dashboard: deletes a project only by name, and keeps a copy", async () => {
  addProject(db, "gone", "uat", "https://gone.example.com", ["admin"]);
  replaceRules("gone", "version: 1\nmodules:\n  orders: {api: [/orders]}\nrules:\n  - {id: ORD-1, module: orders, text: t, source: owner}\n");
  draftCases(loadProject("gone"), loadRules("gone"), "v1", JSON.stringify([{ id: "A", role: "admin", module: "orders", expected: "e", rules: ["ORD-1"], checks: [{ id: "c", what: "Title", equals: "x" }] }]));
  approveCase(db, "gone", "v1", loadCases(loadProject("gone"), loadRules("gone"), "v1")[0]!);
  approveSettings(db, loadProject("gone"), "uat");
  setSecret("gone", "uat", "admin", "a", "s3cret-pass");
  setSecret("shop", "other", "admin", "a", "s3cret-pass");
  const run = startRun(db, loadProject("gone"), "v1", "uat");
  assert.match((await submit("/project/gone/delete", { confirm: "gone" })).body, /run of gone is active/);
  assert.match((await submit("/project/gone/", {})).body, /run of gone is active/);
  await submit(`/run/${run.row.id}/stop`, {});
  assert.match((await submit("/project/gone/delete", { confirm: "shop" })).body, /Nothing was deleted/);
  // a broken file must not get in the way
  writeFileSync(join(process.env.AI_QA_HOME!, "projects/gone/project.yaml"), "a: [");
  assert.match((await ask("/")).body, /project\.yaml: [\s\S]*\/project\/shop\//);
  assert.equal((await submit("/project/gone/delete", { confirm: "gone" })).status, 303);
  assert.doesNotMatch((await ask("/")).body, /project\/gone/);
  assert.deepEqual([getSecrets("gone", "uat"), Object.keys(getSecrets("shop", "other"))], [{}, ["admin"]]);
  const [kept] = readdirSync(join(process.env.AI_QA_HOME!, "removed"));
  assert.ok(existsSync(join(process.env.AI_QA_HOME!, "removed", kept!, "project/rules.yaml")));
  const copy = openDb(join(process.env.AI_QA_HOME!, "removed", kept!, "qa.db"));
  assert.equal(listRuns(copy, "gone").length, 1);
  copy.close();
  addProject(db, "gone", "uat", "https://gone.example.com", ["admin"]);
  assert.equal(listRuns(db, "gone").length, 0);
  assert.equal(listRuns(db, "shop").length, 2);
});

test("dashboard: runs approved cases with an agent in the background, and stops it", async () => {
  const bin = join(tmp, "bin"), seen = join(tmp, "seen.json"), wait = join(tmp, "wait");
  mkdirSync(bin);
  // stands in for Claude Code: notes what it was given, then ends, or waits if told to
  writeFileSync(join(bin, "claude"), `#!${process.execPath}
const fs = require("fs");
if (process.argv[2] === "--version") process.exit();
fs.writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ args: process.argv.slice(2), key: process.env.ANTHROPIC_API_KEY, prompt: fs.readFileSync(0, "utf8"), pid: process.pid }));
console.log("I <could> not go on.");
if (fs.existsSync(${JSON.stringify(wait)})) setInterval(() => {}, 1000);
`, { mode: 0o755 });
  const until = async (what: string, ok: () => unknown) => { for (const end = Date.now() + 10_000; !await ok();) { assert.ok(Date.now() < end, what); await new Promise(next => setTimeout(next, 50)); } };
  const { PATH, ANTHROPIC_API_KEY } = process.env;
  addProject(db, "auto", "uat", "https://auto.example.com", ["admin"]);
  replaceRules("auto", "version: 1\nmodules:\n  orders: {api: [/orders]}\nrules:\n  - {id: ORD-1, module: orders, text: t, source: owner}\n");
  draftCases(loadProject("auto"), loadRules("auto"), "v7", JSON.stringify([{ id: "A", role: "admin", module: "orders", expected: "e", action: "create", rules: ["ORD-1"], checks: [{ id: "c", what: "Title", equals: "x" }] }]));
  const form = { release: "v7", env: "uat", cases: "all" };
  const start = () => submit("/project/auto/run", form);
  try {
    process.env.PATH = join(tmp, "nothing");
    assert.match((await start()).body, /needs Claude Code/);
    process.env.PATH = `${bin}:${PATH}`;
    process.env.ANTHROPIC_API_KEY = "must-not-be-used";
    assert.match((await start()).body, /not approved, or they changed/);
    approveSettings(db, loadProject("auto"), "uat");
    assert.doesNotMatch((await ask("/")).body, /project\/auto\/run/);
    approveCase(db, "auto", "v7", loadCases(loadProject("auto"), loadRules("auto"), "v7")[0]!);
    assert.doesNotMatch((await ask("/")).body, /project\/auto\/run/, "no password is stored");
    setSecret("auto", "uat", "admin", "a", "s3cret-pass");
    assert.match((await ask("/")).body, /project\/auto\/run[\s\S]*<option>v7/);
    assert.equal((await ask("/project/auto/run", { method: "POST", headers: { origin: "https://evil.example.com" }, form })).status, 403);

    const path = (await start()).headers.location!;
    await until("the agent ended", async () => /agent ended before[\s\S]*I &lt;could&gt; not go on/.test((await ask(path)).body));
    const first = JSON.parse(readFileSync(seen, "utf8"));
    assert.equal(first.key, undefined);
    assert.match(first.prompt, /release v7[\s\S]*ORD-1 \[orders\][\s\S]*# AI-QA/);
    assert.ok(first.args.includes("--restricted"));
    assert.deepEqual(first.args.filter((a: string) => a.startsWith("Bash(")), ["brief", "browser", "case", "run status", "run finish", "memory", "knowledge show", "knowledge search", "cases show"].map(c => `Bash(qa ${c} *)`));
    assert.ok(first.args.indexOf("--disallowedTools") > first.args.indexOf("Bash(qa cases show *)"));
    assert.match((await start()).body, /still running/);
    assert.match((await ask("/")).body, /Running now:[\s\S]*0 of 1 cases done/);
    assert.doesNotMatch((await ask("/")).body, /project\/auto\/run/, "a run is active");
    assert.equal((await ask(`${path}live.png`)).status, 404);

    writeFileSync(wait, "");
    assert.equal((await submit(`${path}continue`, {})).status, 303);
    await until("the second agent started", () => JSON.parse(readFileSync(seen, "utf8") || "{}").pid !== first.pid);
    assert.match((await ask(path)).body, /working in the background/);
    assert.match((await submit(`${path}continue`, {})).body, /already working/);
    assert.equal((await submit(`${path}stop`, {})).status, 303);
    const { pid } = JSON.parse(readFileSync(seen, "utf8"));
    await until("the agent was stopped", () => { try { process.kill(pid, 0); return false; } catch { return true; } });
    assert.match((await ask(path)).body, /Hold/);
  } finally {
    process.env.PATH = PATH;
    if (ANTHROPIC_API_KEY === undefined) delete process.env.ANTHROPIC_API_KEY; else process.env.ANTHROPIC_API_KEY = ANTHROPIC_API_KEY;
  }
});

test("command line: a dashboard of an older version is replaced", async () => {
  const home = join(tmp, "upgrade");
  mkdirSync(home);
  const old = spawn(process.execPath, ["-e", `const s = require("http").createServer((q, r) => r.end(JSON.stringify({ pid: process.pid, workspace: ${JSON.stringify(home)} }))).listen(0, "127.0.0.1", () => console.log(s.address().port))`], { stdio: ["ignore", "pipe", "inherit"] });
  const usedPort = Number(await new Promise(ok => old.stdout.once("data", d => ok(String(d)))));
  writeFileSync(join(home, "dashboard.json"), JSON.stringify({ pid: old.pid, port: usedPort }));
  const qa = (...args: string[]) => new Promise<string>(ok => execFile(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), ...args], { env: { ...process.env, AI_QA_HOME: home } }, (_, out, err) => ok(out + err)));
  try {
    assert.match(await qa("serve"), new RegExp(`:${usedPort}\\nIt runs in the background`));
    assert.equal((await (await fetch(`http://127.0.0.1:${usedPort}/health`)).json() as { version: string }).version, VERSION);
  } finally {
    old.kill();
    assert.match(await qa("serve", "stop"), /stopped/);
  }
});

test("command line: the dashboard runs in the background until stopped", async () => {
  const probe = createServer(socket => socket.destroy()).listen(0, "127.0.0.1");
  await new Promise(ok => probe.once("listening", ok));
  const free = (probe.address() as AddressInfo).port;
  const qa = (...args: string[]) => new Promise<string>(ok => execFile(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), "serve", ...args], (_, out, err) => ok(out + err)));
  assert.match(await qa("--port", String(free)), /did not start[\s\S]*is in use/);
  await new Promise(ok => probe.close(ok));
  try {
    assert.match(await qa("--port", String(free)), /runs in the background/);
    assert.equal((await fetch(`http://127.0.0.1:${free}/`)).status, 200);
    assert.match(await qa(), new RegExp(`:${free}\\nIt was already running`));
  } finally {
    assert.match(await qa("stop"), /stopped/);
  }
  assert.match(await qa("stop"), /not running/);
  await assert.rejects(fetch(`http://127.0.0.1:${free}/`));
});
