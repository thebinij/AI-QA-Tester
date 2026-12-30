import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { secretsDir } from "./paths.ts";
import { checkName, need } from "./types.ts";

type Credentials = Record<string, { username: string; password: string }>;

const file = (project: string, env: string) =>
  join(secretsDir(), `${checkName("project name", project)}.${checkName("environment", env)}.json`);

export function getSecrets(project: string, env: string): Credentials {
  const path = file(project, env);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
}

export function setSecret(project: string, env: string, role: string, username: string, password: string) {
  need(username && password, "Username and password cannot be empty.");
  const path = file(project, env);
  const all = { ...getSecrets(project, env), [role]: { username, password } };
  mkdirSync(secretsDir(), { recursive: true, mode: 0o700 });
  writeFileSync(`${path}.tmp`, JSON.stringify(all, null, 2), { mode: 0o600 });
  chmodSync(`${path}.tmp`, 0o600);
  renameSync(`${path}.tmp`, path);
}

/** Names have no dots, so the first dot ends the project name. */
export function removeSecrets(project: string) {
  for (const name of existsSync(secretsDir()) ? readdirSync(secretsDir()) : [])
    if (name.split(".")[0] === checkName("project name", project)) rmSync(join(secretsDir(), name));
}

/** True if the text holds a stored password, or a username that is an email address. */
export function containsSecret(text: string, project: string, envs: string[]): boolean {
  return envs.flatMap(env => Object.values(getSecrets(project, env)))
    .some(({ username, password }) => text.includes(password) || (username.includes("@") && text.includes(username)));
}
