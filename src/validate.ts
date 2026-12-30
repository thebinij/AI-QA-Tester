import { existsSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve } from "node:path";
import { verdict } from "./judge.ts";
import { ACTIONS, checkName, need, STATUSES, type Action, type Report } from "./types.ts";

export type Case = { id: string; role: string; mutations: Action[]; expected: string };
export type RunRequest = {
  environment: string;
  release_id: string;
  scope: "release" | "smoke" | "regression" | "failed" | "full";
  selected_case_ids: string[];
  approved_case_ids: string[];
  allowed_mutations: Action[];
  cleanup_delete_approved: boolean;
  budget: { max_minutes: number; max_actions_per_case: number; max_recoveries_per_case: number };
};
/** `roles` are the ones with stored credentials. */
export type Context = { cases: Case[]; roles: string[]; production: boolean };

const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === "string");
const subset = (a: string[], b: Iterable<string>) => { const all = new Set(b); return a.every(x => all.has(x)); };
const unique = (a: string[]) => new Set(a).size === a.length;

/** Checks a run before it starts. Returns warnings for cases that cannot give a verdict. */
export function validateRequest(r: RunRequest, { cases, roles, production }: Context): string[] {
  checkName("release ID", r.release_id);
  need(unique(cases.map(c => c.id)), "Duplicate catalogue IDs.");
  const byId = new Map(cases.map(c => [c.id, c]));
  const ids = r.selected_case_ids;
  need(isList(ids) && ids.length && unique(ids) && subset(ids, byId.keys()), "Select unique existing case IDs.");
  need(["release", "smoke", "regression", "failed", "full"].includes(r.scope), "Invalid scope.");
  need(isList(r.allowed_mutations) && subset(r.allowed_mutations, ACTIONS), "Unknown mutation permission.");
  need(typeof r.cleanup_delete_approved === "boolean", "cleanup_delete_approved must be true or false.");
  if (production) need(!r.allowed_mutations.length && !r.cleanup_delete_approved, "Production mutations forbidden.");
  need(!r.allowed_mutations.includes("delete") || r.cleanup_delete_approved, "Delete requires separate approval.");
  need(isList(r.approved_case_ids) && subset(r.approved_case_ids, ids), "Unknown or unselected approved cases.");
  for (const key of ["max_minutes", "max_actions_per_case", "max_recoveries_per_case"] as const)
    need(Number.isInteger(r.budget?.[key]) && r.budget[key] > 0, `Invalid budget: ${key}`);
  return ids.flatMap(id => {
    const c = byId.get(id)!;
    return [
      !roles.includes(c.role) && `${id}: role unavailable; BLOCKED until its password is stored.`,
      !subset(c.mutations, r.allowed_mutations) && `${id}: mutation not authorized; BLOCKED.`,
      !r.approved_case_ids.includes(id) && `${id}: expectation not approved; NEEDS_CLARIFICATION (or BLOCKED).`,
    ].filter(w => w !== false);
  });
}

/** Checks a finished run against its request. Says nothing about whether the app is correct. */
export function validateResult(r: RunRequest, { cases, roles }: Context, report: Report, folder: string) {
  for (const key of ["environment", "release_id", "scope"] as const) need(r[key] === report[key], `${key} mismatch`);
  for (const key of ["run_id", "started_at", "finished_at", "browser"] as const) need(report[key]?.trim(), `Missing ${key}`);
  need(["build_id", "usage", "cleanup_status", "created_records"].every(k => k in report), "Missing report metadata.");
  need(Array.isArray(report.created_records), "created_records must be a list.");
  need(isList(report.gaps), "gaps must be a list.");
  const ids = report.cases.map(c => c.id);
  need(unique(ids) && ids.length === r.selected_case_ids.length && subset(ids, r.selected_case_ids), "Report must include exactly every selected case once.");
  const byId = new Map(cases.map(c => [c.id, c]));
  const base = resolve(folder);
  for (const row of report.cases) {
    const { id, status } = row;
    const c = byId.get(id);
    need(c, `${id}: not in the catalogue.`);
    need(STATUSES.includes(status), `${id}: invalid status.`);
    need([row.expected, row.actual, row.reason].every(t => typeof t === "string"), `${id}: missing descriptions.`);
    need(row.expected.trim(), `${id}: expected must be stated.`);
    need(Number.isInteger(row.attempts) && row.attempts >= 0, `${id}: invalid attempts.`);
    need(isList(row.evidence), `${id}: evidence must be a list.`);
    if (status === "PASS" || status === "FAIL" || status === "FLAKY") {
      need(r.approved_case_ids.includes(id), `${id}: no approved expectation.`);
      need(roles.includes(c.role), `${id}: role unavailable.`);
      need(subset(c.mutations, r.allowed_mutations), `${id}: write not authorized.`);
      need(row.actual.trim() && row.evidence.length && row.attempts > 0, `${id}: actual results, evidence and attempts required.`);
      need(status !== "FLAKY" || row.attempts >= 2, `${id}: flaky requires multiple attempts.`);
    } else {
      need(row.reason.trim(), `${id}: reason required for ${status}.`);
    }
    for (const evidence of row.evidence) {
      const target = resolve(base, evidence);
      const inside = relative(base, target);
      need(!isAbsolute(evidence) && !inside.startsWith("..") && !isAbsolute(inside) && existsSync(target) && statSync(target).isFile(),
        `${id}: invalid or missing evidence: ${evidence}`);
    }
  }
  const expected = verdict(report.cases, report.gaps);
  need(report.verdict === expected, `Conservative verdict must be ${expected}.`);
}
