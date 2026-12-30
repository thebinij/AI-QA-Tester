import type { DatabaseSync } from "node:sqlite";
import { linksOf, readMemory, reviewMemory } from "./memory.ts";
import type { Project } from "./projects.ts";
import { loadRules } from "./rules.ts";
import { listWays } from "./ways.ts";

/** What an agent should know before it works: notes, rules, proven ways, and what other modules say about these. */
export function brief(db: DatabaseSync, project: Project, modules: string[]): string {
  const { name } = project;
  const all = loadRules(name);
  const wanted = (module: string) => !modules.length || modules.includes(module);
  const section = (title: string, lines: string[]) => lines.length ? `# ${title}\n${lines.map(l => `- ${l}`).join("\n")}\n` : "";
  return [
    readMemory(name, modules),
    section("Linked modules", linksOf(name).filter(l => modules.includes(l.to) || modules.includes(l.module)).map(l => `${l.module}: ${l.text}`)),
    section("Rules: what is correct", all.rules.filter(r => wanted(r.module)).map(r => `${r.id} [${r.module}] ${r.text} (${r.source})`)),
    section("Guidance", all.guidance),
    section("Never run", all.never_run.map(n => `${n.module}: ${n.reason}`)),
    section("Proven ways, repeated with qa case repeat", listWays(db, name).filter(w => wanted(w.module))
      .map(w => `${w.case_id} [${w.module}] ${w.what}: ${w.broken ? "no longer works, find the new way" : `${w.steps.length} steps, worked ${w.worked} times`}`)),
    section("To check or learn", reviewMemory(project)),
  ].filter(Boolean).join("\n");
}
