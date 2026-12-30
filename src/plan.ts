import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { textItems } from "./html.ts";
import { projectDir } from "./paths.ts";
import { earlierRuns, fingerprint } from "./releases.ts";
import { need } from "./types.ts";

/** "categories" also matches "category" in the note. */
const stem = (module: string) => module.replaceAll("-", " ").replace(/(ies|y|s)$/, "");

/** One plan per release note. An existing plan is never overwritten. */
export function makePlan(db: DatabaseSync, project: string, noteFile: string): { path: string; message: string } {
  need(existsSync(noteFile) && /\.html?$/i.test(noteFile), `Release note must be an HTML file: ${noteFile}`);
  const dir = projectDir(project);
  const name = basename(noteFile, extname(noteFile));
  const source = readFileSync(noteFile, "utf8");
  const key = fingerprint(source);
  const path = join(dir, "releases/plans", `${name}.md`);
  if (existsSync(path)) {
    const stale = readFileSync(path, "utf8").includes(key) ? "" : "NOTE CHANGED since this plan was made: update the plan.\n";
    return { path, message: `${stale}Plan exists, use it.` };
  }
  const items = [...new Set(textItems(source))];
  const text = items.join(" ").toLowerCase();
  const modulesDir = join(dir, "memory/modules");
  const modules = existsSync(modulesDir)
    ? readdirSync(modulesDir).filter(f => f.endsWith(".md") && text.includes(stem(f.slice(0, -3)))).toSorted() : [];
  const earlier = earlierRuns(db, project, source);
  const rows = items.map((item, i) => `| R${i + 1} | ${item.replaceAll("|", "/")} |  |  |  |`).join("\n");
  mkdirSync(join(dir, "releases/plans"), { recursive: true });
  writeFileSync(path, `# Test plan: ${name}
Release note: \`${basename(noteFile)}\` · fingerprint \`${key}\`

## Earlier testing
${earlier.length ? JSON.stringify(earlier, null, 2) : "This note has not been tested."}

## Known modules to reuse
${modules.map(m => `- \`memory/modules/${m}\``).join("\n") || "- none matched; check `memory/modules/` by hand"}

## Release items and coverage
| ID | From the release note | Module | Case IDs (reuse first) | Expected (approved) |
|---|---|---|---|---|
${rows}

## Test data and teardown
- Fixtures to reuse or create:
- What gets written, and how it is reverted:

## Open questions for the QA owner
-
`);
  return { path, message: "New plan created. Fill the empty columns and ask the open questions, then test." };
}
