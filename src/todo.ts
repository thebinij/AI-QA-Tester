import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { caseApproved, loadCases } from "./cases.ts";
import { projectDir } from "./paths.ts";
import { missingRoles, settingsApproved, type Project } from "./projects.ts";
import { loadRules, ruleApproved } from "./rules.ts";
import { UserError } from "./types.ts";

const releasesOf = (name: string) => {
  const dir = join(projectDir(name), "releases");
  return existsSync(dir) ? readdirSync(dir).filter(r => existsSync(join(dir, r, "cases.json"))).sort() : [];
};

/** Releases with approved cases, and the environments whose settings are approved. */
export function runnable(db: DatabaseSync, project: Project): { releases: string[]; envs: string[] } {
  const rules = loadRules(project.name);
  return {
    envs: Object.keys(project.environments).filter(env => settingsApproved(db, project, env)),
    releases: releasesOf(project.name).filter(release => {
      try { return loadCases(project, rules, release).some(c => caseApproved(db, project.name, release, c)); } catch (err) {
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
  const drafts = rules.rules.filter(r => !ruleApproved(db, name, rules, r)).length;
  if (drafts) out.push({ what: `${drafts} rules to approve`, command: `qa rules approve ${name}` });
  for (const release of releasesOf(name)) {
    try {
      const open = loadCases(project, rules, release).filter(c => !caseApproved(db, name, release, c)).length;
      if (open) out.push({ what: `${open} cases of ${release} to approve`, command: `qa cases approve ${name} ${release}` });
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      out.push({ what: `Fix or remove releases/${release}/cases.json (${err.message}), then check it`, command: `qa cases show ${name} ${release}` });
    }
  }
  return out;
}
