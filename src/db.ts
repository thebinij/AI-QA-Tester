import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { workspace } from "./paths.ts";

// One entry per schema version. Never edit an entry that has shipped: add a new one.
const MIGRATIONS = [`
  CREATE TABLE projects (name TEXT PRIMARY KEY, created_at TEXT NOT NULL);
  CREATE TABLE runs (
    id INTEGER PRIMARY KEY,
    project TEXT NOT NULL REFERENCES projects(name),
    environment TEXT NOT NULL,
    release_id TEXT NOT NULL,
    run_id TEXT NOT NULL,
    folder TEXT NOT NULL,
    status TEXT NOT NULL,
    verdict TEXT,
    scope TEXT,
    started_at TEXT,
    finished_at TEXT,
    details TEXT NOT NULL,
    UNIQUE (project, environment, release_id, run_id)
  );
  CREATE TABLE case_results (
    run INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    position INTEGER NOT NULL,
    case_id TEXT NOT NULL,
    status TEXT NOT NULL,
    result TEXT NOT NULL,
    PRIMARY KEY (run, position)
  );
  CREATE TABLE approvals (
    project TEXT NOT NULL REFERENCES projects(name),
    kind TEXT NOT NULL,
    item TEXT NOT NULL,
    hash TEXT NOT NULL,
    approved_by TEXT NOT NULL,
    approved_at TEXT NOT NULL,
    PRIMARY KEY (project, kind, item)
  );
  CREATE TABLE releases (
    project TEXT NOT NULL REFERENCES projects(name),
    fingerprint TEXT NOT NULL,
    release_id TEXT NOT NULL,
    PRIMARY KEY (project, fingerprint)
  );
  CREATE TABLE memory_history (
    id INTEGER PRIMARY KEY,
    project TEXT NOT NULL REFERENCES projects(name),
    file TEXT NOT NULL,
    body TEXT NOT NULL,
    replaced_at TEXT NOT NULL
  );
  CREATE VIRTUAL TABLE knowledge_text USING fts5(
    project UNINDEXED, source UNINDEXED, body,
    tokenize = "unicode61 categories 'L* N* Co Mn Mc'"
  );
`, `
  ALTER TABLE runs ADD COLUMN plan TEXT;
  CREATE UNIQUE INDEX one_running ON runs (project, environment) WHERE status = 'running';
  CREATE TABLE case_attempts (
    run INTEGER NOT NULL REFERENCES runs(id) ON DELETE CASCADE,
    case_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT,
    actions TEXT NOT NULL DEFAULT '[]',
    numbers TEXT NOT NULL DEFAULT '{}',
    PRIMARY KEY (run, case_id, attempt)
  );
  CREATE UNIQUE INDEX one_open_case ON case_attempts (run) WHERE finished_at IS NULL;
  CREATE TABLE check_results (
    run INTEGER NOT NULL,
    case_id TEXT NOT NULL,
    attempt INTEGER NOT NULL,
    check_id TEXT NOT NULL,
    expected TEXT NOT NULL,
    actual TEXT NOT NULL,
    matched INTEGER NOT NULL,
    target TEXT NOT NULL,
    element TEXT NOT NULL,
    page TEXT NOT NULL,
    PRIMARY KEY (run, case_id, attempt, check_id),
    FOREIGN KEY (run, case_id, attempt) REFERENCES case_attempts(run, case_id, attempt) ON DELETE CASCADE
  );
`, `
  ALTER TABLE case_attempts ADD COLUMN steps TEXT NOT NULL DEFAULT '[]';
  CREATE TABLE ways (
    project TEXT NOT NULL REFERENCES projects(name),
    module TEXT NOT NULL,
    case_id TEXT NOT NULL,
    role TEXT NOT NULL,
    what TEXT NOT NULL,
    test TEXT NOT NULL,
    steps TEXT NOT NULL,
    worked INTEGER NOT NULL,
    broken INTEGER NOT NULL,
    last_worked TEXT NOT NULL,
    PRIMARY KEY (project, module, case_id)
  );
`, `
  ALTER TABLE case_attempts ADD COLUMN moments TEXT NOT NULL DEFAULT '[]';
`];

export function openDb(file = join(workspace(), "qa.db")): DatabaseSync {
  if (file !== ":memory:") mkdirSync(workspace(), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(file, { timeout: 5000 });
  db.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;");
  transaction(db, () => {
    const { user_version: version } = db.prepare("PRAGMA user_version").get() as { user_version: number };
    if (version > MIGRATIONS.length) throw new Error("qa.db was made by a newer version of AI-QA. Update AI-QA.");
    for (const sql of MIGRATIONS.slice(version)) db.exec(sql);
    db.exec(`PRAGMA user_version = ${MIGRATIONS.length}`);
  });
  return db;
}

export function transaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}
