import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { testBrowser } from "./browser.ts";
import { openDb } from "./db.ts";
import { secretsDir, workspace } from "./paths.ts";
import { need } from "./types.ts";

const SKILL = join(import.meta.dirname, "skill/SKILL.md");
/** Where each agent looks for skills. Codex and opencode both read ~/.agents. */
const FOLDERS: Record<string, () => string> = {
  claude: () => process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"),
  codex: () => join(homedir(), ".agents"),
  opencode: () => join(homedir(), ".agents"),
};
const skillPath = (agent: string) => join(FOLDERS[agent]!(), "skills/ai-qa/SKILL.md");

export function installSkill(agent: string): string {
  need(Object.hasOwn(FOLDERS, agent), `Use: qa install-skill ${Object.keys(FOLDERS).join(" | ")}. For any other agent, tell it: run "qa guide" and follow it.`);
  const path = skillPath(agent);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, readFileSync(SKILL));
  return path;
}

/** The supported agents that are installed on this computer. */
export const findAgents = () => Object.keys(FOLDERS).filter(agent => !spawnSync(agent, ["--version"], { stdio: "ignore" }).error);

/** The skill without its header, for agents that do not know skills. */
export const guide = () => readFileSync(SKILL, "utf8").replace(/^---\n[\s\S]*?\n---\n+/, "");

/** Claude Code settings that keep the agent away from passwords and approvals. `//` starts an absolute path there. */
export const denyRules = () => ({
  permissions: { deny: [`Read(/${secretsDir()}/**)`, `Edit(/${secretsDir()}/**)`, `Read(/${join(workspace(), "qa.db*")})`, `Edit(/${join(workspace(), "qa.db*")})`] },
});

/** The rules above that are not in the developer's Claude Code settings yet. */
export function missingDenyRules() {
  const file = join(FOLDERS.claude!(), "settings.json");
  const text = existsSync(file) ? readFileSync(file, "utf8") : "";
  return { file, rules: denyRules().permissions.deny.filter(rule => !text.includes(JSON.stringify(rule))) };
}

export type Finding = { ok: boolean; what: string; fix?: string };

export async function doctor(): Promise<Finding[]> {
  const found: Finding[] = [];
  const major = Number(process.versions.node.split(".")[0]);
  found.push({ ok: major >= 24, what: `Node ${process.versions.node}`, fix: "Install Node 24 or newer." });
  try {
    openDb().close();
    found.push({ ok: true, what: `Workspace ${workspace()}` });
  } catch (e) {
    found.push({ ok: false, what: `Workspace ${workspace()}`, fix: (e as Error).message });
  }
  const dir = mkdtempSync(join(tmpdir(), "ai-qa-doctor-"));
  const problem = await testBrowser(dir);
  rmSync(dir, { recursive: true, force: true });
  found.push({ ok: !problem, what: "Browser and video", fix: `${problem}\n        Run: qa setup${process.platform === "linux" ? "\n        If Linux packages are missing: npx playwright install-deps chromium" : ""}` });
  const agents = findAgents();
  found.push({ ok: agents.length > 0, what: `Coding agent: ${agents.join(", ") || "none found"}`, fix: "Install Claude Code, Codex or opencode, and sign in. Another agent works too: tell it to run \"qa guide\"." });
  for (const agent of agents) {
    const ok = existsSync(skillPath(agent)) && readFileSync(skillPath(agent), "utf8") === readFileSync(SKILL, "utf8");
    found.push({ ok, what: `Skill for ${agent}`, fix: `Missing or outdated. If you use ${agent}, run: qa install-skill ${agent}` });
  }
  return found;
}
