import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { caseReady, loadCases } from "./cases.ts";
import { count } from "./html.ts";
import { projectDir } from "./paths.ts";
import { missingRoles, settingsApproved, type Project } from "./projects.ts";
import { loadRules } from "./rules.ts";
import { UserError } from "./types.ts";

const releasesOf = (name: string) => {
  const dir = join(projectDir(name), "releases");
  return existsSync(dir) ? readdirSync(dir).filter(r => existsSync(join(dir, r, "cases.json"))).toSorted() : [];
};

/** Releases with cases that may run, and the environments where a run can start now. */
export function runnable(db: DatabaseSync, project: Project): { releases: string[]; envs: string[] } {
  const rules = loadRules(project.name);
  const busy = db.prepare("SELECT 1 FROM runs WHERE project = ? AND environment = ? AND status = 'running'");
  return {
    envs: Object.keys(project.environments).filter(env => settingsApproved(db, project, env) && missingRoles(project, env).length < project.roles.length && !busy.get(project.name, env)),
    releases: releasesOf(project.name).filter(release => {
      try { return loadCases(project, rules, release).some(c => caseReady(db, project.name, release, c)); } catch (err) {
        if (err instanceof UserError) return false; // waiting() reports it
        throw err;
      }
    }),
  };
}

/** What only the developer can do, with the command for it. */
export function waiting(db: DatabaseSync, project: Project): { what: string; command: string }[] {
  const { name } = project;
  const rules = loadRules(name);
  const out = Object.keys(project.environments).flatMap(env => missingRoles(project, env).map(role => ({ what: `Password missing for ${role} on ${env}`, command: `qa secret set ${name} ${env} ${role}` })));
  // storing a password also approves the settings, so that one command is enough
  const changed = Object.keys(project.environments).filter(env => !settingsApproved(db, project, env) && !missingRoles(project, env).length);
  if (changed.length) out.push({ what: `Settings to approve on ${changed.join(", ")}`, command: `qa project approve ${name}` });
  for (const release of releasesOf(name)) {
    try {
      const open = loadCases(project, rules, release).filter(c => !caseReady(db, name, release, c)).length;
      if (open) out.push({ what: `${count(open, "case")} of ${release} to approve, because of data changes`, command: `qa cases approve ${name} ${release}` });
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      out.push({ what: `Fix or remove releases/${release}/cases.json (${err.message}), then check it`, command: `qa cases show ${name} ${release}` });
    }
  }
  return out;
}
