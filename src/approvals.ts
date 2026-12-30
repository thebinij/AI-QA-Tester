import { createHash } from "node:crypto";
import { userInfo } from "node:os";
import type { DatabaseSync } from "node:sqlite";

/** Key order does not matter, so reformatting a file does not cancel an approval. */
function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object")
    return Object.fromEntries(Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => [k, canonical(v)]));
  return value;
}
const hash = (content: unknown) => createHash("sha256").update(JSON.stringify(canonical(content))).digest("hex");

export function approve(db: DatabaseSync, project: string, kind: string, item: string, content: unknown) {
  db.prepare("INSERT OR REPLACE INTO approvals VALUES (?, ?, ?, ?, ?, ?)")
    .run(project, kind, item, hash(content), userInfo().username, new Date().toISOString());
}

/** Approved, and not changed since. */
export function isApproved(db: DatabaseSync, project: string, kind: string, item: string, content: unknown): boolean {
  const row = db.prepare("SELECT hash FROM approvals WHERE project = ? AND kind = ? AND item = ?").get(project, kind, item);
  return row?.hash === hash(content);
}
