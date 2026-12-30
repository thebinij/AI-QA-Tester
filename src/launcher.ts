import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { closeSync, existsSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { denyRules, guide } from "./agents.ts";
import { projectDir } from "./paths.ts";
import type { Run } from "./runner.ts";
import { need } from "./types.ts";

const MAX_AGENTS = 3;
/** All that a background agent may do. It may keep notes about the app. It cannot change rules or cases, approve, change settings or use other programs. */
const ALLOWED = ["brief", "browser", "case", "run status", "run finish", "memory", "knowledge show", "knowledge search", "cases show"].map(c => `Bash(qa ${c} *)`);
// shortcut: known only to this dashboard process. After a restart of the dashboard, Stop still ends the run, and qa then refuses the agent's commands
const agents = new Map<number, ChildProcess>();
const logFile = (run: Run["row"]) => join(run.folder, "agent.log");
const alive = (child?: ChildProcess) => child?.pid !== undefined && child.exitCode === null && child.signalCode === null;

/** Refuses before a run is made, so that no run is left without an agent. */
export function needAgent() {
  need([...agents.values()].filter(alive).length < MAX_AGENTS, `${MAX_AGENTS} runs are active already. Wait until one ends.`);
  need(!spawnSync("claude", ["--version"], { stdio: "ignore" }).error, "The Run button needs Claude Code. With another agent, ask it to run the tests.");
}

/** Starts Claude Code in the background on an active run, with the developer's own login. */
export function launch(run: Run, briefing: string) {
  need(!alive(agents.get(run.row.id)), "An agent is already working on this run.");
  const { project, row, plan } = run;
  const prompt = `Continue the active test run of the project ${project.name} on ${row.environment}, release ${row.release_id}.
Start with: qa run status ${project.name} --env ${row.environment}
Run every case that is to do, in the order listed, then: qa run finish ${project.name} --env ${row.environment}
Add --env ${row.environment} to every "qa run" and "qa case" command. Run one plain qa command at a time, without pipes.
You run in the background. Nobody can answer questions, and only the qa commands for testing work. If a case cannot continue, block it with the reason and go on with the next one.
End with a short summary. What is known about the app and the instructions for qa follow.

${briefing}

${guide()}`;
  // the key would bill an API account instead of using the subscription
  const { ANTHROPIC_API_KEY: _key, CLAUDECODE: _nested, ...env } = process.env;
  const log = openSync(logFile(row), "w", 0o600);
  const child = spawn("claude", ["-p", "--restricted", "--strict-mcp-config", "--disable-slash-commands", "--no-session-persistence", "--permission-prompts", "none",
    "--tools", "Bash,Read", "--allowedTools", ...ALLOWED, "--disallowedTools", ...denyRules().permissions.deny],
    { cwd: projectDir(project.name), env, stdio: ["pipe", log, log], timeout: plan.max_minutes * 60_000 });
  closeSync(log);
  agents.set(row.id, child);
  child.on("error", err => console.error(err.message));
  child.stdin!.on("error", () => {}); // it ended before reading: its log says why
  child.stdin!.end(prompt);
}

export const stopAgent = (id: number) => { const child = agents.get(id); if (alive(child)) child!.kill(); };

/** What the dashboard knows about the agent of a run it started. */
export function agentOf(row: Run["row"]): { working: boolean; said: string } | undefined {
  const child = agents.get(row.id);
  return child && { working: alive(child), said: existsSync(logFile(row)) ? readFileSync(logFile(row), "utf8").trim().slice(-2000) : "" };
}
