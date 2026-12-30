import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { checkName } from "./types.ts";

export const VERSION: string = JSON.parse(readFileSync(join(import.meta.dirname, "../package.json"), "utf8")).version;
export const workspace = () => process.env.AI_QA_HOME || join(homedir(), "ai-qa");
export const secretsDir = () => join(process.env.AI_QA_CONFIG || join(homedir(), ".config", "ai-qa"), "secrets");
export const projectDir = (project: string) => join(workspace(), "projects", checkName("project name", project));
