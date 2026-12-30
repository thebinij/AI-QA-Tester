import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";
import { need } from "./types.ts";

/** Agent shells normally have no terminal, so this keeps decisions with a person. It is a guard, not a wall. */
export function requireTerminal(what: string) {
  need(process.stdin.isTTY && process.stdout.isTTY, `${what} must be done by a person, in a terminal window.`);
}

export async function ask(question: string, hidden = false): Promise<string> {
  requireTerminal("This step");
  // readline echoes typed keys through `output`; for passwords that goes nowhere
  const output = hidden ? new Writable({ write: (_chunk, _encoding, done) => done() }) : process.stdout;
  if (hidden) process.stdout.write(question);
  const rl = createInterface({ input: process.stdin, output, terminal: true });
  const closed = new AbortController();
  rl.on("SIGINT", () => closed.abort());
  try {
    return (await rl.question(hidden ? "" : question, { signal: closed.signal })).trim();
  } catch (e) {
    if (closed.signal.aborted) process.exit(130);
    throw e;
  } finally {
    rl.close();
    if (hidden) process.stdout.write("\n");
  }
}

export const confirm = async (question: string) => (await ask(`${question} Type yes: `)).toLowerCase() === "yes";
