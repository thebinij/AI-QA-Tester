import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { LineCounter, parseDocument } from "yaml";
import { approve, isApproved } from "./approvals.ts";
import { projectDir } from "./paths.ts";
import { need, UserError } from "./types.ts";

export type Module = { page?: string; api: string[]; api_exclude?: string[] };
export type Rule = { id: string; module: string; text: string; source: string };
export type Rules = {
  version: 1;
  modules: Record<string, Module>;
  rules: Rule[];
  guidance: string[];
  never_run: { module: string; reason: string }[];
};

const KEYS = ["version", "modules", "rules", "guidance", "never_run"];
const SOURCE = /^(release note\b.*|knowledge:[a-z0-9-]+|owner\b.*|observed)$/;

/** Strict on purpose: an unknown key may be an attempt to change a built-in rule, or a typo that would be ignored. */
export function parseRules(text: string): Rules {
  const lines = new LineCounter();
  const doc = parseDocument(text, { lineCounter: lines });
  if (doc.errors[0]) throw new UserError(`rules: ${doc.errors[0].message}`);
  const data = (doc.toJS() ?? {}) as Record<string, any>;

  const check = (ok: unknown, path: (string | number)[], message: string) => {
    if (ok) return;
    let offset = 0;
    for (let n = path.length; n > 0; n--) {
      const node = doc.getIn(path.slice(0, n), true) as { range?: [number, number, number] } | undefined;
      if (node?.range) { offset = node.range[0]; break; }
    }
    throw new UserError(`rules, line ${lines.linePos(offset).line}: ${path.join(".") || "file"}: ${message}`);
  };
  const isMap = (v: unknown) => typeof v === "object" && v !== null && !Array.isArray(v);
  const onlyKeys = (value: object, allowed: string[], path: (string | number)[]) => {
    for (const key of Object.keys(value)) check(allowed.includes(key), [...path, key], `unknown key. Allowed: ${allowed.join(", ")}`);
  };
  const isText = (v: unknown) => typeof v === "string" && v.trim() !== "";
  const isPaths = (v: unknown) => Array.isArray(v) && v.every(p => typeof p === "string" && p.startsWith("/"));

  check(isMap(data), [], "must be a list of keys and values.");
  onlyKeys(data, KEYS, []);
  check(data.version === 1, ["version"], "must be 1.");
  const { modules = {}, rules = [], guidance = [], never_run = [] } = data;

  check(isMap(modules), ["modules"], "must be a map of module names.");
  for (const [name, m] of Object.entries<any>(modules)) {
    const at = ["modules", name];
    check(/^[a-z0-9][a-z0-9-]*$/.test(name), at, "use lowercase letters, digits and hyphens.");
    check(isMap(m), at, "must have an api list.");
    onlyKeys(m, ["page", "api", "api_exclude"], at);
    check(isPaths(m.api) && m.api.length, [...at, "api"], "must be a list of paths starting with /.");
    check(m.api_exclude === undefined || isPaths(m.api_exclude), [...at, "api_exclude"], "must be a list of paths starting with /.");
    check(m.page === undefined || (isText(m.page) && m.page.startsWith("/")), [...at, "page"], "must start with /.");
  }
  check(Array.isArray(rules), ["rules"], "must be a list.");
  const seen = new Set<string>();
  rules.forEach((r: any, i: number) => {
    const at = ["rules", i];
    check(isMap(r), at, "must have id, module, text and source.");
    onlyKeys(r, ["id", "module", "text", "source"], at);
    check(isText(r.id) && /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(r.id), [...at, "id"], "use letters, digits, - and _.");
    check(!seen.has(r.id), [...at, "id"], `${r.id} is used twice.`);
    seen.add(r.id);
    check(Object.hasOwn(modules, r.module), [...at, "module"], `${r.module} is not listed under modules.`);
    check(isText(r.text), [...at, "text"], "is empty.");
    check(isText(r.source) && SOURCE.test(r.source), [...at, "source"], "must be observed, owner..., release note..., or knowledge:<id>.");
  });
  check(Array.isArray(guidance), ["guidance"], "must be a list.");
  guidance.forEach((g: unknown, i: number) => check(isText(g), ["guidance", i], "must be text."));
  check(Array.isArray(never_run), ["never_run"], "must be a list.");
  never_run.forEach((n: any, i: number) => {
    check(isMap(n), ["never_run", i], "must have module and reason.");
    onlyKeys(n, ["module", "reason"], ["never_run", i]);
    check(isText(n.module) && isText(n.reason), ["never_run", i], "must have module and reason.");
  });
  return { version: 1, modules, rules, guidance, never_run };
}

const file = (project: string) => join(projectDir(project), "rules.yaml");
export const rulesText = (project: string) => readFileSync(file(project), "utf8");
export const loadRules = (project: string) => parseRules(rulesText(project));

/** What an approval covers. The module is included because it decides which API calls count as proof. */
const approved = (rules: Rules, rule: Rule) => ({ rule, module: rules.modules[rule.module] });

export const ruleApproved = (db: DatabaseSync, project: string, rules: Rules, rule: Rule) =>
  isApproved(db, project, "rule", rule.id, approved(rules, rule));

export const approveRule = (db: DatabaseSync, project: string, rules: Rules, rule: Rule) =>
  approve(db, project, "rule", rule.id, approved(rules, rule));

/** Agent drafts may add. They may not change or remove what is already there. */
export function addDraft(project: string, draftText: string): string[] {
  const draft = parseRules(draftText);
  const current = loadRules(project);
  const doc = parseDocument(rulesText(project));
  const added: string[] = [];
  const append = (key: string, value: unknown) =>
    doc.hasIn([key]) ? doc.addIn([key], doc.createNode(value)) : doc.setIn([key], doc.createNode([value]));

  for (const [name, module] of Object.entries(draft.modules)) {
    if (!Object.hasOwn(current.modules, name)) {
      doc.setIn(["modules", name], doc.createNode(module));
      added.push(`module ${name}`);
    } else {
      need(isDeepStrictEqual(current.modules[name], module), `Module ${name} already exists. Only the developer may change it.`);
    }
  }
  for (const rule of draft.rules) {
    const old = current.rules.find(r => r.id === rule.id);
    need(!old || isDeepStrictEqual(old, rule), `Rule ${rule.id} already exists. Use a new id, or ask the developer to change it.`);
    if (!old) { append("rules", rule); added.push(`rule ${rule.id}`); }
  }
  for (const text of draft.guidance) if (!current.guidance.includes(text)) { append("guidance", text); added.push(`guidance: ${text}`); }
  for (const skip of draft.never_run)
    if (!current.never_run.some(n => n.module === skip.module)) { append("never_run", skip); added.push(`never run ${skip.module}`); }

  const text = doc.toString();
  parseRules(text);
  writeFileSync(file(project), text);
  return added;
}

/** Lines describing how `next` differs from `current`. */
export function diffRules(current: Rules, next: Rules): string[] {
  const out: string[] = [];
  const compare = (label: string, a: Record<string, unknown>, b: Record<string, unknown>) => {
    for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
      if (!Object.hasOwn(a, key)) out.push(`+ ${label} ${key}: ${JSON.stringify(b[key])}`);
      else if (!Object.hasOwn(b, key)) out.push(`- ${label} ${key}: ${JSON.stringify(a[key])}`);
      else if (!isDeepStrictEqual(a[key], b[key])) out.push(`~ ${label} ${key}: ${JSON.stringify(a[key])} -> ${JSON.stringify(b[key])}`);
    }
  };
  const byId = (r: Rules) => Object.fromEntries(r.rules.map(x => [x.id, x]));
  const byText = (r: Rules) => Object.fromEntries(r.guidance.map(x => [x, true]));
  const byModule = (r: Rules) => Object.fromEntries(r.never_run.map(x => [x.module, x.reason]));
  compare("module", current.modules, next.modules);
  compare("rule", byId(current), byId(next));
  compare("guidance", byText(current), byText(next));
  compare("never run", byModule(current), byModule(next));
  return out;
}

export function replaceRules(project: string, text: string) {
  parseRules(text);
  writeFileSync(file(project), text);
}
