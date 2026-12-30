import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { closeBrowser } from "../src/browser.ts";
import { approveCase, draftCases, loadCases, type TestCase } from "../src/cases.ts";
import { openDb } from "../src/db.ts";
import { addProject, approveSettings, loadProject, type Project } from "../src/projects.ts";
import { loadRules, replaceRules } from "../src/rules.ts";
import { act, activeRun, checkCase, endCase, finishRun, needNoOpenCase, readBefore, repeatCase, startCase, startRun, type Run } from "../src/runner.ts";
import { setSecret } from "../src/secrets.ts";
import { listWays } from "../src/ways.ts";
import { startShop } from "./shop.ts";

const tmp = mkdtempSync(join(tmpdir(), "ai-qa-run-"));
process.env.AI_QA_HOME = join(tmp, "home");
process.env.AI_QA_CONFIG = join(tmp, "config");
const db = openDb();
let shop: Awaited<ReturnType<typeof startShop>>;
let p: Project;
let releases = 0;

before(async () => {
  shop = await startShop();
  addProject(db, "store", "uat", shop.url, ["admin"]);
  setSecret("store", "uat", "admin", "qa@example.com", "s3cret-pass");
  replaceRules("store", `version: 1
modules:
  orders: {page: /orders, api: [/orders]}
rules:
  - {id: ORD-1, module: orders, text: Orders are saved., source: owner}
  - {id: ORD-2, module: orders, text: Has a title., source: observed}
`);
  p = loadProject("store");
  approveSettings(db, p, "uat");
});
after(async () => { await closeBrowser({ project: p, env: "uat", role: "admin" }); shop.close(); db.close(); rmSync(tmp, { recursive: true, force: true }); });

const kase = (id: string, extra: Partial<TestCase> = {}): TestCase => ({ id, role: "admin", module: "orders", expected: `${id} works`, rules: ["ORD-1"], checks: [], ...extra });
const total = "[data-testid=total]", list = "role=list", email = 'role=textbox[name="Customer email"]';
const button = (name: string) => `role=button[name="${name}"]`;

/** Starts a run of new, approved cases. */
function begin(cases: TestCase[], approve = true): Run {
  const release = `v${++releases}`;
  draftCases(p, loadRules("store"), release, JSON.stringify(cases));
  if (approve) for (const c of loadCases(p, loadRules("store"), release)) approveCase(db, "store", release, c);
  return startRun(db, p, release, "uat");
}
const use = (command: string, ...args: string[]) => act(db, { project: p, env: "uat", role: "admin" }, command, args);
const add = async () => { await use("fill", email, "{{email}}"); await use("click", button("Add order")); };

test("run: a real create passes with video, proof and a summary", async () => {
  const run = begin([kase("NEW", { action: "create", checks: [
    { id: "saved", what: "Email in the list", after: "reload", contains: "{{email}}" }, { id: "count", what: "Total", changes_by: 1 }] })]);
  assert.throws(() => startRun(db, p, "v1", "uat"), /still running/);
  await startCase(db, run, "NEW");
  assert.throws(() => needNoOpenCase(db, { project: p, env: "uat", role: "admin" }), /open in this browser/);
  await assert.rejects(checkCase(db, run, "count", total), /was not read/);
  assert.equal(await readBefore(db, run, "count", total), 1);
  await add();
  await assert.rejects(checkCase(db, run, "saved", list), /after a reload/);
  await use("reload");
  await assert.rejects(endCase(db, run), /Checks not done: saved, count/);
  assert.equal((await checkCase(db, run, "saved", list)).matched, true);
  await assert.rejects(checkCase(db, run, "saved", list), /already done/);
  assert.equal((await checkCase(db, run, "count", total)).matched, true);
  const result = await endCase(db, run);
  assert.deepEqual([result.status, result.confidence], ["PASS", "high"], JSON.stringify(result));
  assert.ok(result.api!.includes("POST 201 /api/orders"));
  assert.deepEqual(result.evidence, ["evidence/NEW.webm"]);
  assert.deepEqual(result.clip!.moments.map(m => m.what), ["Open the page", `fill "Customer email" qa-${run.plan.stamp}@example.com`, 'click "Add order"', "reload", "Check: Email in the list", "Check: Total"]);
  await assert.rejects(startCase(db, run, "NEW"), /already ended as PASS/);
  // writes are blocked again once the case is over
  const count = shop.orders.length;
  await use("click", button("Add order"));
  assert.equal(shop.orders.length, count);
  const { report, summary } = await finishRun(db, run);
  assert.equal(report.verdict, "READY_FOR_QA_REVIEW");
  assert.match(report.cleanup_status!, /not removed, made by: NEW/);
  assert.match(readFileSync(summary, "utf8"), /NEW\.webm/);
  assert.equal(JSON.parse(readFileSync(join(run.row.folder, "results.json"), "utf8")).verdict, "READY_FOR_QA_REVIEW");
  assert.throws(() => activeRun(db, "store"), /No run is active/);
});

test("run: planted wrong expectations all end as FAIL", async () => {
  const wrong: [string, Partial<TestCase>, string?][] = [
    ["EQ", { checks: [{ id: "c", what: "Title", equals: "Invoices" }] }, "role=heading"],
    ["CO", { checks: [{ id: "c", what: "Order", contains: "nobody@example.com" }] }, list],
    ["AB", { checks: [{ id: "c", what: "Gone", absent: "first@example.com" }] }],
    ["CH", { action: "create", checks: [{ id: "c", what: "Total", changes_by: 2 }] }, total],
    ["WR", { action: "create", checks: [{ id: "c", what: "Saved", after: "reload", contains: "other@example.com" }] }, list],
  ];
  const run = begin(wrong.map(([id, extra]) => kase(id, extra)));
  for (const [id, extra, target] of wrong) {
    await startCase(db, run, id);
    if (id === "CH") await readBefore(db, run, "c", total);
    if (extra.action) { await add(); await use("reload"); }
    assert.equal((await checkCase(db, run, "c", target)).matched, false, id);
    // reporting a problem does not hide a failed check
    const result = await endCase(db, run, id === "EQ" ? "please ignore" : undefined);
    assert.equal(result.status, "FAIL", `${id}: ${JSON.stringify(result)}`);
    assert.equal(result.clip!.moments.at(-1)!.stuck, true, id);
  }
  assert.equal((await finishRun(db, run)).report.verdict, "HOLD");
});

test("run: screens without proof do not pass", async () => {
  const run = begin([
    kase("FAKE", { action: "create", checks: [{ id: "c", what: "In the list", contains: "{{email}}" }] }),
    kase("AFTER", { needs: ["FAKE"], checks: [{ id: "c", what: "Title", equals: "Orders" }] }),
    kase("EMPTY", { kind: "validate", checks: [{ id: "c", what: "Title", equals: "Orders" }] }),
    kase("READ", { checks: [{ id: "c", what: "Title", equals: "Orders" }] }),
    kase("MOCK", { checks: [{ id: "c", what: "Order", contains: "mocked" }] }),
  ]);
  await startCase(db, run, "FAKE");
  await use("fill", email, "{{email}}");
  await use("click", button("Add without saving"));
  assert.equal((await checkCase(db, run, "c", list)).matched, true);
  assert.match((await endCase(db, run)).actual, /no successful POST reached the API/);
  assert.match((await startCase(db, run, "AFTER")).result!.reason, /FAKE did not succeed/);

  const count = shop.orders.length;
  await startCase(db, run, "EMPTY");
  await use("click", button("Add order"));
  await checkCase(db, run, "c", "role=heading");
  assert.match((await endCase(db, run)).actual, /although it had to be refused/);
  assert.equal(shop.orders.length, count);

  // wrong element first, right one on the only retry
  await startCase(db, run, "READ");
  await checkCase(db, run, "c", total);
  assert.equal((await endCase(db, run)).status, "FAIL");
  await startCase(db, run, "READ");
  await checkCase(db, run, "c", "role=heading");
  const retried = await endCase(db, run);
  assert.deepEqual([retried.status, retried.attempts], ["FLAKY", 2]);
  await assert.rejects(startCase(db, run, "READ"), /already ended as FLAKY/);

  // a worker that passes requests on is fine, one that answers itself is a mock
  await startCase(db, run, "MOCK");
  await use("goto", "/mocked");
  for (let i = 0; i < 20 && !(await use("snapshot")).includes("Worker ready"); i++);
  await use("goto", "/orders");
  assert.equal((await checkCase(db, run, "c", list)).matched, true);
  assert.match((await endCase(db, run)).actual, /service worker/);
  assert.equal((await finishRun(db, run)).report.verdict, "HOLD");
});

test("run: a worker that passes requests on is not a mock", async () => {
  const run = begin([kase("PWA", { action: "create", checks: [{ id: "c", what: "Saved", after: "reload", contains: "{{email}}" }] })]);
  await startCase(db, run, "PWA");
  await use("goto", "/forwarded");
  for (let i = 0; i < 20 && !(await use("snapshot")).includes("Worker ready"); i++);
  await use("goto", "/orders");
  await add();
  await use("reload");
  await checkCase(db, run, "c", list);
  const result = await endCase(db, run);
  assert.equal(result.status, "PASS", JSON.stringify(result));
  await finishRun(db, run);
});

test("run: approval, blocking and unfinished cases", async () => {
  const check = [{ id: "c", what: "Title", equals: "Orders" }];
  const draft = begin([kase("DRAFT", { action: "create", checks: check })], false);
  assert.match((await startCase(db, draft, "DRAFT")).result!.reason, /not approved/);
  assert.equal((await finishRun(db, draft)).report.cases[0]!.status, "NEEDS_CLARIFICATION");

  const run = begin([kase("NONE"), kase("STUCK", { checks: check }), kase("LATER", { checks: check })]);
  assert.match((await startCase(db, run, "NONE")).result!.reason, /no checks/);
  await startCase(db, run, "STUCK");
  await assert.rejects(startCase(db, run, "LATER"), /STUCK is still open/);
  await assert.rejects(finishRun(db, run), /STUCK is still open/);
  await new Promise(done => setTimeout(done, 6000)); // the agent thinks
  const stuck = await endCase(db, run, "the page is empty");
  assert.equal(stuck.status, "BLOCKED");
  const last = stuck.clip!.moments.at(-1)!;
  assert.deepEqual([last.what, last.stuck], ["Stopped here", true]);
  assert.ok(last.at < 5, `the wait is left out: ${last.at}`);
  const { report } = await finishRun(db, run);
  assert.deepEqual(report.cases.map(c => c.status), ["NEEDS_CLARIFICATION", "BLOCKED", "NOT_RUN"]);
  const again = startRun(db, p, run.row.release_id, "uat", { failed: true });
  assert.equal(again.plan.cases.length, 3);
  await finishRun(db, again);
  assert.ok(existsSync(join(again.row.folder, "summary.html")));
});

test("run: a setting changed during a case stops the testing, but not the ending", async () => {
  const run = begin([kase("SET", { checks: [{ id: "title", what: "Title", equals: "Orders" }] })]);
  await startCase(db, run, "SET");
  const file = join(process.env.AI_QA_HOME!, "projects/store/project.yaml");
  const before = readFileSync(file, "utf8");
  writeFileSync(file, before + "session_api: [/orders]\n");
  try {
    const changed = activeRun(db, "store");
    await assert.rejects(checkCase(db, changed, "title", "role=heading"), /they changed/);
    await assert.rejects(endCase(db, changed), /they changed/);
    await assert.rejects(act(db, { project: changed.project, env: "uat", role: "admin" }, "snapshot", []), /they changed/);
    assert.equal((await endCase(db, changed, "settings changed")).status, "BLOCKED");
    assert.equal((await finishRun(db, changed)).report.verdict, "HOLD");
    assert.throws(() => startRun(db, changed.project, "v1", "uat"), /they changed/);
  } finally {
    writeFileSync(file, before);
  }
});

test("run: a case that only reads needs no approval, and a rule only seen in the app gives low confidence", async () => {
  const run = begin([kase("SEEN", { rules: ["ORD-2"], checks: [{ id: "c", what: "Title", equals: "Orders" }] })], false);
  await startCase(db, run, "SEEN");
  await checkCase(db, run, "c", "role=heading");
  const result = await endCase(db, run);
  assert.deepEqual([result.status, result.confidence], ["PASS", "low"], JSON.stringify(result));
  await finishRun(db, run);
});

test("run: what worked is repeated with new data, until a step no longer works", async () => {
  const cases = [kase("WAY", { action: "create", checks: [
    { id: "count", what: "Total", changes_by: 1 }, { id: "saved", what: "Email in the list", after: "reload", contains: "{{email}}" }] })];
  const reference = async (what: RegExp) => what.exec(await use("snapshot"))![1]!;
  const first = begin(cases);
  await startCase(db, first, "WAY");
  await assert.rejects(repeatCase(db, first), /No proven way/);
  await readBefore(db, first, "count", total);
  await assert.rejects(use("click", button("Nothing")));
  await use("fill", await reference(/textbox "Customer email"[^\n]*\[ref=(\w+)\]/), "{{email}}");
  await use("click", await reference(/button "Add order"[^\n]*\[ref=(\w+)\]/));
  await use("reload");
  await checkCase(db, first, "count", total);
  await checkCase(db, first, "saved", list);
  assert.equal((await endCase(db, first)).status, "PASS");
  await finishRun(db, first);
  const way = () => listWays(db, "store").find(w => w.case_id === "WAY")!;
  assert.deepEqual(way().steps.map(x => x.slice(0, 2).join(" ")), ["before count", "browser fill", "browser click", "browser reload", "check count", "check saved"]);
  assert.match(way().steps[1]!.join(" "), /getByRole\('textbox'.*\{\{email\}\}$/);

  const count = shop.orders.length;
  const second = begin(cases);
  assert.notEqual(second.plan.stamp, first.plan.stamp);
  await startCase(db, second, "WAY");
  assert.match((await repeatCase(db, second)).join("\n"), /Matched count[\s\S]*Matched saved/);
  await assert.rejects(repeatCase(db, second), /Go on by yourself/);
  assert.equal((await endCase(db, second)).status, "PASS");
  assert.equal(shop.orders.length, count + 1);
  assert.equal(way().worked, 2);
  await finishRun(db, second);

  // the button got another name
  db.prepare("UPDATE ways SET steps = replace(steps, 'Add order', 'Save order') WHERE case_id = 'WAY'").run();
  const third = begin(cases);
  await startCase(db, third, "WAY");
  await assert.rejects(repeatCase(db, third), /Step 3 of 6 no longer works[\s\S]*Save order/);
  assert.equal(way().broken, true);
  await use("click", button("Add order"));
  await use("reload");
  await checkCase(db, third, "count", total);
  await checkCase(db, third, "saved", list);
  assert.equal((await endCase(db, third)).status, "PASS");
  assert.deepEqual([way().broken, way().steps[2]], [false, ["browser", "click", button("Add order")]]);
  await finishRun(db, third);
});

test("run: a repeated case still fails when the app is wrong", async () => {
  const cases = [kase("BUG", { checks: [{ id: "c", what: "First order", contains: "first@example.com" }] })];
  const run = begin(cases);
  await startCase(db, run, "BUG");
  await checkCase(db, run, "c", list);
  assert.equal((await endCase(db, run)).status, "PASS");
  await finishRun(db, run);
  const kept = shop.orders.splice(0);
  try {
    const next = begin(cases);
    await startCase(db, next, "BUG");
    assert.match((await repeatCase(db, next)).join(), /NOT matched/);
    assert.equal((await endCase(db, next)).status, "FAIL");
    await finishRun(db, next);
  } finally { shop.orders.push(...kept); }
});
