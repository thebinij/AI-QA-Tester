import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { decodeHTML } from "entities";

/** Identity of a release note's visible text, so re-saving or restyling it does not look new. */
export function fingerprint(source: string): string {
  const text = source.replace(/<(script|style)\b[\s\S]*?<\/\1>|<!--[\s\S]*?-->|<[^>]+>/gi, " ");
  return createHash("sha256").update(decodeHTML(text).split(/\s+/).filter(Boolean).join(" ").toLowerCase()).digest("hex");
}

export const linkRelease = (db: DatabaseSync, project: string, note: string, releaseId: string) =>
  db.prepare("INSERT OR REPLACE INTO releases VALUES (?, ?, ?)").run(project, fingerprint(note), releaseId);

/** Finished runs of a note that was tested before, oldest first. */
export function earlierRuns(db: DatabaseSync, project: string, note: string) {
  const runs = db.prepare(`SELECT r.id, r.run_id, r.environment, r.finished_at, r.verdict FROM runs r
    JOIN releases l ON l.project = r.project AND l.release_id = r.release_id
    WHERE l.project = ? AND l.fingerprint = ? AND r.status = 'done' ORDER BY r.finished_at`).all(project, fingerprint(note));
  const cases = db.prepare("SELECT case_id, status FROM case_results WHERE run = ? ORDER BY position");
  return runs.map(({ id, ...run }) => ({ ...run, cases: Object.fromEntries(cases.all(id!).map(c => [c.case_id, c.status])) }));
}
