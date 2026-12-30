import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { request, type IncomingHttpHeaders, type Server } from "node:http";
import { createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { approveCase, draftCases, loadCases } from "../src/cases.ts";
import { openDb } from "../src/db.ts";
import { addProject, loadProject } from "../src/projects.ts";
import { loadRules, replaceRules } from "../src/rules.ts";
import { activeRun, startRun } from "../src/runner.ts";
import { importRun, listRuns } from "../src/runs.ts";
import { serve } from "../src/server.ts";

const tmp = mkdtempSync(join(tmpdir(), "ai-qa-server-"));
process.env.AI_QA_HOME = join(tmp, "home");
process.env.AI_QA_CONFIG = join(tmp, "config");
const db = openDb();
let server: Server, port: number, done: number;

type Answer = { status: number; headers: IncomingHttpHeaders; body: string };
const ask = (path: string, options: { method?: string; headers?: Record<string, string> } = {}) => new Promise<Answer>((ok, fail) =>
  request({ host: "127.0.0.1", port, path, ...options }, res => {
    let body = "";
    res.setEncoding("latin1").on("data", d => body += d).on("end", () => ok({ status: res.statusCode!, headers: res.headers, body }));
  }).on("error", fail).end());

before(async () => {
  addProject(db, "shop", "uat", "https://shop.example.com", ["admin"]);
  replaceRules("shop", "version: 1\nmodules:\n  orders: {api: [/orders]}\nrules:\n  - {id: ORD-1, module: orders, text: t, source: owner}\n");
  draftCases(loadProject("shop"), loadRules("shop"), "v1", JSON.stringify([{ id: "A", role: "admin", module: "orders", expected: "<b>works</b>", rules: ["ORD-1"], checks: [{ id: "c", what: "Title", equals: "x" }] }]));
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
  for (const text of ["shop", "qa secret set shop uat admin", "qa rules approve shop", "qa cases approve shop v1", `/run/${done}/`, "0 of 1 passed"]) assert.ok(home.body.includes(text), text);
  assert.match((await ask(`/run/${done}/`)).body, /<video controls[^>]*src="evidence\/A\.webm"/);
  const part = await ask(`/run/${done}/evidence/A.webm`, { headers: { range: "bytes=2-4" } });
  assert.deepEqual([part.status, part.body, part.headers["content-range"]], [206, "234", "bytes 2-4/10"]);
  assert.equal((await ask(`/run/${done}/evidence/A.webm`, { headers: { range: "bytes=-3" } })).body, "789");
  assert.equal((await ask(`/run/${done}/evidence/A.webm`, { headers: { range: "bytes=20-" } })).status, 416);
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
