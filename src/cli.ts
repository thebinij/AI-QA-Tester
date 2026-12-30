#!/usr/bin/env node
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { browse, closeBrowser, openBrowser } from "./browser.ts";
import { openDb } from "./db.ts";
import { addSource, listSources, refreshSources, search } from "./knowledge.ts";
import { readMemory, saveMemory } from "./memory.ts";
import { projectDir } from "./paths.ts";
import { makePlan } from "./plan.ts";
import { addProject, loadProject, missingRoles } from "./projects.ts";
import { linkRelease } from "./releases.ts";
import { addDraft, approveRule, diffRules, loadRules, parseRules, replaceRules, ruleApproved, rulesText } from "./rules.ts";
import { importRun, listRuns, writeSummary } from "./runs.ts";
import { setSecret } from "./secrets.ts";
import { ask, confirm, requireTerminal } from "./terminal.ts";
import { need, UserError } from "./types.ts";

const HELP = `AI-QA: a tester for web apps, driven by your own AI agent.

  qa project add <project> [--env uat --url https://... --roles admin,editor]
  qa project list
  qa project check <project>
  qa secret set <project> <env> <role>

  qa knowledge add <project> <url or file> [--id x --title x --kind tutorial|requirement --modules a,b]
  qa knowledge list | refresh <project>
  qa knowledge search <project> <words>

  qa rules show | approve <project>
  qa rules export <project> <file>
  qa rules import <project> <file>
  qa memory show <project> [module ...]
  qa plan <project> <release-note.html>

  qa run list <project>
  qa run import <project> <results.json> [--note release-note.html]
  qa report <project> <run-id>

For the agent:
  qa browser <project> <env> <role> open | close          log in, read-only
  qa browser <project> <env> <role> <command> [args]      snapshot, click, fill ... ("--" before text starting with -)
  qa draft rules <project> <file>
  qa draft memory <project> <module | app> <file>`;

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
    kind: { type: "string" }, modules: { type: "string" }, note: { type: "string" }, help: { type: "boolean", short: "h" },
  },
});
const [group = "", ...rest] = positionals;
const list = (text = "") => text.split(",").map(s => s.trim()).filter(Boolean);

function take(args: string[], ...names: string[]): string[] {
  need(args.length >= names.length, `Missing: ${names.slice(args.length).map(n => `<${n}>`).join(" ")}. See: qa --help`);
  return args;
}
function readFile(path: string): string {
  need(existsSync(path), `File not found: ${path}`);
  return readFileSync(path, "utf8");
}

async function project([action, ...args]: string[]) {
  const db = openDb();
  if (action === "list") {
    for (const { name } of db.prepare("SELECT name FROM projects ORDER BY name").all()) console.log(`${name}  ${projectDir(name as string)}`);
    return;
  }
  const [name] = take(args, "project") as [string];
  if (action === "add") {
    const url = flags.url ?? await ask("App URL: ");
    const env = flags.env ?? (await ask("Environment name (uat): ") || "uat");
    const roles = list((flags.roles ?? await ask("Roles, separated by commas (admin): ")) || "admin");
    console.log(`Created ${addProject(db, name, env, url, roles)}\nCheck the login labels and api_prefix in project.yaml.`);
    for (const role of roles) console.log(`Next: qa secret set ${name} ${env} ${role}`);
  } else if (action === "check") {
    const p = loadProject(name);
    const rules = loadRules(name);
    const missing = Object.keys(p.environments).flatMap(env => missingRoles(p, env).map(role => `${env} ${role}`));
    const drafts = rules.rules.filter(r => !ruleApproved(db, name, rules, r)).length;
    console.log(`Files ok. Rules: ${rules.rules.length - drafts} approved, ${drafts} draft.`);
    if (missing.length) {
      console.log(`Passwords missing:\n${missing.map(m => `  qa secret set ${name} ${m}`).join("\n")}`);
      process.exitCode = 1;
    }
  } else throw new UserError("Use: qa project add | list | check");
}

async function secret([action, ...args]: string[]) {
  need(action === "set", "Use: qa secret set <project> <env> <role>");
  const [name, env, role] = take(args, "project", "env", "role") as [string, string, string];
  const p = loadProject(name);
  need(p.environments[env], `Unknown environment ${env}.`);
  need(p.roles.includes(role), `Unknown role ${role}. Known: ${p.roles.join(", ")}`);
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
  } else if (action === "search") {
    const found = search(db, name, take(more, "words").join(" "));
    console.log(found.map(f => `[knowledge:${f.source}]\n${f.body}`).join("\n\n") || "Nothing found.");
  } else if (action === "refresh") {
    const { changed, failed } = await refreshSources(db, name);
    console.log(changed.length ? `Changed: ${changed.join(", ")}` : "No page changed.");
    const affected = loadRules(name).rules.filter(r => changed.some(id => r.source === `knowledge:${id}`));
    if (affected.length) console.log(`Review these rules, their source changed: ${affected.map(r => r.id).join(", ")}`);
    if (failed.length) { console.log(`Failed:\n  ${failed.join("\n  ")}`); process.exitCode = 1; }
  } else throw new UserError("Use: qa knowledge add | list | search | refresh");
}

async function rules([action, ...args]: string[]) {
  const [name, ...more] = take(args, "project") as [string, ...string[]];
  loadProject(name);
  if (action === "export") {
    const [file] = take(more, "file") as [string];
    need(!existsSync(file), `${file} already exists.`);
    writeFileSync(file, rulesText(name));
    console.log(`Wrote ${file}`);
    return;
  }
  const db = openDb();
  const current = loadRules(name);
  const drafts = current.rules.filter(r => !ruleApproved(db, name, current, r));
  if (action === "show") {
    for (const r of current.rules)
      console.log(`${drafts.includes(r) ? "DRAFT   " : "APPROVED"} ${r.id} [${r.module}] ${r.text} (${r.source})`);
  } else if (action === "import") {
    requireTerminal("Importing rules");
    const text = readFile(take(more, "file")[0]!);
    const changes = diffRules(current, parseRules(text));
    if (!changes.length) return console.log("No difference.");
    console.log(changes.join("\n"));
    if (!await confirm("Replace the rules?")) return console.log("Nothing changed.");
    replaceRules(name, text);
    console.log(`Imported. New and changed rules are drafts until: qa rules approve ${name}`);
  } else if (action === "approve") {
    requireTerminal("Approving rules");
    if (!drafts.length) return console.log("No draft rules.");
    for (const r of drafts) {
      console.log(`\n${r.id} [${r.module}] ${r.text}\n  Source: ${r.source}\n  API proof: ${JSON.stringify(current.modules[r.module])}`);
      const question = r.source === "observed" ? "This only describes what the app does today. Is it CORRECT?" : "Approve?";
      if (await confirm(question)) { approveRule(db, name, current, r); console.log("Approved."); }
      else console.log("Left as draft.");
    }
  } else throw new UserError("Use: qa rules show | approve | export | import");
}

function draft([kind, ...args]: string[]) {
  const [name, ...more] = take(args, "project") as [string, ...string[]];
  const p = loadProject(name);
  if (kind === "rules") {
    const added = addDraft(name, readFile(take(more, "file")[0]!));
    console.log(added.length ? `Added as draft:\n  ${added.join("\n  ")}\nThe developer approves with: qa rules approve ${name}` : "Nothing new.");
  } else if (kind === "memory") {
    const [module, file] = take(more, "module | app", "file") as [string, string];
    console.log(`Saved ${saveMemory(openDb(), p, module, readFile(file))}`);
  } else throw new UserError("Use: qa draft rules | memory");
}

function run([action, ...args]: string[]) {
  const [name, ...more] = take(args, "project") as [string, ...string[]];
  loadProject(name);
  const db = openDb();
  if (action === "list") {
    for (const r of listRuns(db, name)) console.log(`${r.run_id}  ${r.environment}  ${r.release_id}  ${r.verdict}`);
  } else if (action === "import") {
    const note = flags.note && readFile(flags.note);
    for (const file of take(more, "results.json")) {
      const report = importRun(db, name, file);
      if (note) linkRelease(db, name, note, report.release_id);
      console.log(`Imported ${report.run_id} ${report.release_id}: ${report.cases.length} cases, ${report.verdict}`);
    }
  } else throw new UserError("Use: qa run list | import");
}

function report(args: string[]) {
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
  need(action === "show", "Use: qa memory show <project> [module ...]");
  const [name, ...modules] = take(args, "project") as [string, ...string[]];
  loadProject(name);
  console.log(readMemory(name, modules));
}

async function browser(args: string[]) {
  const [name, env, role, command, ...more] = take(args, "project", "env", "role", "command") as [string, string, string, string, ...string[]];
  const project = loadProject(name);
  need(Object.hasOwn(project.environments, env), `Unknown environment ${env}.`);
  need(project.roles.includes(role), `Unknown role ${role}. Known: ${project.roles.join(", ")}`);
  const session = { project, env, role };
  if (command === "open") {
    await openBrowser(session);
    console.log(`Logged in as ${role}. Requests that change data are blocked.`);
  } else if (command === "close") {
    await closeBrowser(session);
    console.log("Closed.");
  } else console.log(await browse(session, command, more));
}

const COMMANDS: Record<string, (args: string[]) => unknown> = { project, secret, knowledge, rules, draft, run, report, plan, memory, browser };

try {
  const command = Object.hasOwn(COMMANDS, group) ? COMMANDS[group] : undefined;
  if (flags.help || !group) console.log(HELP);
  else if (!command) throw new UserError(`Unknown command: ${group}. See: qa --help`);
  else await command(rest);
} catch (e) {
  if (!(e instanceof UserError)) throw e;
  console.error(e.message);
  process.exitCode = 1;
}
