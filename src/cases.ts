import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { approve, isApproved } from "./approvals.ts";
import type { Check } from "./checks.ts";
import { projectDir } from "./paths.ts";
import type { Project } from "./projects.ts";
import type { Rules } from "./rules.ts";
import { ACTIONS, checkName, need, UserError, type Action } from "./types.ts";

/** `action` is the one write the case may perform. Without it, every write is blocked. */
export type TestCase = {
  id: string; role: string; module: string; expected: string; rules: string[]; checks: Check[];
  kind?: "validate"; action?: Action; needs?: string[];
};

const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const CASE_KEYS = ["id", "role", "module", "expected", "rules", "checks", "kind", "action", "needs"];
const CHECK_KEYS = ["id", "what", "after", "equals", "contains", "absent", "changes_by"];
const PLACEHOLDER = /\{\{(.*?)\}\}/g;

/** Test data made by the program, the same for a whole run. */
export const testData = (stamp: string): Record<string, string> =>
  ({ unique: `qa${stamp}`, email: `qa-${stamp}@example.com`, name: `QA ${stamp}` });

export const fillIn = (text: string, data: Record<string, string>) => text.replace(PLACEHOLDER, (_, key: string) => {
  need(Object.hasOwn(data, key), `Unknown test data {{${key}}}. Known: ${Object.keys(data).map(k => `{{${k}}}`).join(", ")}`);
  return data[key]!;
});

/** The reverse of fillIn, for keeping a step that also works with the next run's data. */
export const takeOut = (text: string, data: Record<string, string>) => Object.entries(data).reduce((t, [key, value]) => t.replaceAll(value, `{{${key}}}`), text);

function readList(text: string): TestCase[] {
  let list: unknown;
  try { list = JSON.parse(text); } catch (e) { throw new UserError(`cases: ${(e as Error).message}`); }
  need(Array.isArray(list), "cases: must be a list.");
  return list;
}

/** Checks a cases file against the project and its rules. A case may only need cases listed before it. */
export function parseCases(text: string, project: Project, rules: Rules): TestCase[] {
  const cases = readList(text);
  const seen = new Set<string>();
  const isText = (v: unknown) => typeof v === "string" && v.trim() !== "";
  cases.forEach((c, i) => {
    need(c && typeof c === "object" && typeof c.id === "string" && ID.test(c.id), `case ${i + 1}: id must use letters, digits, - and _.`);
    const say = (ok: unknown, message: string) => need(ok, `${c.id}: ${message}`);
    const onlyKeys = (o: object, allowed: string[]) => { for (const k of Object.keys(o)) say(allowed.includes(k), `unknown key ${k}. Allowed: ${allowed.join(", ")}`); };
    onlyKeys(c, CASE_KEYS);
    say(!seen.has(c.id), "id is used twice.");
    say(project.roles.includes(c.role), `unknown role ${c.role}.`);
    say(Object.hasOwn(rules.modules, c.module), `module ${c.module} is not in rules.yaml.`);
    const skip = rules.never_run.find(n => n.module === c.module);
    say(!skip, `module ${c.module} must never run: ${skip?.reason}`);
    say(isText(c.expected), "expected is empty.");
    say(Array.isArray(c.rules) && c.rules.length && c.rules.every(id => rules.rules.some(r => r.id === id)), "rules must list ids from rules.yaml.");
    say(c.kind === undefined || c.kind === "validate", "kind may only be validate.");
    say(c.action === undefined || ACTIONS.includes(c.action), `action must be one of ${ACTIONS.join(", ")}.`);
    say(!(c.kind && c.action), "a validate case has no action: it proves that nothing is sent.");
    say(c.needs === undefined || (Array.isArray(c.needs) && c.needs.every(id => seen.has(id))), "needs must list cases that come earlier in the file.");
    say(Array.isArray(c.checks), "checks must be a list.");
    const checks = new Set<string>();
    for (const k of c.checks) {
      say(k && typeof k === "object" && typeof k.id === "string" && ID.test(k.id) && !checks.has(k.id), "every check needs its own id.");
      onlyKeys(k, CHECK_KEYS);
      say(isText(k.what), `check ${k.id}: what is empty.`);
      say(k.after === undefined || k.after === "reload", `check ${k.id}: after may only be reload.`);
      const kinds = (["equals", "contains", "absent", "changes_by"] as const).filter(key => k[key] !== undefined);
      say(kinds.length === 1, `check ${k.id}: use exactly one of equals, contains, absent, changes_by.`);
      say(kinds[0] === "changes_by" ? Number.isFinite(k.changes_by) : isText(k[kinds[0]!]), `check ${k.id}: ${kinds[0]} has a wrong value.`);
      if (kinds[0] !== "changes_by") fillIn(k[kinds[0]!] as string, testData("0"));
      checks.add(k.id);
    }
    seen.add(c.id);
  });
  return cases;
}

const file = (project: string, release: string) => join(projectDir(project), "releases", checkName("release", release), "cases.json");

export function loadCases(project: Project, rules: Rules, release: string): TestCase[] {
  const path = file(project.name, release);
  need(existsSync(path), `No cases for ${release}. The agent adds them with: qa draft cases ${project.name} ${release} <file>`);
  return parseCases(readFileSync(path, "utf8"), project, rules);
}

/** Adds cases, or replaces those with the same id. A case that changes data loses its approval if it is edited, because its hash changes. */
export function draftCases(project: Project, rules: Rules, release: string, text: string): string[] {
  const path = file(project.name, release);
  const all = new Map((existsSync(path) ? loadCases(project, rules, release) : []).map(c => [c.id, c]));
  const drafts = readList(text);
  for (const c of drafts) all.set(c?.id, c);
  const merged = JSON.stringify([...all.values()], null, 2) + "\n";
  parseCases(merged, project, rules);
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, merged);
  return drafts.map(c => c.id);
}

/** Approving a case also allows its one write, outside production. */
export const approveCase = (db: DatabaseSync, project: string, release: string, c: TestCase) => approve(db, project, "case", `${release}/${c.id}`, c);
export const caseApproved = (db: DatabaseSync, project: string, release: string, c: TestCase) => isApproved(db, project, "case", `${release}/${c.id}`, c);
/** Only a case that changes data needs a person's approval. */
export const caseReady = (db: DatabaseSync, project: string, release: string, c: TestCase) => !c.action || caseApproved(db, project, release, c);
