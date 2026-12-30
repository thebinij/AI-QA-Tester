import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import * as browser from "./browser.ts";
import { caseReady, fillIn, loadCases, takeOut, testData, type TestCase } from "./cases.ts";
import { compare, readNumber, type Check } from "./checks.ts";
import { judge, relevantCalls, verdict } from "./judge.ts";
import { projectDir } from "./paths.ts";
import { loadProject, needSettings, type Project } from "./projects.ts";
import { dropOldVideos, prunePassed } from "./report.ts";
import { loadRules, type Rules } from "./rules.ts";
import { loadRun, writeSummary, type RunRow } from "./runs.ts";
import { getSecrets } from "./secrets.ts";
import { need, UserError, type CaseResult, type Report, type Status } from "./types.ts";
import { validateRequest, validateResult, type Context, type RunRequest } from "./validate.ts";
import { retime, shortTime } from "./video.ts";
import { breakWay, knownWay, saveWay, type Step } from "./ways.ts";

/** Fixed when the run starts. Later edits of the cases file belong to the next run. */
type Plan = { cases: TestCase[]; scope: "full" | "release" | "failed"; stamp: string; max_minutes: number };
export type Run = { row: RunRow; plan: Plan; project: Project; rules: Rules };
type Attempt = { attempt: number; started_at: string; actions: string[][]; steps: Step[]; numbers: Record<string, number>; moments: Moment[] };
/** What was done when, by the clock. The first one begins with the video. */
type Moment = { what: string; from: number; to: number; stuck?: boolean };

const MAX_ACTIONS = 60;
const MAX_ATTEMPTS = 2;
const POLL_MS = 5000;
/** Commands that only look, so they are no part of the way. */
const LOOKS = ["snapshot", "find", "screenshot", "tab-list"];
/** How many arguments of a command name an element. */
const ELEMENTS: Record<string, number> = { click: 1, dblclick: 1, hover: 1, fill: 1, select: 1, check: 1, uncheck: 1, drag: 2 };
const now = () => new Date().toISOString();

export function startRun(db: DatabaseSync, project: Project, release: string, env: string, options: { cases?: string[]; failed?: boolean; minutes?: number } = {}): Run {
  need(project.environments[env], `Unknown environment ${env}. Known: ${Object.keys(project.environments).join(", ")}`);
  needSettings(db, project, env);
  const active = db.prepare("SELECT run_id FROM runs WHERE project = ? AND environment = ? AND status = 'running'").get(project.name, env);
  need(!active, `${active?.run_id as string} is still running on ${env}. Continue it (qa run status ${project.name}) or end it (qa run finish ${project.name}).`);
  const all = loadCases(project, loadRules(project.name), release);
  let wanted = options.cases?.length ? options.cases : all.map(c => c.id);
  if (options.failed) {
    const last = db.prepare("SELECT id FROM runs WHERE project = ? AND environment = ? AND release_id = ? AND status = 'done' ORDER BY started_at DESC, id DESC LIMIT 1").get(project.name, env, release);
    need(last, `No earlier run of ${release} on ${env}.`);
    const passed = new Set(db.prepare("SELECT case_id FROM case_results WHERE run = ? AND status = 'PASS'").all(last.id!).map(r => r.case_id));
    wanted = all.map(c => c.id).filter(id => !passed.has(id));
    need(wanted.length, "Every case passed in the last run.");
  }
  // a case cannot run without the ones it needs, so they come along
  const chosen = new Set(wanted);
  for (const c of all.toReversed()) if (chosen.has(c.id)) for (const id of c.needs ?? []) chosen.add(id);
  for (const id of chosen) need(all.some(c => c.id === id), `Unknown case ${id}.`);
  const started = now();
  const stamp = started.replace(/\D/g, "").slice(0, 14);
  const cases = all.filter(c => chosen.has(c.id));
  const plan: Plan = { cases, stamp, scope: options.failed ? "failed" : cases.length === all.length ? "full" : "release", max_minutes: options.minutes ?? 60 };
  const run_id = `run-${stamp.slice(0, 8)}-${stamp.slice(8)}`;
  const folder = join(projectDir(project.name), "reports", env, release, run_id);
  const details = { gaps: [], browser: "Chromium (playwright-cli)", build_id: null, usage: null, created_records: [], cleanup_status: "" };
  validateRequest(...request(db, project, release, env, plan, new Set()));
  mkdirSync(join(folder, "evidence"), { recursive: true });
  db.prepare("INSERT INTO runs (project, environment, release_id, run_id, folder, status, verdict, scope, started_at, details, plan) VALUES (?, ?, ?, ?, ?, 'running', 'HOLD', ?, ?, ?, ?)")
    .run(project.name, env, release, run_id, folder, plan.scope, started, JSON.stringify(details), JSON.stringify(plan));
  return activeRun(db, project.name, env);
}

/** The running run. The environment may be left out if only one is running. */
export function activeRun(db: DatabaseSync, name: string, env?: string): Run {
  const rows = db.prepare("SELECT id, folder, run_id, release_id, environment, verdict, finished_at, plan FROM runs WHERE project = ? AND status = 'running' AND (? IS NULL OR environment = ?)")
    .all(name, env ?? null, env ?? null) as (RunRow & { plan: string })[];
  need(rows.length, `No run is active. Start one: qa run start ${name} <release>`);
  need(rows.length === 1, `Several runs are active. Add --env ${rows.map(r => r.environment).join(" or ")}.`);
  const { plan, ...row } = rows[0]!;
  return { row, plan: JSON.parse(plan), project: loadProject(name), rules: loadRules(name) };
}

/** Why a case cannot give a verdict, whatever the page shows. */
function obstacle(db: DatabaseSync, project: Project, rules: Rules, release: string, env: string, c: TestCase): [Status, string] | undefined {
  if (!c.checks.length) return ["NEEDS_CLARIFICATION", "The case has no checks."];
  const gone = c.rules.find(id => !rules.rules.some(r => r.id === id));
  if (gone) return ["NEEDS_CLARIFICATION", `Rule ${gone} no longer exists.`];
  if (!caseReady(db, project.name, release, c)) return ["NEEDS_CLARIFICATION", "The case changes data and is not approved, or it changed after this run started."];
  if (c.action && project.environments[env]!.production) return ["BLOCKED", "Production is read-only."];
  if (!getSecrets(project.name, env)[c.role]) return ["BLOCKED", `No password stored for ${c.role}.`];
  return undefined;
}

/** What the run was allowed to do, in the form validate.ts checks. A case that already ran was approved at that time. */
function request(db: DatabaseSync, project: Project, release: string, env: string, plan: Plan, ran: Set<string>): [RunRequest, Context] {
  const rules = loadRules(project.name);
  const approved = plan.cases.filter(c => ran.has(c.id) || obstacle(db, project, rules, release, env, c)?.[0] !== "NEEDS_CLARIFICATION");
  const production = project.environments[env]!.production === true;
  const allowed = production ? [] : [...new Set(approved.flatMap(c => c.action ?? []))];
  return [{
    environment: env, release_id: release, scope: plan.scope, selected_case_ids: plan.cases.map(c => c.id), approved_case_ids: approved.map(c => c.id),
    allowed_mutations: allowed, cleanup_delete_approved: allowed.includes("delete"),
    budget: { max_minutes: plan.max_minutes, max_actions_per_case: MAX_ACTIONS, max_recoveries_per_case: MAX_ATTEMPTS - 1 },
  }, {
    cases: plan.cases.map(c => ({ id: c.id, role: c.role, mutations: c.action ? [c.action] : [], expected: c.expected })),
    roles: Object.keys(getSecrets(project.name, env)), production,
  }];
}

const session = (run: Run, c: TestCase): browser.Session => ({ project: run.project, env: run.row.environment, role: c.role });
const planned = (run: Run, id: string) => {
  const c = run.plan.cases.find(x => x.id === id);
  need(c, `${id} is not part of this run. Cases: ${run.plan.cases.map(x => x.id).join(", ")}`);
  return c;
};
const results = (db: DatabaseSync, run: Run) => new Map(loadRun(db, run.row.id).cases.map(c => [c.id, c]));

function save(db: DatabaseSync, run: Run, result: CaseResult) {
  const position = run.plan.cases.findIndex(c => c.id === result.id);
  db.prepare("INSERT OR REPLACE INTO case_results VALUES (?, ?, ?, ?, ?)").run(run.row.id, position, result.id, result.status, JSON.stringify(result));
  writeResults(db, run);
}
const writeResults = (db: DatabaseSync, run: Run) =>
  writeFileSync(join(run.row.folder, "results.json"), JSON.stringify(loadRun(db, run.row.id), null, 2) + "\n");

function openAttempt(db: DatabaseSync, run: Run): { c: TestCase; attempt: Attempt } | undefined {
  const row = db.prepare("SELECT * FROM case_attempts WHERE run = ? AND finished_at IS NULL").get(run.row.id) as Record<string, any> | undefined;
  return row && { c: planned(run, row.case_id), attempt: { attempt: row.attempt, started_at: row.started_at, actions: JSON.parse(row.actions), steps: JSON.parse(row.steps), numbers: JSON.parse(row.numbers), moments: JSON.parse(row.moments) } };
}
function current(db: DatabaseSync, run: Run) {
  const open = openAttempt(db, run);
  need(open, "No case is open. Start one: qa case start");
  return open;
}

const empty = (c: TestCase, result: Status, reason: string): CaseResult => ({ id: c.id, status: result, expected: c.expected, actual: "", reason, evidence: [], attempts: 0 });
const videoName = (c: TestCase, attempt: number) => `${c.id}${attempt > 1 ? `.retry${attempt - 1}` : ""}`;

export async function startCase(db: DatabaseSync, run: Run, id: string): Promise<{ result?: CaseResult; case?: TestCase }> {
  needSettings(db, run.project, run.row.environment);
  const c = planned(run, id);
  const open = openAttempt(db, run);
  need(!open, `${open?.c.id} is still open. End it first: qa case end, or qa case block <reason>`);
  const done = results(db, run);
  const last = done.get(id);
  need(!last?.attempts || ["FAIL", "BLOCKED"].includes(last.status), `${id} already ended as ${last?.status}.`);
  need((last?.attempts ?? 0) < MAX_ATTEMPTS, `${id} was already tried ${MAX_ATTEMPTS} times.`);
  const spent = (db.prepare("SELECT started_at, finished_at FROM case_attempts WHERE run = ?").all(run.row.id) as { started_at: string; finished_at: string }[])
    .reduce((sum, a) => sum + Date.parse(a.finished_at) - Date.parse(a.started_at), 0);
  need(spent < run.plan.max_minutes * 60_000, `The limit of ${run.plan.max_minutes} minutes is reached. End the run: qa run finish ${run.project.name}`);

  const stop = obstacle(db, run.project, run.rules, run.row.release_id, run.row.environment, c);
  const unmet = c.needs?.find(n => done.get(n)?.status !== "PASS");
  if (stop || unmet) {
    const result = stop ? empty(c, ...stop) : empty(c, "BLOCKED", `Not tested: ${unmet} did not succeed.`);
    if (!last?.attempts) save(db, run, result);
    return { result };
  }
  const attempt = (last?.attempts ?? 0) + 1;
  db.prepare("INSERT INTO case_attempts (run, case_id, attempt, started_at) VALUES (?, ?, ?, ?)").run(run.row.id, id, attempt, now());
  try {
    const video = run.project.video === "off" ? undefined : join(run.row.folder, "evidence", `${videoName(c, attempt)}.webm`);
    const from = await browser.startCase(session(run, c), run.rules.modules[c.module]!.page ?? run.project.environments[run.row.environment]!.url, Boolean(c.action), video);
    if (video) addMoment(db, run, { what: "Open the page", from, to: Date.now() });
  } catch (e) {
    await browser.endCase(session(run, c), run.project.video !== "off");
    // nothing was tested yet, so this does not use up the attempt
    db.prepare("DELETE FROM case_attempts WHERE run = ? AND finished_at IS NULL").run(run.row.id);
    throw e;
  }
  return { case: c };
}

/** A browser command. During a case it is logged, and {{placeholders}} become this run's test data. */
export async function act(db: DatabaseSync, s: browser.Session, command: string, args: string[]): Promise<string> {
  needSettings(db, s.project, s.env);
  const row = db.prepare("SELECT 1 FROM runs WHERE project = ? AND environment = ? AND status = 'running'").get(s.project.name, s.env);
  const run = row && activeRun(db, s.project.name, s.env);
  const open = run && openAttempt(db, run);
  if (!open) return browser.browse(s, command, args);
  need(open.c.role === s.role, `${open.c.id} runs as ${open.c.role}. Use that role until the case ends.`);
  need(open.attempt.actions.length < MAX_ACTIONS, `The limit of ${MAX_ACTIONS} actions is reached. End the case: qa case end, or qa case block <reason>`);
  const data = testData(run.plan.stamp);
  db.prepare("UPDATE case_attempts SET actions = ? WHERE run = ? AND finished_at IS NULL").run(JSON.stringify([...open.attempt.actions, [command, ...args]]), run.row.id);
  const filled = args.map(a => fillIn(a, data));
  // named before the click, because the element may be gone after it. Kept only if the command worked, so dead ends are not repeated
  const step = LOOKS.includes(command) ? undefined : await Promise.all(filled.map(async (a, i) => i < (ELEMENTS[command] ?? 0) ? browser.lastingName(s, a) : a));
  const from = Date.now();
  try {
    const out = await browser.browse(s, command, filled);
    if (step) addStep(db, run, ["browser", command, ...step]);
    return out;
  } finally {
    if (step) addMoment(db, run, { what: inWords(command, step), from, to: Date.now() });
  }
}

/** For people: click "Add order" instead of a locator. */
const inWords = (command: string, args: string[]) =>
  [command, ...args.map((a, i) => i < (ELEMENTS[command] ?? 0) ? `"${/name: '((?:[^'\\]|\\.)*)'/.exec(a)?.[1] ?? /name="([^"]*)"/.exec(a)?.[1] ?? /^getBy\w+\('((?:[^'\\]|\\.)*)'/.exec(a)?.[1] ?? a}"` : a)].join(" ");

const addMoment = (db: DatabaseSync, run: Run, moment: Moment) =>
  db.prepare("UPDATE case_attempts SET moments = json_insert(moments, '$[#]', json(?)) WHERE run = ? AND finished_at IS NULL").run(JSON.stringify(moment), run.row.id);

const addStep = (db: DatabaseSync, run: Run, step: Step) =>
  db.prepare("UPDATE case_attempts SET steps = json_insert(steps, '$[#]', json(?)) WHERE run = ? AND finished_at IS NULL")
    .run(JSON.stringify(step.map(part => takeOut(part, testData(run.plan.stamp)))), run.row.id);

/** Does what worked last time, up to the first step or check that does not. The program still reads and compares everything itself. */
export async function repeatCase(db: DatabaseSync, run: Run): Promise<string[]> {
  needSettings(db, run.project, run.row.environment);
  const { c, attempt } = current(db, run);
  const { name } = run.project;
  const steps = knownWay(db, name, c);
  need(steps, `No proven way for ${c.id} yet. Work it out: it is saved when the case passes.`);
  need(!attempt.actions.length && attempt.attempt === 1, "The proven way starts from the opened page, on the first try. Go on by yourself.");
  const out: string[] = [];
  for (const [i, [kind, first, ...rest]] of steps.entries()) {
    try {
      if (kind === "browser") await act(db, session(run, c), first!, rest);
      else if (kind === "before") out.push(`Before ${first}: ${await readBefore(db, run, first!, rest[0]!)}`);
      else {
        const { matched, expected, actual } = await checkCase(db, run, first!, rest[0]);
        out.push(`${matched ? "Matched" : "NOT matched"} ${first}: expected ${expected}, found ${actual}`);
        if (!matched) return out;
      }
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      breakWay(db, name, c);
      throw new UserError(`${[...out, `Step ${i + 1} of ${steps.length} no longer works: ${[kind, first, ...rest].join(" ")}`].join("\n")}\nThe steps before it are done. Take a snapshot and go on from here. The new way is saved when the case passes.\n${e.message}`);
    }
  }
  return out;
}

/** No opening or closing by hand while a case is open: that would lose its call log. */
export function needNoOpenCase(db: DatabaseSync, s: browser.Session) {
  if (!db.prepare("SELECT 1 FROM runs WHERE project = ? AND environment = ? AND status = 'running'").get(s.project.name, s.env)) return;
  const open = openAttempt(db, activeRun(db, s.project.name, s.env));
  need(open?.c.role !== s.role, `${open?.c.id} is open in this browser. End it first: qa case end, or qa case block <reason>`);
}

function findCheck(c: TestCase, id: string): Check {
  const check = c.checks.find(k => k.id === id);
  need(check, `${c.id} has no check ${id}. Checks: ${c.checks.map(k => k.id).join(", ")}`);
  return check;
}
const checkRows = (db: DatabaseSync, run: Run, c: TestCase, attempt: number) =>
  db.prepare("SELECT * FROM check_results WHERE run = ? AND case_id = ? AND attempt = ? ORDER BY rowid").all(run.row.id, c.id, attempt) as
    { check_id: string; expected: string; actual: string; matched: number; element: string }[];

/** Notes the number before the change, for a changes_by check. */
export async function readBefore(db: DatabaseSync, run: Run, id: string, target: string): Promise<number> {
  needSettings(db, run.project, run.row.environment);
  const { c, attempt } = current(db, run);
  need(findCheck(c, id).changes_by !== undefined, `Check ${id} does not count a change.`);
  need(!(id in attempt.numbers), `The number for ${id} was already read: ${attempt.numbers[id]}.`);
  const calls = await browser.caseCalls(session(run, c));
  need(calls, "The browser is closed. End the case: qa case block <reason>");
  need(!writes(run, c, calls).length, "Too late: the case already changed data. The number must be read before that.");
  const element = fillIn(target, testData(run.plan.stamp));
  const name = await browser.lastingName(session(run, c), element);
  const value = readNumber((await browser.readElement(session(run, c), element)).text);
  db.prepare("UPDATE case_attempts SET numbers = ? WHERE run = ? AND finished_at IS NULL").run(JSON.stringify({ ...attempt.numbers, [id]: value }), run.row.id);
  addStep(db, run, ["before", id, name]);
  return value;
}

/** Successful writes to the module's own API, as positions in the call list. */
const writes = (run: Run, c: TestCase, calls: browser.Call[]) =>
  calls.flatMap((call, i) => /^(POST|PUT|PATCH|DELETE) 2/.test(call.line) && relevantCalls(run.project.api_prefix, run.rules.modules[c.module], [call.line]).length ? [i] : []);

/** The program reads the page, compares, and shows in the video what it read. Each check counts once per attempt. */
export async function checkCase(db: DatabaseSync, run: Run, id: string, target?: string) {
  needSettings(db, run.project, run.row.environment);
  const { c, attempt } = current(db, run);
  const check = findCheck(c, id);
  need(!checkRows(db, run, c, attempt.attempt).some(r => r.check_id === id), `Check ${id} was already done. Its result stays.`);
  need(check.changes_by === undefined || id in attempt.numbers, `Too late for ${id}: the number before the change was not read (qa case before). Use: qa case block <reason>`);
  const s = session(run, c);
  const calls = await browser.caseCalls(s);
  need(calls, "The browser is closed. End the case: qa case block <reason>");
  if (check.after === "reload")
    need(calls.findLastIndex(x => x.load) > (writes(run, c, calls).at(-1) ?? -1), `Check ${id} is read after a reload. Reload the page, find the element again, then repeat.`);

  const data = testData(run.plan.stamp);
  const filled = Object.fromEntries(Object.entries(check).map(([k, v]) => [k, typeof v === "string" ? fillIn(v, data) : v])) as Check;
  target &&= fillIn(target, data);
  const name = target && await browser.lastingName(s, target);
  let reading: browser.Reading;
  if (check.absent !== undefined) {
    // "not there" is true of any small element, so the whole page is read, on the module's own page
    need(!target, `Check ${id} always reads the whole page. Leave out the element.`);
    await browser.settle(s);
    reading = await browser.readElement(s, "body");
    const page = run.rules.modules[c.module]!.page;
    need(!page || reading.page.startsWith(page), `Check ${id} must be read on ${page}. This is ${reading.page}.`);
  } else {
    need(target, `Point at an element: qa case check ${run.project.name} ${id} <target>`);
    reading = await browser.readElement(s, target);
    // the page may still be loading: wait a little before calling it wrong
    for (const end = Date.now() + POLL_MS; !compare(filled, browser.withPassword(s, reading.text), attempt.numbers[id]).matched && Date.now() < end;) {
      await new Promise(done => setTimeout(done, 500));
      reading = await browser.readElement(s, target);
    }
  }
  const { matched, expected } = compare(filled, browser.withPassword(s, reading.text), attempt.numbers[id]);
  const full = reading.text.replace(/\s+/g, " ").trim();
  const actual = check.absent !== undefined ? (matched ? "not on the page" : `"${filled.absent}" is on the page`) : `"${full.slice(0, 200)}${full.length > 200 ? "..." : ""}"`;
  db.prepare("INSERT INTO check_results VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .run(run.row.id, c.id, attempt.attempt, id, expected, actual, Number(matched), target ?? "whole page", reading.element, reading.page);
  addStep(db, run, ["check", id, ...(name ? [name] : [])]);
  if (run.project.video !== "off") {
    // text that had to be gone is shown where it still is
    const where = target ?? (matched ? undefined : `getByText(${JSON.stringify(filled.absent)}).first()`);
    const from = where ? await browser.showCheck(s, where, matched) : Date.now();
    addMoment(db, run, { what: `Check: ${check.what}`, from, to: Date.now(), ...(!matched && { stuck: true }) });
  }
  return { matched, expected, actual, element: reading.element };
}

/** Ends the open case. The status comes from the checks and the API calls. `blocked` never hides a check that failed. */
export async function endCase(db: DatabaseSync, run: Run, blocked?: string, who = "Reported by the agent"): Promise<CaseResult> {
  // blocking a case must always work: it is how a run is stopped
  if (blocked === undefined) needSettings(db, run.project, run.row.environment);
  const { c, attempt } = current(db, run);
  const rows = checkRows(db, run, c, attempt.attempt);
  const failed = rows.some(r => !r.matched);
  const missing = c.checks.filter(k => !rows.some(r => r.check_id === k.id)).map(k => k.id);
  need(failed || blocked !== undefined || !missing.length, `Checks not done: ${missing.join(", ")}. Do them, or: qa case block ${run.project.name} <reason>`);
  need(blocked === undefined || blocked.trim(), "Say why the case cannot continue.");

  const ended = Date.now();
  const api = await browser.endCase(session(run, c), run.project.video !== "off");
  const clip = shorten(run, videoName(c, attempt.attempt), [...attempt.moments, ...(blocked !== undefined && !failed ? [{ what: "Stopped here", from: ended, to: ended, stuck: true }] : [])]);
  const what = (id: string) => c.checks.find(k => k.id === id)!.what;
  const tell = (list: typeof rows) => list.map(r => `${what(r.check_id)}: expected ${r.expected}, found ${r.actual} in ${r.element}.`).join(" ");
  const folder = join(run.row.folder, "evidence");
  const [outcome, reason]: [Status, string] = failed ? ["FAIL", ""]
    : blocked !== undefined ? ["BLOCKED", `${who}: ${blocked}`]
    : !api ? ["BLOCKED", "The browser closed before the API calls could be read."] : ["PASS", ""];
  const [judged] = judge(run.project.api_prefix, run.rules.modules[c.module], [{
    id: c.id, status: outcome, expected: c.expected, reason, actual: outcome === "BLOCKED" ? "" : tell(failed ? rows.filter(r => !r.matched) : rows), attempts: attempt.attempt, api: api ?? [],
    kind: c.kind ?? (c.action ? "write" : "load"), ...(c.action && { action: c.action }),
    // names of extra tabs and retries all start with the case id and a dot or a tab number
    evidence: readdirSync(folder).filter(f => f.startsWith(`${c.id}.`) || new RegExp(`^${c.id}-\\d+\\.webm$`).test(f)).toSorted().map(f => `evidence/${f}`), ...(clip && { clip }),
  }]) as [CaseResult];
  const first = db.prepare("SELECT status FROM case_attempts WHERE run = ? AND case_id = ? AND attempt = 1 AND finished_at IS NOT NULL").get(run.row.id, c.id);
  if (judged.status === "PASS" && first?.status === "FAIL") {
    judged.status = "FLAKY";
    judged.reason = "Failed first, then passed.";
  }
  if (judged.status === "PASS") {
    saveWay(db, run.project.name, c, attempt.steps);
    if (c.rules.every(id => run.rules.rules.find(r => r.id === id)?.source === "observed"))
      [judged.confidence, judged.confidence_reason] = ["low", "It works as the app did before. No document and nobody has said that this is correct."];
  }
  db.prepare("UPDATE case_attempts SET finished_at = ?, status = ? WHERE run = ? AND finished_at IS NULL").run(now(), judged.status, run.row.id);
  save(db, run, judged);
  return judged;
}

/** Takes the waiting out of a video, and says what happens when. A video that cannot be changed is kept whole. */
function shorten(run: Run, name: string, moments: Moment[]): CaseResult["clip"] {
  const video = `evidence/${name}.webm`, file = join(run.row.folder, video), began = moments[0]?.from;
  if (began === undefined || !existsSync(file)) return undefined;
  const steps = moments.map(m => ({ ...m, from: m.from - began, to: m.to - began }));
  // shortcut: only the first tab's video is shortened, others start at a time that is not known. Upgrade when apps with several tabs matter
  const time = shortTime(steps);
  const short = retime(file, time) ? time : (t: number) => t;
  return { video, moments: steps.map(({ what, from, stuck }) => ({ at: Math.round(short(from) / 100) / 10, what, ...(stuck && { stuck }) })) };
}

/** Completes the report. Cases that never ran are listed with the reason. */
export async function finishRun(db: DatabaseSync, run: Run): Promise<{ report: Report; summary: string }> {
  const open = openAttempt(db, run);
  need(!open, `${open?.c.id} is still open. End it first: qa case end, or qa case block <reason>`);
  const { row, project, plan } = run;
  const done = results(db, run);
  for (const c of plan.cases) if (!done.has(c.id)) {
    save(db, run, empty(c, ...(obstacle(db, project, run.rules, row.release_id, row.environment, c) ?? ["NOT_RUN", "The run ended before this case."] as [Status, string])));
  }
  const report = loadRun(db, row.id);
  const passed = new Set(report.cases.filter(c => c.status === "PASS").map(c => c.id));
  const created = plan.cases.filter(c => (c.action === "create" || c.action === "import") && report.cases.find(r => r.id === c.id)?.api?.some(x => /^(POST|PUT|PATCH) 2/.test(x)))
    .map(c => ({ case: c.id, data: Object.values(testData(plan.stamp)), removed: plan.cases.some(d => d.action === "delete" && passed.has(d.id) && d.needs?.includes(c.id)) }));
  const left = created.filter(r => !r.removed).map(r => r.case);
  // a result without its video is not proof enough
  if (project.video !== "off") report.gaps.push(...report.cases.filter(c => c.attempts && c.status !== "BLOCKED" && !c.evidence.length).map(c => `${c.id}: no video was recorded.`));
  Object.assign(report, {
    finished_at: now(), verdict: verdict(report.cases, report.gaps), created_records: created,
    cleanup_status: left.length ? `Test data not removed, made by: ${left.join(", ")}` : created.length ? "All test data removed." : "No test data was made.",
  });
  if (project.video === "fail") prunePassed(report, row.folder);
  const ran = new Set(report.cases.filter(c => c.attempts).map(c => c.id));
  validateResult(...request(db, project, row.release_id, row.environment, plan, ran), report, row.folder);
  const { cases, run_id, release_id, environment, scope, started_at, finished_at, ...rest } = report;
  const { verdict: decision, ...details } = rest;
  cases.forEach((c, i) => db.prepare("UPDATE case_results SET result = ? WHERE run = ? AND position = ?").run(JSON.stringify(c), row.id, i));
  db.prepare("UPDATE runs SET status = 'done', verdict = ?, finished_at = ?, details = ? WHERE id = ?").run(decision, finished_at!, JSON.stringify(details), row.id);
  writeResults(db, run);
  dropOldVideos(report, row.folder);
  for (const role of new Set(plan.cases.map(c => c.role))) await browser.closeBrowser({ project, env: environment, role });
  return { report, summary: writeSummary(db, row) };
}

/** Ends the run now. Later commands for it are refused, because it is no longer active. */
export async function stopRun(db: DatabaseSync, run: Run) {
  if (openAttempt(db, run)) await endCase(db, run, "the run was stopped in the dashboard.", "Developer");
  return finishRun(db, run);
}

/** The open case's browser, once the agent has acted in it. Before that, the login page could be showing. */
export function openSession(db: DatabaseSync, run: Run): browser.Session | undefined {
  const open = openAttempt(db, run);
  return open?.attempt.actions.length ? session(run, open.c) : undefined;
}

/** What is done and what is left, for continuing in a new session. */
export function status(db: DatabaseSync, run: Run) {
  const done = results(db, run);
  const open = openAttempt(db, run);
  const checked = db.prepare("SELECT check_id, matched FROM check_results WHERE run = ? AND case_id = ? ORDER BY attempt");
  const checks = (c: TestCase) => {
    const byId = new Map(checked.all(run.row.id, c.id).map(r => [r.check_id, Boolean(r.matched)]));
    return c.checks.map(k => ({ what: k.what, matched: byId.get(k.id) }));
  };
  return { open: open?.c.id, actions: open?.attempt.actions ?? [], cases: run.plan.cases.map(c => ({ id: c.id, expected: c.expected, checks: checks(c), role: c.role, status: done.get(c.id)?.status ?? "to do", reason: done.get(c.id)?.reason ?? "" })) };
}
