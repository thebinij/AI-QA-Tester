import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { testBrowser } from "./browser.ts";
import { openDb } from "./db.ts";
import { secretsDir, workspace } from "./paths.ts";
import { need } from "./types.ts";

const SKILL = join(import.meta.dirname, "skill/SKILL.md");
const claudeSkill = () => join(process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills/ai-qa/SKILL.md");

export function installSkill(agent: string): string {
  need(agent === "claude", "Use: qa install-skill claude. Other agents are not supported yet.");
  const path = claudeSkill();
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, readFileSync(SKILL));
  return path;
}

/** Claude Code settings that keep the agent away from passwords and approvals. `//` starts an absolute path there. */
export const denyRules = () => ({
  permissions: { deny: [`Read(/${secretsDir()}/**)`, `Edit(/${secretsDir()}/**)`, `Read(/${join(workspace(), "qa.db*")})`, `Edit(/${join(workspace(), "qa.db*")})`] },
});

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
  found.push({ ok: !problem, what: "Browser and video", fix: `${problem}\nIn the AI-QA folder run: npx playwright-cli install-browser chromium` });
  try {
    found.push({ ok: true, what: `Claude Code ${execFileSync("claude", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()}` });
  } catch {
    found.push({ ok: false, what: "Claude Code", fix: "Install it and sign in: https://code.claude.com" });
  }
  const installed = existsSync(claudeSkill()) && readFileSync(claudeSkill(), "utf8") === readFileSync(SKILL, "utf8");
  found.push({ ok: installed, what: "Skill for Claude Code", fix: "Missing or outdated. Run: qa install-skill claude" });
  return found;
}
