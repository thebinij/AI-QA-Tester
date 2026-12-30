import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { transaction } from "./db.ts";
import { render } from "./report.ts";
import { need, STATUSES, type CaseResult, type Report } from "./types.ts";

/** Stores a finished run. Saving the same run again replaces it. */
export function saveRun(db: DatabaseSync, project: string, folder: string, report: Report) {
  const { cases, run_id, release_id, environment, verdict, scope, started_at, finished_at, ...details } = report;
  transaction(db, () => {
    db.prepare("DELETE FROM runs WHERE project = ? AND environment = ? AND release_id = ? AND run_id = ?").run(project, environment, release_id, run_id);
    const { lastInsertRowid: run } = db.prepare(`INSERT INTO runs
      (project, environment, release_id, run_id, folder, status, verdict, scope, started_at, finished_at, details)
      VALUES (?, ?, ?, ?, ?, 'done', ?, ?, ?, ?, ?)`)
      .run(project, environment, release_id, run_id, folder, verdict, scope ?? null, started_at ?? null, finished_at ?? null, JSON.stringify(details));
    const insert = db.prepare("INSERT INTO case_results VALUES (?, ?, ?, ?, ?)");
    cases.forEach((c, i) => insert.run(run, i, c.id, c.status, JSON.stringify(c)));
  });
}

/** Imports a results.json from disk. Its files stay where they are. */
export function importRun(db: DatabaseSync, project: string, file: string): Report {
  const report = JSON.parse(readFileSync(file, "utf8")) as Report;
  for (const key of ["run_id", "release_id", "environment", "verdict"] as const) need(typeof report[key] === "string", `${file}: missing ${key}`);
  need(Array.isArray(report.cases) && Array.isArray(report.gaps), `${file}: missing cases or gaps`);
  for (const c of report.cases) need(typeof c.id === "string" && STATUSES.includes(c.status) && Array.isArray(c.evidence), `${file}: invalid case ${c.id}`);
  saveRun(db, project, resolve(dirname(file)), report);
  return report;
}

export type RunRow = { id: number; folder: string } & Pick<Report, "run_id" | "release_id" | "environment" | "verdict" | "finished_at">;

export const listRuns = (db: DatabaseSync, project: string, runId?: string) =>
  db.prepare(`SELECT id, run_id, release_id, environment, verdict, finished_at, folder FROM runs
    WHERE project = ? AND (? IS NULL OR run_id = ?) ORDER BY run_id DESC, release_id`).all(project, runId ?? null, runId ?? null) as RunRow[];

export function loadRun(db: DatabaseSync, id: number): Report {
  const row = db.prepare("SELECT * FROM runs WHERE id = ?").get(id) as Record<string, any>;
  const cases = db.prepare("SELECT result FROM case_results WHERE run = ? ORDER BY position").all(id)
    .map(r => JSON.parse(r.result as string) as CaseResult);
  const { run_id, release_id, environment, verdict, scope, started_at, finished_at } = row;
  return { ...JSON.parse(row.details), run_id, release_id, environment, verdict, scope, started_at, finished_at, cases };
}

export function writeSummary(db: DatabaseSync, run: RunRow): string {
  const file = join(run.folder, "summary.html");
  writeFileSync(file, summaryOf(db, run.id));
  return file;
}

/** The summary page, compared with the run of the same release before it. */
export function summaryOf(db: DatabaseSync, id: number): string {
  const report = loadRun(db, id);
  const previous = db.prepare(`SELECT p.id FROM runs p JOIN runs r ON r.id = ? WHERE p.project = r.project AND p.environment = r.environment AND p.release_id = r.release_id
    AND p.status = 'done' AND p.finished_at < r.finished_at ORDER BY p.finished_at DESC LIMIT 1`).get(id);
  return render(report, previous && loadRun(db, previous.id as number));
}
