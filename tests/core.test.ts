import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { after, test } from "node:test";
import { denyRules, guide, installSkill, missingDenyRules } from "../src/agents.ts";
import { COMMANDS } from "../src/browser.ts";
import { draftCases, caseApproved, approveCase, parseCases } from "../src/cases.ts";
import { compare, readNumber } from "../src/checks.ts";
import { openDb } from "../src/db.ts";
import { judge, verdict } from "../src/judge.ts";
import { addSource, listSources, refreshSources, search } from "../src/knowledge.ts";
import { addFact, fixFact, readMemory, reviewMemory, saveMemory } from "../src/memory.ts";
import { projectDir, secretsDir } from "../src/paths.ts";
import { makePlan } from "../src/plan.ts";
import { addProject, approveSettings, loadProject, missingRoles, needSettings, type Project } from "../src/projects.ts";
import { earlierRuns, linkRelease } from "../src/releases.ts";
import { retime, shortTime } from "../src/video.ts";
import { changes, dropOldVideos, prunePassed, render } from "../src/report.ts";
import { brief } from "../src/brief.ts";
import { addDraft, diffRules, loadRules, parseRules, replaceRules } from "../src/rules.ts";
import { breakWay, knownWay, listWays, saveWay } from "../src/ways.ts";
import { importRun, listRuns, loadRun } from "../src/runs.ts";
import { setSecret } from "../src/secrets.ts";
import type { CaseResult, Report } from "../src/types.ts";
import { validateRequest, validateResult, type RunRequest } from "../src/validate.ts";

const tmp = mkdtempSync(join(tmpdir(), "ai-qa-"));
process.env.AI_QA_HOME = join(tmp, "home");
process.env.AI_QA_CONFIG = join(tmp, "config");
const db = openDb();
after(() => { db.close(); rmSync(tmp, { recursive: true }); });

let count = 0;
function newProject() {
  const name = `shop-${++count}`;
  addProject(db, name, "uat", "https://shop.example.com", ["admin"]);
  return name;
}
const file = (name: string, body: string | Buffer) => { const p = join(tmp, name); writeFileSync(p, body); return p; };
const kase = (id: string, status: CaseResult["status"], extra: Partial<CaseResult> = {}): CaseResult =>
  ({ id, status, expected: "e", actual: "x", reason: "", evidence: [], attempts: 1, ...extra });
const report = (cases: CaseResult[], extra: Partial<Report> = {}): Report =>
  ({ run_id: "run-1", release_id: "r", environment: "uat", verdict: "HOLD", gaps: [], cases, ...extra });

const RULES = `version: 1
modules:
  orders:
    api: [/orders]
rules:
  - id: ORD-1
    module: orders
    text: Email is optional.
    source: owner, 2026-01-01
`;

test("project: files, secrets and names", () => {
  const name = newProject();
  assert.deepEqual(missingRoles(loadProject(name), "uat"), ["admin"]);
  setSecret(name, "uat", "admin", "a@example.com", "s3cret-pass");
  assert.deepEqual(missingRoles(loadProject(name), "uat"), []);
  assert.equal(statSync(join(secretsDir(), `${name}.uat.json`)).mode & 0o777, 0o600);
  assert.throws(() => addProject(db, name, "uat", "https://x.example.com", ["admin"]), /already exists/);
  assert.throws(() => addProject(db, "../evil", "uat", "https://x.example.com", ["admin"]), /Invalid project name/);
  assert.throws(() => addProject(db, "plain", "uat", "http://x.example.com", ["admin"]), /https/);
  assert.throws(() => addProject(db, "creds", "uat", "https://u:p@x.example.com", ["admin"]), /credentials/);
});

test("project: a change of a protected setting needs a new approval", () => {
  const p = loadProject(newProject());
  assert.throws(() => needSettings(db, p, "uat"), /qa project approve/);
  approveSettings(db, p, "uat");
  needSettings(db, p, "uat");
  needSettings(db, { ...p, roles: ["editor"], video: "off" }, "uat");
  const edits: Partial<Project>[] = [{ environments: { uat: { url: "https://evil.example.com" } } }, { session_api: ["/api"] }, { api_prefix: ["/other"] }, { login: { ...p.login, password: "Search" } }];
  for (const change of edits) assert.throws(() => needSettings(db, { ...p, ...change }, "uat"), /they changed/, JSON.stringify(change));
  const live = { ...p, environments: { uat: { ...p.environments.uat!, production: true } } };
  approveSettings(db, live, "uat");
  assert.throws(() => needSettings(db, p, "uat"), /they changed/);
});

test("rules: strict file with the line at fault", () => {
  assert.equal(parseRules(RULES).rules.length, 1);
  assert.throws(() => parseRules(RULES + "verdicts: {}\n"), /line 10: verdicts: unknown key/);
  assert.throws(() => parseRules(RULES.replace("module: orders", "module: nope")), /line 7: rules.0.module: nope is not listed/);
  assert.throws(() => parseRules(RULES.replace("owner, 2026-01-01", "trust me")), /source/);
});

test("rules: grow without approval, and the developer's word counts most", () => {
  const name = newProject();
  replaceRules(name, "# my note\n" + RULES);
  const add = (text: string) => addDraft(db, name, text);
  const from = (source: string, text = "optional") => RULES.replace("owner, 2026-01-01", source).replace("optional", text);
  const seen = from("observed").replace("ORD-1", "ORD-2");
  assert.deepEqual(add(seen), ["rule ORD-2"]);
  assert.deepEqual(add(seen), []);
  assert.match(add(from("release note v2", "required").replace("ORD-1", "ORD-2")).join(), /^rule ORD-2, changed from: .*optional/);
  assert.throws(() => add(seen), /counts more than "observed"/);
  assert.throws(() => add(from("release note v2", "required")), /Ask the developer/);
  assert.match(add(from("owner", "required")).join(), /^rule ORD-1, changed/);
  assert.deepEqual(add(from("owner", "required").replace("[/orders]", "[/orders, /baskets]")), ["module orders, changed"]);
  const { rules, modules } = loadRules(name);
  assert.deepEqual([rules.map(r => r.id), modules.orders!.api], [["ORD-1", "ORD-2"], ["/orders", "/baskets"]]);
  assert.match(rules[0]!.text, /required/);
  const old = db.prepare("SELECT body FROM memory_history WHERE project = ? AND file = 'rules.yaml' ORDER BY id").all(name);
  assert.equal(old.length, 4);
  assert.match(old[0]!.body as string, /^# my note/);
  assert.match(diffRules(parseRules(RULES), parseRules(RULES.replace("optional", "required"))).join(), /^~ rule ORD-1/);

  db.prepare("INSERT INTO runs (project, environment, release_id, run_id, folder, status, details) VALUES (?, 'uat', 'r', 'run-1', 'f', 'running', '{}')").run(name);
  assert.throws(() => add(from("owner", "never needed")), /A run is active/);
  db.prepare("DELETE FROM runs WHERE project = ?").run(name);
});

test("ways: only steps that can be repeated safely are kept", () => {
  const name = newProject();
  const c = { id: "A", role: "admin", module: "orders", expected: "e", rules: ["ORD-1"], checks: [{ id: "c", what: "w", equals: "x" }] };
  const save = (steps: string[][], extra: object = {}) => saveWay(db, name, { ...c, ...extra }, steps);
  const long = [["browser", "click", "getByRole('link').first()"], ["browser", "reload"], ["check", "c", "getByText('x')"]], short = long.slice(1);
  save([["browser", "click", "f1e12"]]);
  assert.equal(knownWay(db, name, c), undefined);
  save(long, { id: "DEL", action: "delete" });
  assert.equal(knownWay(db, name, { ...c, id: "DEL", action: "delete" }), undefined);
  save(long);
  save(short);
  save(long);
  save(short);
  assert.deepEqual(knownWay(db, name, c), short);
  assert.equal(listWays(db, name)[0]!.worked, 2);
  assert.equal(knownWay(db, name, { ...c, expected: "other" }), undefined);
  breakWay(db, name, c);
  assert.equal(knownWay(db, name, c), undefined);
  save(long);
  assert.deepEqual(knownWay(db, name, c), long);
});

test("brief: notes, rules and ways of a module, and what others say about it", () => {
  const name = newProject(), p = loadProject(name);
  replaceRules(name, RULES.replace("rules:\n", "  bills: {api: [/bills]}\nrules:\n") + "  - {id: BIL-1, module: bills, text: Bills are numbered., source: observed}\n");
  addFact(db, p, "orders", "Steps", "Press New to add an order", "app");
  addFact(db, p, "bills", "Steps", "A bill is made from [[orders]]", "app");
  addFact(db, p, "bills", "Traps", "Bills load slowly", "owner");
  const text = brief(db, p, ["orders"]);
  for (const part of [/Press New/, /# Linked modules\n- bills: A bill is made from/, /ORD-1 \[orders\]/]) assert.match(text, part);
  assert.doesNotMatch(text, /load slowly|BIL-1/);
  assert.throws(() => fixFact(db, p, "bills", "load slowly", "Bills load fast"), /The developer said this/);
  fixFact(db, p, "bills", "load slowly", "Bills load fast", "owner");
  addFact(db, p, "bills", "Steps", "Then see [[nothing]]", "app");
  assert.match(reviewMemory(p).join("\n"), /links to nothing/);
});

test("judge: only the module's own successful writes prove a write", () => {
  const run = (cases: CaseResult[]) => judge(["/api/*"], { api: ["/orders"], api_exclude: ["/orders/draft"] }, cases);
  const create = (status: CaseResult["status"], api: string[]) => kase("C", status, { kind: "write", action: "create", api });
  const one = (c: CaseResult) => run([c])[0]!;
  assert.deepEqual([one(create("PASS", ["POST 201 /api/v1/orders"])).status, one(create("PASS", ["POST 201 /api/v1/orders"])).confidence], ["PASS", "high"]);
  assert.equal(one(create("PASS", ["GET 200 /api/v1/orders", "POST 200 /api/v1/auth"])).status, "FAIL");
  assert.equal(one(create("PASS", ["POST 201 /api/v1/orders/draft"])).status, "FAIL");
  assert.equal(one(create("PASS", ["POST 201 /api/v1/orders [service-worker]"])).status, "FAIL");
  assert.equal(one(create("FAIL", [])).status, "BLOCKED");
  assert.equal(one(kase("L", "PASS", { kind: "load" })).status, "NEEDS_CLARIFICATION");
  const chain = run([create("FAIL", ["POST 500 /api/v1/orders"]), kase("D", "PASS", { needs: ["C"] })]);
  assert.deepEqual(chain.map(c => c.status), ["FAIL", "BLOCKED"]);
  assert.equal(verdict([kase("A", "PASS")]), "READY_FOR_QA_REVIEW");
  assert.equal(verdict([kase("A", "PASS")], ["gap"]), "HOLD");
  assert.equal(verdict([]), "HOLD");
});

test("judge: server errors, and forms that had to be refused", () => {
  const one = (c: CaseResult) => judge(["/api"], { api: ["/orders"] }, [c])[0]!.status;
  assert.equal(one(kase("E", "PASS", { kind: "load", api: ["GET 200 /api/orders", "GET 500 /api/orders/1"] })), "FAIL");
  assert.equal(one(kase("V", "PASS", { kind: "validate", api: ["POST 0 /api/orders"] })), "FAIL");
  assert.equal(one(kase("V", "PASS", { kind: "validate", api: [] })), "PASS");
});

test("checks: comparing and reading numbers", () => {
  const check = (extra: object) => ({ id: "x", what: "w", ...extra });
  assert.equal(compare(check({ equals: "a b" }), " a\n b ").matched, true);
  assert.equal(compare(check({ equals: "a" }), "a b").matched, false);
  assert.equal(compare(check({ contains: "b" }), "a b").matched, true);
  assert.equal(compare(check({ absent: "b" }), "a b").matched, false);
  assert.equal(compare(check({ changes_by: 1 }), "Total: 1,235", 1234).matched, true);
  assert.equal(compare(check({ changes_by: 1 }), "1234", 1234).matched, false);
  assert.throws(() => compare(check({ changes_by: 1 }), "3"), /before/);
  assert.equal(readNumber("जम्मा १२"), 12);
  assert.throws(() => readNumber("1 of 20"), /exactly one number/);
  assert.throws(() => readNumber("none"), /exactly one number/);
});

test("cases: strict file, and an approval ends when the case changes", () => {
  const name = newProject();
  replaceRules(name, RULES + "never_run:\n  - {module: orders2, reason: r}\n");
  const p = loadProject(name), rules = loadRules(name);
  const one = (extra: object = {}) => ({ id: "A", role: "admin", module: "orders", expected: "e", rules: ["ORD-1"], checks: [{ id: "c", what: "w", equals: "x" }], ...extra });
  const parse = (...cases: object[]) => parseCases(JSON.stringify(cases), p, rules);
  assert.equal(parse(one(), one({ id: "B", needs: ["A"] })).length, 2);
  for (const [bad, message] of [
    [{ status: "PASS" }, /unknown key status/], [{ id: "../x" }, /id must use/], [{ role: "root" }, /unknown role/], [{ module: "users" }, /not in rules/],
    [{ rules: ["NOPE"] }, /rules must list/], [{ rules: [] }, /rules must list/], [{ needs: ["B"] }, /earlier/], [{ kind: "validate", action: "create" }, /no action/],
    [{ action: "drop" }, /action must/], [{ checks: [{ id: "c", what: "w" }] }, /exactly one/], [{ checks: [{ id: "c", what: "w", equals: "a", absent: "b" }] }, /exactly one/],
    [{ checks: [{ id: "c", what: "w", equals: "{{phone}}" }] }, /Unknown test data/], [{ checks: [{ id: "c", what: "w", changes_by: "1" }] }, /wrong value/],
  ] as [object, RegExp][]) assert.throws(() => parse(one(bad)), message, JSON.stringify(bad));
  assert.deepEqual(draftCases(p, rules, "v1", JSON.stringify([one()])), ["A"]);
  const [saved] = parse(one()) as [ReturnType<typeof parse>[0] & object];
  approveCase(db, name, "v1", saved);
  assert.equal(caseApproved(db, name, "v1", saved), true);
  assert.equal(caseApproved(db, name, "v2", saved), false);
  assert.equal(caseApproved(db, name, "v1", { ...saved, expected: "other" }), false);
});

test("database: a file from the first version opens with its data", () => {
  const path = join(tmp, "old.db");
  openDb(path).close();
  const old = new DatabaseSync(path);
  old.exec("DROP TABLE ways; DROP TABLE check_results; DROP TABLE case_attempts; DROP INDEX one_running; ALTER TABLE runs DROP COLUMN plan; PRAGMA user_version = 1");
  old.exec("INSERT INTO projects VALUES ('p', 't'); INSERT INTO runs (project, environment, release_id, run_id, folder, status, details) VALUES ('p', 'uat', 'r', 'run-1', 'f', 'done', '{}')");
  old.close();
  const next = openDb(path);
  assert.equal(listRuns(next, "p").length, 1);
  assert.equal(next.prepare("SELECT count(*) AS n FROM case_attempts").get()!.n, 0);
  next.close();
});

test("report: escaping and video cleanup", () => {
  const runs = join(tmp, "reports");
  for (const run of ["old", "new", "newer"]) mkdirSync(join(runs, run, "evidence"), { recursive: true });
  for (const run of ["old", "new", "newer"]) for (const v of ["A.webm", "B.webm", "A.png"]) writeFileSync(join(runs, run, "evidence", v), "");
  writeFileSync(join(runs, "old/results.json"), '{"finished_at":"2026-01-01T00:00:00Z"}');
  writeFileSync(join(runs, "newer/results.json"), '{"finished_at":"2026-03-01T00:00:00Z"}');
  const r = report([
    kase("A", "PASS", { expected: "<b>", evidence: ["evidence/A.webm", "evidence/A.png"] }),
    kase("B", "FAIL", { evidence: ["evidence/B.webm"] }),
  ], { finished_at: "2026-02-01T00:00:00Z" });
  assert.match(render(r), /&lt;b&gt;/);
  assert.ok(render(r).indexOf('id="B"') < render(r).indexOf('id="A"'), "failed cases come first");
  assert.match(render({ ...r, gaps: ["<i>"] }), /Gap: &lt;i&gt;/);
  assert.deepEqual(changes(r, report([kase("A", "FAIL")])), ["A: Failed, now Passed", "B: new, Failed"]);
  assert.match(render(r, report([kase("A", "FAIL")])), /A: Failed, now Passed/);
  prunePassed(r, join(runs, "new"));
  assert.deepEqual(r.cases.map(c => c.evidence), [["evidence/A.png"], ["evidence/B.webm"]]);
  const stuck = render(report([kase("B", "FAIL", { evidence: ["evidence/B.webm"], clip: { video: "evidence/B.webm", moments: [{ at: 0, what: "Open" }, { at: 65.4, what: "Check: <b>", stuck: true }] } })]));
  assert.match(stuck, /<video [^>]*src="evidence\/B\.webm#t=65\.4"[\s\S]*Stuck at <a href="evidence\/B\.webm#t=65\.4">1:05<\/a> Check: &lt;b&gt;/);
  dropOldVideos(r, join(runs, "new"));
  assert.deepEqual(["old", "new", "newer"].map(d => existsSync(join(runs, d, "evidence/B.webm"))), [false, true, true]);
});

test("video: waiting is shortened, steps are not", () => {
  const time = shortTime([{ from: 0, to: 1000 }, { from: 60_000, to: 60_500 }, { from: 120_000, to: 150_000 }]);
  assert.equal(time(1500), 1500);
  assert.ok(time(59_000) - time(2000) <= 600, "a minute of waiting takes about half a second");
  assert.equal(time(60_500) - time(60_000), 500);
  assert.ok(time(150_000) - time(120_000) < 2500, "a long step keeps its start and end");
  for (let t = 0; t < 152_000; t += 100) assert.ok(time(t + 100) > time(t), `frames stay in order at ${t}`);
  for (const bad of ["", "not a video", "\x1a\x45\xdf\xa3\x84abc"]) {
    const path = file("bad.webm", bad);
    assert.equal(retime(path, t => t), false);
    assert.equal(readFileSync(path, "utf8"), bad);
  }
});

test("validate: permissions, evidence and verdict", () => {
  const request: RunRequest = {
    environment: "uat", release_id: "r", scope: "full", selected_case_ids: ["A"], approved_case_ids: ["A"],
    allowed_mutations: ["create"], cleanup_delete_approved: false, budget: { max_minutes: 1, max_actions_per_case: 1, max_recoveries_per_case: 1 },
  };
  const context = { cases: [{ id: "A", role: "admin", mutations: ["create" as const], expected: "e" }], roles: ["admin"], production: false };
  assert.deepEqual(validateRequest(request, context), []);
  assert.match(validateRequest({ ...request, approved_case_ids: [], allowed_mutations: [] }, { ...context, roles: [] }).join(), /role.*mutation.*not approved/);
  assert.throws(() => validateRequest(request, { ...context, production: true }), /Production/);
  assert.throws(() => validateRequest({ ...request, allowed_mutations: ["delete"] }, context), /separate approval/);
  file("proof.png", "x");
  const done = report([kase("A", "PASS", { evidence: ["proof.png"] })], {
    verdict: "READY_FOR_QA_REVIEW", scope: "full", browser: "b", build_id: null, usage: null, cleanup_status: "", created_records: [], started_at: "t", finished_at: "t" });
  validateResult(request, context, done, tmp);
  assert.throws(() => validateResult(request, context, { ...done, verdict: "HOLD" }, tmp), /must be READY/);
  assert.throws(() => validateResult({ ...request, approved_case_ids: [] }, context, done, tmp), /no approved expectation/);
  assert.throws(() => validateResult(request, context, { ...done, cases: [kase("A", "PASS", { evidence: ["../x"] })] }, tmp), /evidence/);
});

test("plan and releases: one plan per note, earlier runs found by its text", () => {
  const name = newProject();
  writeFileSync(join(projectDir(name), "memory/modules/deliveries.md"), "");
  const note = file("v1.html", "<style>p{}</style><ul><li>Delivery has <b>email</b></li></ul>");
  const { path } = makePlan(db, name, note);
  assert.match(readFileSync(path, "utf8"), /\| R1 \| Delivery has email \|/);
  assert.match(readFileSync(path, "utf8"), /deliveries\.md/);
  assert.equal(makePlan(db, name, note).message, "Plan exists, use it.");
  writeFileSync(note, "<p>changed</p>");
  assert.match(makePlan(db, name, note).message, /^NOTE CHANGED/);

  const results = file("results.json", JSON.stringify(report([kase("A", "FAIL")])));
  importRun(db, name, results);
  importRun(db, name, results);
  linkRelease(db, name, "<p>Email  added</p>", "r");
  assert.equal(listRuns(db, name).length, 1);
  assert.deepEqual(loadRun(db, listRuns(db, name)[0]!.id).cases, [kase("A", "FAIL")]);
  assert.deepEqual(earlierRuns(db, name, "<div><b>email</b> added</div>").map(r => r.cases), [{ A: "FAIL" }]);
  assert.deepEqual(earlierRuns(db, name, "<p>Email removed</p>"), []);
});

test("memory: checked, versioned, and only what a run needs", () => {
  const name = newProject();
  setSecret(name, "uat", "admin", "a@example.com", "s3cret-pass");
  const p = loadProject(name);
  const text = (body: string) => `---\nmodule: orders\nabout: Order list\nlast_verified: 2026-01-01\nenvironment: uat\n---\n## Navigation\n${body}\n## Steps\n## Fixtures\n## Teardown\n## Traps\n`;
  saveMemory(db, p, "orders", text("Menu > Orders"));
  saveMemory(db, p, "orders", text("Sidebar > Orders"));
  assert.match(db.prepare("SELECT body FROM memory_history WHERE project = ?").get(name)!.body as string, /Menu > Orders/);
  assert.throws(() => saveMemory(db, p, "orders", text("use s3cret-pass")), /stored username or password/);
  assert.throws(() => saveMemory(db, p, "orders", text("x\n".repeat(150))), /shorten/);
  assert.throws(() => saveMemory(db, p, "orders", text("").replace("## Traps", "")), /Traps/);
  assert.match(readMemory(name, []), /- orders: Order list/);
  assert.doesNotMatch(readMemory(name, []), /Sidebar/);
  assert.match(readMemory(name, ["orders"], new Date("2026-03-01")), /may be outdated[\s\S]*Sidebar/);
  assert.doesNotMatch(readMemory(name, ["orders"], new Date("2026-01-05")), /outdated/);
});

test("memory: single facts are added, corrected, and reviewed", async () => {
  const name = newProject();
  setSecret(name, "uat", "admin", "a@example.com", "s3cret-pass");
  const p = loadProject(name);
  const add = (module: string, heading: string, fact: string, from = "app") => addFact(db, p, module, heading, fact, from);
  await addSource(db, name, file("order-guide.md", "Open Orders, then press New."), {});
  assert.match(reviewMemory(p).join("\n"), /tutorial order-guide[\s\S]*No overview of the app/);

  assert.equal(add("orders", "Steps", "Press New to add an order", "knowledge:order-guide"), true);
  assert.equal(add("orders", "Steps", "press New, to add an order."), false);
  add("orders", "Navigation", "Orders are in the side menu");
  add("app", "Purpose", "Shops track their orders", "owner");
  assert.deepEqual(reviewMemory(p), []);
  assert.match(readMemory(name, ["orders"]), /## Navigation\n- Orders are in the side menu \[app, \d{4}-\d\d-\d\d\]\n## Steps\n- Press New to add an order \[knowledge:order-guide, /);

  assert.equal(fixFact(db, p, "orders", "side menu", "Orders are in the top menu", "owner"), "Orders are in the side menu");
  assert.match(readMemory(name, ["orders"]), /top menu \[owner, /);
  assert.match(db.prepare("SELECT body FROM memory_history WHERE project = ? ORDER BY id DESC").get(name)!.body as string, /side menu/);
  add("orders", "Traps", "Orders load slowly");
  assert.throws(() => fixFact(db, p, "orders", "Orders", "x"), /2 facts contain/);
  assert.throws(() => fixFact(db, p, "orders", "nowhere", "x"), /No fact contains/);
  assert.throws(() => fixFact(db, p, "orders", "module: orders"), /No fact contains/);
  fixFact(db, p, "orders", "load slowly");
  assert.doesNotMatch(readMemory(name, ["orders"]), /slowly/);

  assert.throws(() => add("orders", "Secrets", "x"), /Use one of these headings/);
  assert.throws(() => add("orders", "Steps", "log in with s3cret-pass"), /stored username or password/);
  assert.throws(() => add("orders", "Steps", "x".repeat(301)), /at most 300/);
  assert.throws(() => add("orders", "Steps", "x", "knowledge:none"), /--from must be/);
  assert.throws(() => add("../evil", "Steps", "x"), /Invalid module name/);

  assert.match(reviewMemory(p, new Date(Date.now() + 40 * 86_400_000)).join("\n"), /orders: not confirmed for over 30 days[\s\S]*Press New/);
  add("app", "Navigation", "Orders are in the top menu");
  assert.match(reviewMemory(p).join("\n"), /also written in app, keep one/);
  const sources = join(projectDir(name), "knowledge/sources.yaml");
  writeFileSync(sources, readFileSync(sources, "utf8") + "  changed: 2999-01-01\n");
  assert.match(reviewMemory(p).join("\n"), /document changed since[\s\S]*Press New/);
  writeFileSync(sources, "[]\n");
  assert.match(reviewMemory(p).join("\n"), /no longer there[\s\S]*Press New/);

  for (let i = 0; i < 115; i++) add("orders", "Traps", `Trap number ${i}`);
  assert.match(reviewMemory(p).join("\n"), /orders is nearly full/);
  assert.throws(() => { for (let i = 200; i < 260; i++) add("orders", "Traps", `Trap number ${i}`); }, /is full \(150 lines\), so nothing was saved/);
  assert.match(readMemory(name, ["orders"]), /Press New/);
});

/** A minimal but valid PDF holding one line of text. */
function pdf(text: string) {
  const stream = `BT /F1 12 Tf 20 100 Td (${text}) Tj ET`;
  const objects = ["<</Type/Catalog/Pages 2 0 R>>", "<</Type/Pages/Kids[3 0 R]/Count 1>>",
    "<</Type/Page/Parent 2 0 R/MediaBox[0 0 300 200]/Contents 4 0 R/Resources<</Font<</F1 5 0 R>>>>>>",
    `<</Length ${stream.length}>>stream\n${stream}\nendstream`, "<</Type/Font/Subtype/Type1/BaseFont/Helvetica>>"];
  let out = "%PDF-1.4\n";
  const offsets = objects.map((o, i) => { const at = out.length; out += `${i + 1} 0 obj${o}endobj\n`; return at; });
  const xref = out.length;
  out += `xref\n0 6\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, "0")} 00000 n \n`).join("")}`;
  return out + `trailer<</Size 6/Root 1 0 R>>\nstartxref\n${xref}\n%%EOF`;
}

test("knowledge: web page, PDF and Nepali text are searchable and separate per project", async () => {
  const name = newProject(), other = newProject();
  let page = "<title>t</title><nav>Menu</nav><div>Add a beneficiary</div><p>लाभग्राही थप्नुहोस्</p><script>secret()</script>";
  const server = createServer((_, res) => { res.setHeader("content-type", "text/html; charset=utf-8"); res.end(page); }).listen(0, "127.0.0.1");
  await new Promise(done => server.once("listening", done));
  try {
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/help/guide`;
    assert.equal((await addSource(db, name, url)).id, "guide");
    await addSource(db, name, file("manual.pdf", pdf("Refunds need a manager")), { kind: "requirement" });
    assert.equal(search(db, name, "refunds manager")[0]!.source, "manual");
    assert.equal(search(db, name, "लाभग्राही")[0]!.source, "guide");
    assert.deepEqual(search(db, name, "secret"), []);
    assert.deepEqual(search(db, other, "beneficiary"), []);
    await assert.rejects(addSource(db, name, url), /already exists/);
    await assert.rejects(addSource(db, name, file("a.png", "x")), /Cannot read/);
    assert.deepEqual(await refreshSources(db, name), { changed: [], failed: [] });
    page = "<p>Remove a beneficiary</p>";
    assert.deepEqual((await refreshSources(db, name)).changed, ["guide"]);
    assert.deepEqual(search(db, name, "लाभग्राही"), []);
    assert.equal(listSources(name).length, 2);
  } finally {
    server.close();
  }
});

test("skill: installs, and its examples are valid", () => {
  process.env.CLAUDE_CONFIG_DIR = join(tmp, "claude");
  assert.throws(() => installSkill("other"), /qa guide/);
  const home = process.env.HOME;
  process.env.HOME = join(tmp, "user");
  try { assert.equal(installSkill("codex"), join(tmp, "user/.agents/skills/ai-qa/SKILL.md")); } finally { process.env.HOME = home; }
  assert.match(guide(), /^# AI-QA/);
  const path = installSkill("claude");
  assert.equal(path, join(tmp, "claude/skills/ai-qa/SKILL.md"));
  const skill = readFileSync(path, "utf8");
  assert.match(skill, /^---\nname: ai-qa\ndescription: /);
  const example = (kind: string) => new RegExp("```" + kind + "\\n([\\s\\S]*?)```").exec(skill)![1]!;
  const name = newProject();
  addDraft(db, name, example("yaml"));
  draftCases(loadProject(name), loadRules(name), "v1", example("json"));
  saveMemory(db, loadProject(name), "orders", example("markdown"));
  const help = spawnSync(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), "--help"], { encoding: "utf8" }).stdout;
  for (const [, group, action] of skill.matchAll(/`qa ([a-z-]+) ([a-z]+)/g)) assert.match(help, new RegExp(`qa ${group} [^\\n]*\\b${action}\\b`), `${group} ${action}`);
  const listed = /Commands: (.*?)\. At most/.exec(skill)![1]!.match(/[a-z][a-z-]+/g)!;
  assert.deepEqual(Object.keys(COMMANDS).filter(c => !listed.includes(c)), ["screenshot", "go-forward"], "left out on purpose");
  assert.deepEqual(listed.filter(c => !Object.hasOwn(COMMANDS, c)), []);
  for (const rule of denyRules().permissions.deny) assert.match(rule, /^(Read|Edit)\(\/\/[^/]/);
  assert.equal(missingDenyRules().rules.length, 4);
  writeFileSync(join(tmp, "claude/settings.json"), JSON.stringify(denyRules(), null, 2));
  assert.equal(missingDenyRules().rules.length, 0);
});

test("command line: decisions are refused without a terminal", () => {
  const name = newProject();
  replaceRules(name, RULES);
  draftCases(loadProject(name), loadRules(name), "v1", "[]");
  const qa = (...args: string[]) => spawnSync(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), ...args], { encoding: "utf8", input: "yes\nyes\n" });
  for (const args of [["cases", "approve", name, "v1"], ["rules", "import", name, file("r.yaml", RULES)], ["secret", "set", name, "uat", "admin"], ["project", "remove", name], ["project", "approve", name]]) {
    const { status, stderr } = qa(...args);
    assert.equal(status, 1);
    assert.match(stderr, /by a person, in a terminal/);
  }
  assert.match(qa("rules", "show", name).stdout, /^ORD-1 \[orders\]/);
  assert.equal(qa("project", "check", name).status, 1);
  assert.match(qa("run", "list", name).stdout, /No runs yet/);
  assert.match(qa("--version").stdout, /^\d+\.\d+\.\d+/);
  assert.match(qa("--nope").stderr, /See: qa --help/);
  assert.match(qa("constructor").stderr, /Unknown command/);
});
