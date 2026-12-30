import type { DatabaseSync } from "node:sqlite";
import type { TestCase } from "./cases.ts";

/** ["browser", command, ...arguments], ["before", check, element] or ["check", check, element]. Test data is kept as {{placeholders}}. */
export type Step = string[];
export type Way = { module: string; case_id: string; role: string; what: string; steps: Step[]; worked: number; broken: boolean; last_worked: string };

/** A reference such as e12 is only valid until the page changes. */
export const isReference = (target: string) => /^(f\d+)?e\d+$/.test(target);
const byPosition = (step: Step) => step.some(part => /\.(nth|first|last)\(|nth=|:nth-/.test(part));
/** A way belongs to what the case tests. If that changes, the old steps prove nothing. */
const testOf = (c: TestCase) => JSON.stringify([c.role, c.module, c.action ?? null, c.kind ?? null, c.expected, c.checks]);
const row = (db: DatabaseSync, project: string, c: TestCase) =>
  db.prepare("SELECT test, steps, broken FROM ways WHERE project = ? AND module = ? AND case_id = ?").get(project, c.module, c.id) as { test: string; steps: string; broken: number } | undefined;

/** Keeps the steps of a case that passed. A longer way does not replace a shorter one that still works. */
export function saveWay(db: DatabaseSync, project: string, c: TestCase, steps: Step[]) {
  if (!steps.length || steps.some(s => s.some(isReference))) return;
  // the third row is another record next time, so it must not be changed or deleted without looking
  if (c.action && steps.some(byPosition)) return;
  const old = row(db, project, c), text = JSON.stringify(steps), test = testOf(c), now = new Date().toISOString();
  if (old?.test === test && old.steps === text)
    db.prepare("UPDATE ways SET worked = worked + 1, broken = 0, last_worked = ? WHERE project = ? AND module = ? AND case_id = ?").run(now, project, c.module, c.id);
  else if (!old || old.broken || old.test !== test || steps.length < JSON.parse(old.steps).length)
    db.prepare("INSERT OR REPLACE INTO ways VALUES (?, ?, ?, ?, ?, ?, ?, 1, 0, ?)").run(project, c.module, c.id, c.role, c.expected, test, text, now);
}

export function knownWay(db: DatabaseSync, project: string, c: TestCase): Step[] | undefined {
  const way = row(db, project, c);
  return way && !way.broken && way.test === testOf(c) ? JSON.parse(way.steps) : undefined;
}

export const breakWay = (db: DatabaseSync, project: string, c: TestCase) =>
  db.prepare("UPDATE ways SET broken = 1 WHERE project = ? AND module = ? AND case_id = ?").run(project, c.module, c.id);

export const forgetWay = (db: DatabaseSync, project: string, module: string, id: string) =>
  db.prepare("DELETE FROM ways WHERE project = ? AND module = ? AND case_id = ?").run(project, module, id);

export const listWays = (db: DatabaseSync, project: string): Way[] =>
  db.prepare("SELECT module, case_id, role, what, steps, worked, broken, last_worked FROM ways WHERE project = ? ORDER BY module, case_id").all(project)
    .map(w => ({ ...w, steps: JSON.parse(w.steps as string), broken: Boolean(w.broken) }) as Way);
