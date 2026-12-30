#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { denyRules, doctor, findAgents, guide, installSkill, missingDenyRules } from "./agents.ts";
import { brief } from "./brief.ts";
import { caseCalls, closeBrowser, installBrowser, openBrowser } from "./browser.ts";
import { approveCase, caseReady, draftCases, loadCases, testData } from "./cases.ts";
import { openDb } from "./db.ts";
import { addSource, listSources, readText, refreshSources, search } from "./knowledge.ts";
import { addFact, fixFact, readMemory, reviewMemory, saveMemory } from "./memory.ts";
import { projectDir, VERSION } from "./paths.ts";
import { makePlan } from "./plan.ts";
import { addProject, approveSettings, loadProject, missingRoles, needSettings, protectedSettings, removeProject, settingsApproved, type Project } from "./projects.ts";
import { linkRelease } from "./releases.ts";
import { addDraft, diffRules, loadRules, parseRules, replaceRules, rulesText } from "./rules.ts";
import { act, activeRun, checkCase, endCase, finishRun, needNoOpenCase, readBefore, repeatCase, startCase, startRun, status } from "./runner.ts";
import { importRun, listRuns, writeSummary } from "./runs.ts";
import { setSecret } from "./secrets.ts";
import { running, serve, startBackground, stopBackground } from "./server.ts";
import { ask, confirm, requireTerminal } from "./terminal.ts";
import { waiting } from "./todo.ts";
import { need, UserError, type CaseResult } from "./types.ts";
import { knownWay } from "./ways.ts";

const HELP = `AI-QA: a tester for web apps, driven by your own AI agent.

  qa setup                                                after installing or updating: browser, agents, check
  qa doctor                                               check this computer
  qa install-skill claude | codex | opencode              teach your agent to use qa
  qa guide                                                the same instructions as text, for any other agent

  qa serve [--port 4600] | stop                           dashboard, in the background: projects, live runs, results, settings

  qa project add <project> [--env uat --url https://... --roles admin,editor]
  qa project list
  qa project check <project>
  qa project approve <project>                            its address, login and API settings
  qa project remove <project>                             moves it to the "removed" folder of the workspace
  qa secret set <project> <env> <role>

  qa knowledge add <project> <url or file> [--id x --title x --kind tutorial|requirement --modules a,b]
  qa knowledge list | refresh <project>
  qa knowledge search <project> <words>
  qa knowledge show <project> <id>                        the whole text of one document

  qa rules show <project>                                 what is correct. The agent adds rules as it learns
  qa rules export <project> <file>
  qa rules import <project> <file>
  qa cases show <project> <release>
  qa cases approve <project> <release>                    allow the cases that change data
  qa memory show <project> [module ...]                   what the agent has learned about the app
  qa memory review <project>                              what to confirm, correct or clean up
  qa plan <project> <release-note.html>

  qa run list <project>
  qa run import <project> <results.json> [--note release-note.html]
  qa report <project> <run-id>

For the agent:
  qa brief <project> [module ...]                         what is known: notes, rules, proven ways, linked modules
  qa browser <project> <env> <role> open | close          log in, read-only
  qa browser <project> <env> <role> <command> [args]      snapshot, click, fill ... ("--" before text starting with -)
  qa browser <project> <env> <role> calls                 API calls the app has made, to find the paths of a module
  qa memory add <project> <module | app> <heading> <fact> [--from app|owner|knowledge:<id>] [--title "what the module is"]
  qa memory fix <project> <module | app> <part of the fact> <new fact> [--from ...]
  qa memory forget <project> <module | app> <part of the fact>
  qa draft rules <project> <file>
  qa draft memory <project> <module | app> <file>
  qa draft cases <project> <release> <file>
  qa run start <project> <release> [--env uat] [--cases A,B | --failed] [--minutes 60] [--note release-note.html]
  qa run status | finish <project>
  qa case start <project> <case>
  qa case repeat <project>                                do again what worked last time
  qa case before | check <project> <check> [element]      the program reads the page and compares
  qa case end <project>
  qa case block <project> <reason>                        it cannot continue`;

/** A mistyped option is the user's to fix, so no stack trace. */
const parseFlags: typeof parseArgs = config => {
  try {
    return parseArgs(config);
  } catch (e) {
    console.error(`${(e as Error).message}\nSee: qa --help`);
    process.exit(1);
  }
};

const { values: flags, positionals } = parseFlags({
  allowPositionals: true,
  options: {
    env: { type: "string" }, url: { type: "string" }, roles: { type: "string" }, id: { type: "string" }, title: { type: "string" },
    kind: { type: "string" }, modules: { type: "string" }, note: { type: "string" }, from: { type: "string" }, cases: { type: "string" }, failed: { type: "boolean" }, minutes: { type: "string" }, port: { type: "string" }, foreground: { type: "boolean" }, help: { type: "boolean", short: "h" }, version: { type: "boolean", short: "v" },
  },
});
const [group = "", ...commandArgs] = positionals;
const list = (text = "") => text.split(",").map(s => s.trim()).filter(Boolean);

function take(args: string[], ...names: string[]): string[] {
  need(args.length >= names.length, `Missing: ${names.slice(args.length).map(n => `<${n}>`).join(" ")}. See: qa --help`);
  return args;
}
function readFile(path: string): string {
  need(existsSync(path), `File not found: ${path}`);
  return readFileSync(path, "utf8");
}

/** Asks a person to approve the settings of one environment, if they changed. */
async function settingsOk(db: ReturnType<typeof openDb>, p: Project, env: string): Promise<boolean> {
  if (settingsApproved(db, p, env)) return true;
  const { url, production, login, api_prefix, session_api } = protectedSettings(p, env);
  console.log(`\n${p.name} on ${env}${production ? " (PRODUCTION, read-only)" : ""}
  The test password is sent to: ${url}
  Login form: found by itself, or by "${login.username}", "${login.password}", button "${login.submit}"
  API paths: ${api_prefix.join(", ") || "none"}
  Allowed to send data at any time: ${session_api.join(", ") || "nothing"}`);
  if (!await confirm("Approve these settings?")) return false;
  approveSettings(db, p, env);
  return true;
}

async function projectCommand([action, ...args]: string[]) {
  const db = openDb();
  if (action === "list") {
    const all = db.prepare("SELECT name FROM projects ORDER BY name").all() as { name: string }[];
    if (!all.length) console.log("No projects yet. Add one: qa project add <name>");
    for (const { name } of all) console.log(`${name}  ${projectDir(name)}`);
    return;
  }
  const [name] = take(args, "project") as [string];
  if (action === "add") {
    const url = flags.url ?? await ask("App URL: ");
    const env = flags.env ?? (await ask("Environment name (uat): ") || "uat");
    const roles = list((flags.roles ?? await ask("Roles, separated by commas (admin): ")) || "admin");
    console.log(`Created ${addProject(db, name, env, url, roles)}`);
    const terminal = process.stdin.isTTY && process.stdout.isTTY;
    if (terminal) approveSettings(db, loadProject(name), env); // a person just typed them
    for (const role of roles) {
      const username = terminal ? await ask(`Test login for ${role}, username (empty: later): `) : "";
      if (username) setSecret(name, env, role, username, await ask("Password (hidden): ", true));
      else console.log(`Next: qa secret set ${name} ${env} ${role}`);
    }
  } else if (action === "check") {
    const p = loadProject(name);
    const rules = loadRules(name);
    console.log(`Files ok. Rules: ${rules.rules.length}.`);
    const todo = waiting(db, p);
    if (todo.length) console.log(`Waiting for the developer:\n${todo.map(t => `  ${t.what}: ${t.command}`).join("\n")}`);
    if (Object.keys(p.environments).some(env => missingRoles(p, env).length)) process.exitCode = 1;
  } else if (action === "approve") {
    requireTerminal("Approving settings");
    const p = loadProject(name);
    const open = Object.keys(p.environments).filter(env => !settingsApproved(db, p, env));
    if (!open.length) console.log("Nothing to approve: the settings are approved.");
    for (const env of open) console.log(await settingsOk(db, p, env) ? "Approved." : "Not approved.");
  } else if (action === "remove") {
    requireTerminal("Removing a project");
    if (!await confirm(`Remove ${name}? Its files and results move to the "removed" folder. Its stored test passwords are erased.`)) return console.log("Nothing changed.");
    console.log(`Removed. Kept in ${await removeProject(db, name)}`);
  } else throw new UserError("Use: qa project add | list | check | approve | remove");
}

async function secret([action, ...args]: string[]) {
  need(action === "set", "Use: qa secret set <project> <env> <role>");
  const [name, env, role] = take(args, "project", "env", "role") as [string, string, string];
  const p = loadProject(name);
  need(p.environments[env], `Unknown environment ${env}.`);
  need(p.roles.includes(role), `Unknown role ${role}. Known: ${p.roles.join(", ")}`);
  requireTerminal("Storing a password");
  if (!await settingsOk(openDb(), p, env)) return console.log("Nothing stored.");
  setSecret(name, env, role, await ask("Username: "), await ask("Password (hidden): ", true));
  console.log("Saved.");
}

async function knowledge([action, ...args]: string[]) {
  const [name, ...more] = take(args, "project") as [string, ...string[]];
  loadProject(name);
  const db = openDb();
  if (action === "add") {
    const [from] = take(more, "url or file") as [string];
    const s = await addSource(db, name, from, { id: flags.id, title: flags.title, kind: flags.kind, modules: list(flags.modules) });
    console.log(`Added ${s.id} (${s.kind}): ${s.title}`);
  } else if (action === "list") {
    for (const s of listSources(name)) console.log(`${s.id}  ${s.kind}  ${s.fetched}  ${s.title}  <${s.from}>`);
  } else if (action === "show") {
    console.log(readText(name, take(more, "id")[0]!));
  } else if (action === "search") {
    const found = search(db, name, take(more, "words").join(" "));
    console.log(found.map(f => `[knowledge:${f.source}]\n${f.body}`).join("\n\n") || "Nothing found.");
  } else if (action === "refresh") {
    const { changed, failed } = await refreshSources(db, name);
    console.log(changed.length ? `Changed: ${changed.join(", ")}` : "No page changed.");
    const affected = loadRules(name).rules.filter(r => changed.some(id => r.source === `knowledge:${id}`));
    if (affected.length) console.log(`Review these rules, their source changed: ${affected.map(r => r.id).join(", ")}`);
    if (failed.length) { console.log(`Failed:\n  ${failed.join("\n  ")}`); process.exitCode = 1; }
  } else throw new UserError("Use: qa knowledge add | list | search | show | refresh");
}

async function rulesCommand([action, ...args]: string[]) {
  const [name, ...more] = take(args, "project") as [string, ...string[]];
  loadProject(name);
  if (action === "export") {
    const [file] = take(more, "file") as [string];
    need(!existsSync(file), `${file} already exists.`);
    writeFileSync(file, rulesText(name));
    console.log(`Wrote ${file}`);
    return;
  }
  const current = loadRules(name);
  if (action === "show") {
    if (!current.rules.length) console.log("No rules yet. The agent adds them as it learns the app.");
    for (const r of current.rules) console.log(`${r.id} [${r.module}] ${r.text} (${r.source})`);
  } else if (action === "import") {
    requireTerminal("Importing rules");
    const text = readFile(take(more, "file")[0]!);
    const changes = diffRules(current, parseRules(text));
    if (!changes.length) return console.log("No difference.");
    console.log(changes.join("\n"));
    if (!await confirm("Replace the rules?")) return console.log("Nothing changed.");
    replaceRules(name, text);
    console.log("Imported.");
  } else if (action === "approve") {
    console.log("Rules need no approval. If one is wrong, tell your agent.");
  } else throw new UserError("Use: qa rules show | export | import");
}

function draft([kind, ...args]: string[]) {
  const [name, ...more] = take(args, "project") as [string, ...string[]];
  const p = loadProject(name);
  if (kind === "rules") {
    const added = addDraft(openDb(), name, readFile(take(more, "file")[0]!));
    console.log(added.length ? `Saved:\n  ${added.join("\n  ")}` : "Nothing new.");
  } else if (kind === "memory") {
    const [module, file] = take(more, "module | app", "file") as [string, string];
    console.log(`Saved ${saveMemory(openDb(), p, module, readFile(file))}`);
  } else if (kind === "cases") {
    const [release, file] = take(more, "release", "file") as [string, string];
    const rules = loadRules(name), saved = draftCases(p, rules, release, readFile(file));
    const waits = loadCases(p, rules, release).filter(c => !caseReady(openDb(), name, release, c)).map(c => c.id);
    console.log(`Saved ${saved.join(", ")}${waits.length ? `\nThese change data: ${waits.join(", ")}. The developer allows them with: qa cases approve ${name} ${release}` : ""}`);
  } else throw new UserError("Use: qa draft rules | memory | cases");
}

async function casesCommand([action, ...args]: string[]) {
  const [name, release] = take(args, "project", "release") as [string, string];
  const db = openDb();
  const p = loadProject(name);
  const all = loadCases(p, loadRules(name), release);
  const text = (c: (typeof all)[number]) => `${c.id} [${c.module}, ${c.role}] ${c.expected}\n  ${c.action ? `WRITES DATA: ${c.action}` : "Read-only"}. Rules: ${c.rules.join(", ")}` +
    c.checks.map(({ id, what, ...rest }) => `\n  Check ${id}: ${what} ${JSON.stringify(rest)}`).join("") + (c.checks.length ? "" : "\n  No checks: it cannot pass.");
  if (action === "show") {
    for (const c of all) console.log(`${caseReady(db, name, release, c) ? "READY  " : "WAITING"} ${text(c)}`);
  } else if (action === "approve") {
    requireTerminal("Approving cases");
    const waits = all.filter(c => !caseReady(db, name, release, c));
    if (!waits.length) return console.log("Nothing to approve: no case is waiting.");
    console.log(waits.map(text).join("\n\n"));
    if (!await confirm(`\nAllow these ${waits.length} cases to change data on every environment except production?`)) return console.log("Not approved.");
    for (const c of waits) approveCase(db, name, release, c);
    console.log("Approved.");
  } else throw new UserError("Use: qa cases show | approve");
}

async function run([action, ...args]: string[]) {
  const [name, ...more] = take(args, "project") as [string, ...string[]];
  const p = loadProject(name);
  const db = openDb();
  if (action === "start") {
    const [release] = take(more, "release") as [string];
    const envs = Object.keys(p.environments);
    need(flags.env || envs.length === 1, `Add --env ${envs.join(" or ")}.`);
    const minutes = Number(flags.minutes ?? 60);
    const note = flags.note && readFile(flags.note);
    const started = startRun(db, p, release, flags.env ?? envs[0]!, { cases: list(flags.cases), failed: flags.failed, minutes });
    if (note) linkRelease(db, name, note, release);
    console.log(`Started ${started.row.run_id} on ${started.row.environment}.\nTest data: ${Object.entries(testData(started.plan.stamp)).map(([k, v]) => `{{${k}}} = ${v}`).join(", ")}`);
    for (const c of status(db, started).cases) console.log(`  ${c.id} (${c.role})`);
  } else if (action === "status") {
    const active = activeRun(db, name, flags.env);
    const { open, cases } = status(db, active);
    console.log(`${active.row.run_id} ${active.row.release_id} on ${active.row.environment}${open ? `, open case: ${open}` : ""}`);
    for (const c of cases) console.log(`  ${c.id} (${c.role}): ${c.status}${c.reason ? `. ${c.reason}` : ""}`);
  } else if (action === "finish") {
    const { report, summary } = await finishRun(db, activeRun(db, name, flags.env));
    for (const c of report.cases) console.log(`${c.status}  ${c.id}  ${c.actual || c.reason}`);
    console.log(`${report.cleanup_status}\n${report.verdict}\n${summary}`);
    const review = reviewMemory(p);
    if (review.length) console.log(`\nMemory to clean up (qa memory review ${name}):\n${review.map(r => `- ${r}`).join("\n")}`);
  } else if (action === "list") {
    const runs = listRuns(db, name);
    if (!runs.length) console.log("No runs yet.");
    for (const r of runs) console.log(`${r.run_id}  ${r.environment}  ${r.release_id}  ${r.verdict}`);
  } else if (action === "import") {
    const note = flags.note && readFile(flags.note);
    for (const file of take(more, "results.json")) {
      const report = importRun(db, name, file);
      if (note) linkRelease(db, name, note, report.release_id);
      console.log(`Imported ${report.run_id} ${report.release_id}: ${report.cases.length} cases, ${report.verdict}`);
    }
  } else throw new UserError("Use: qa run start | status | finish | list | import");
}

function reportCommand(args: string[]) {
  const [name, runId] = take(args, "project", "run-id") as [string, string];
  loadProject(name);
  const db = openDb();
  const runs = listRuns(db, name, runId);
  need(runs.length, `No run ${runId}. See: qa run list ${name}`);
  for (const r of runs) console.log(writeSummary(db, r));
}

function plan(args: string[]) {
  const [name, note] = take(args, "project", "release-note.html") as [string, string];
  loadProject(name);
  const { path, message } = makePlan(openDb(), name, note);
  console.log(`${message}\n${path}`);
}

function memory([action, ...args]: string[]) {
  const [name, ...more] = take(args, "project") as [string, ...string[]];
  const p = loadProject(name);
  if (action === "show") console.log(readMemory(name, more));
  else if (action === "add") {
    const [module, heading, fact] = take(more, "module | app", "heading", "fact") as [string, string, string];
    console.log(addFact(openDb(), p, module, heading, fact, flags.from ?? "app", flags.title) ? "Saved." : "Already known. To confirm it, use qa memory fix with the same text.");
  } else if (action === "fix") {
    const [module, part, fact] = take(more, "module | app", "part of the fact", "new fact") as [string, string, string];
    console.log(`Replaced: ${fixFact(openDb(), p, module, part, fact, flags.from)}`);
  } else if (action === "forget") {
    const [module, part] = take(more, "module | app", "part of the fact") as [string, string];
    console.log(`Removed: ${fixFact(openDb(), p, module, part, undefined, flags.from)}`);
  } else if (action === "review") console.log(reviewMemory(p).map(r => `- ${r}`).join("\n") || "Nothing to clean up.");
  else throw new UserError("Use: qa memory show | review | add | fix | forget");
}

async function browser(args: string[]) {
  const [name, env, role, command, ...more] = take(args, "project", "env", "role", "command") as [string, string, string, string, ...string[]];
  const project = loadProject(name);
  need(Object.hasOwn(project.environments, env), `Unknown environment ${env}.`);
  need(project.roles.includes(role), `Unknown role ${role}. Known: ${project.roles.join(", ")}`);
  const session = { project, env, role };
  const db = openDb();
  if (command === "open" || command === "close") needNoOpenCase(db, session);
  if (command === "open") {
    needSettings(db, project, env);
    await openBrowser(session);
    console.log(`Logged in as ${role}. Requests that change data are blocked.`);
  } else if (command === "close") {
    await closeBrowser(session);
    console.log("Closed.");
  } else if (command === "calls") {
    const calls = await caseCalls(session);
    need(calls, `No open browser. Run: qa browser ${name} ${env} ${role} open`);
    console.log([...new Set(calls.filter(c => !c.load).map(c => c.line))].join("\n") || "No API calls yet.");
  } else console.log(await act(db, session, command, more));
}

async function testCase([action, ...args]: string[]) {
  const [name, ...more] = take(args, "project") as [string, ...string[]];
  const db = openDb();
  const active = activeRun(db, name, flags.env);
  const show = (r: CaseResult) => console.log(`${r.id}: ${r.status}${r.confidence ? ` (${r.confidence} confidence)` : ""}. ${r.actual || r.reason}`);
  if (action === "start") {
    const { result, case: c } = await startCase(db, active, take(more, "case")[0]!);
    if (result) return show(result);
    console.log(`Open: ${c!.id} as ${c!.role}. ${c!.expected}\n${c!.action ? `Allowed to: ${c!.action}` : "Read-only."}`);
    for (const { id, what, ...rest } of c!.checks) console.log(`  ${id}: ${what} ${JSON.stringify(rest)}`);
    const known = knownWay(db, name, c!);
    if (known) console.log(`Proven way, ${known.length} steps: qa case repeat ${name}`);
  } else if (action === "repeat") {
    console.log(`${(await repeatCase(db, active)).join("\n")}\nNow: qa case end ${name}`);
  } else if (action === "before") {
    const [check, target] = take(more, "check", "element") as [string, string];
    console.log(`Before: ${await readBefore(db, active, check, target)}`);
  } else if (action === "check") {
    const [check, target] = take(more, "check") as [string, string?];
    const r = await checkCase(db, active, check, target);
    console.log(`${r.matched ? "Matched" : "NOT matched"}: expected ${r.expected}, found ${r.actual} in ${r.element}`);
  } else if (action === "end") show(await endCase(db, active));
  else if (action === "block") show(await endCase(db, active, take(more, "reason").join(" ")));
  else throw new UserError("Use: qa case start | repeat | before | check | end | block");
}

async function setup() {
  console.log("Browser:");
  need(installBrowser(), "The browser was not installed. Check your internet connection and run qa setup again.");
  const agents = findAgents();
  for (const agent of agents) console.log(`Skill for ${agent}: ${installSkill(agent)}`);
  console.log();
  await checkComputer();
  const old = await running();
  if (old && old.version !== VERSION) console.log(`\nDashboard restarted with version ${VERSION}: ${(await startBackground(process.argv[1]!, old.port)).url}`);
  const { file, rules } = missingDenyRules();
  if (agents.includes("claude") && rules.length) console.log(`\nRecommended: add these rules to ${file}\nThey keep Claude Code away from your test passwords and approvals.\n${JSON.stringify(denyRules(), null, 2)}`);
  if (!process.exitCode) console.log("\nReady. Next: qa serve, and add your app in the dashboard");
}

async function checkComputer() {
  for (const { ok, what, fix } of await doctor()) {
    console.log(`${ok ? "ok     " : "PROBLEM"} ${what}${ok ? "" : `\n        ${fix}`}`);
    if (!ok) process.exitCode = 1;
  }
  if (process.env.ANTHROPIC_API_KEY) console.log("note    ANTHROPIC_API_KEY is set. Claude Code may bill that key instead of using your subscription.");
}

async function dashboard([action]: string[]) {
  need(action === undefined || action === "stop", "Use: qa serve, or qa serve stop");
  if (action === "stop") return console.log(await stopBackground() ? "Dashboard stopped." : "The dashboard was not running.");
  const port = Number(flags.port ?? 4600);
  need(Number.isInteger(port) && port > 0 && port < 65536, "--port must be a number, for example 4600.");
  if (flags.foreground) {
    await serve(openDb(), port);
    return console.log(`Dashboard: http://127.0.0.1:${port}`);
  }
  const { url, started } = await startBackground(process.argv[1]!, port);
  console.log(`Dashboard: ${url}\n${started ? "It runs in the background" : "It was already running"}. Stop it with: qa serve stop`);
}

function skill([agent = ""]: string[]) {
  console.log(`Installed ${installSkill(agent)}\nStart a new session of your agent and say, for example: "explore <project>" or "test this release for <project>".`);
  if (agent === "claude") console.log(`\nRecommended: add these rules to your Claude Code settings.json. They keep the agent away from passwords and approvals.\n${JSON.stringify(denyRules(), null, 2)}`);
}

const COMMANDS: Record<string, (args: string[]) => unknown> = { project: projectCommand, secret, brief: ([name = "", ...modules]) => console.log(brief(openDb(), loadProject(name), modules)), knowledge, rules: rulesCommand, draft, run, report: reportCommand, plan, memory, browser, cases: casesCommand, case: testCase, doctor: checkComputer, setup, "install-skill": skill, serve: dashboard, guide: () => console.log(guide()) };

try {
  const command = Object.hasOwn(COMMANDS, group) ? COMMANDS[group] : undefined;
  if (flags.version) console.log(VERSION);
  else if (flags.help || !group) console.log(HELP);
  else if (!command) throw new UserError(`Unknown command: ${group}. See: qa --help`);
  else await command(commandArgs);
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
