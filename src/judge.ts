import type { Module } from "./rules.ts";
import type { Action, CaseResult, Status } from "./types.ts";

const METHODS: Record<Action, string> = {
  create: "POST", import: "POST", edit: "PUT|PATCH|POST", delete: "DELETE", unlink: "DELETE|PATCH|POST",
  disable: "PATCH|PUT|POST", status: "PATCH|PUT|POST", approve: "PATCH|PUT|POST", send: "POST", other: "POST|PUT|PATCH|DELETE",
};
const MOCK = "[service-worker]";
const succeeded = (call: string) => /^\S+ 2\d\d /.test(call);

/** A path prefix as a pattern. `*` stands for one path segment; everything else is literal. */
export const pathPattern = (path: string) =>
  path.replace(/\/$/, "").split("*").map(s => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[^/]+");
const anyOf = (paths: string[]) => `(?:${paths.map(pathPattern).join("|")})`;

/** Only the module's own endpoints. Notifications, profile and token refresh prove nothing. */
export function relevantCalls(apiPrefix: string[], module: Module | undefined, calls: string[]): string[] {
  const start = `^\\S+ \\d+ ${anyOf(apiPrefix)}`;
  const wanted = new RegExp(start + (module ? anyOf(module.api) : "/\\S+"));
  const excluded = module?.api_exclude?.length ? new RegExp(start + anyOf(module.api_exclude)) : undefined;
  return calls.filter(c => c.includes(MOCK) || (wanted.test(c) && !excluded?.test(c)));
}

/** How far to trust a PASS or FAIL. Other statuses have none. */
function confidence(c: CaseResult): [string, string] {
  const calls = c.api ?? [];
  if (c.status === "PASS") {
    if (c.kind === "validate") return ["high", "Messages seen and no write request sent."];
    if (c.actual.includes("not read") || !calls.some(succeeded)) return ["low", "Screen only: no module data request backs this."];
    if (c.kind === "write") return ["high", "Write request succeeded and the screen confirmed it."];
    if (c.kind === "total") return ["high", "Total moved as expected after a real write."];
    return ["medium", "API answered, but its body was not compared with the screen."];
  }
  if (c.status === "FAIL") {
    if (calls.some(x => x.includes(MOCK) || /^\S+ [45]\d\d /.test(x))) return ["high", "The API returned an error or a mock answered."];
    if (calls.some(x => /^(POST|PUT|PATCH|DELETE) /.test(x))) return ["medium", "API accepted the write but the screen disagrees."];
    return ["low", "Script observation only: check the video."];
  }
  return ["", ""];
}

/** Applies the verdict rules to cases in run order. Returns new cases and leaves the input unchanged. */
export function judge(apiPrefix: string[], module: Module | undefined, input: CaseResult[]): CaseResult[] {
  const passed = new Set<string>();
  return input.map(original => {
    const c: CaseResult = { ...original, api: relevantCalls(apiPrefix, module, original.api ?? []) };
    const calls = c.api!;
    const set = (status: Status, why: string) => {
      c.status = status;
      if (status === "BLOCKED") { c.reason = why; c.actual = ""; }
      else c.actual = why;
    };
    const unmet = c.needs?.find(id => !passed.has(id));
    if (unmet) {
      set("BLOCKED", `Not tested: ${unmet} did not succeed.`);
    } else if (calls.some(x => x.includes(MOCK))) {
      set("FAIL", "Answered by a service worker (mock), not the server.");
    } else if (c.status === "PASS" && calls.some(x => /^\S+ 5\d\d /.test(x))) {
      set("FAIL", `The API returned a server error: ${calls.filter(x => /^\S+ 5\d\d /.test(x)).join("; ")}`);
    } else if (c.status === "PASS" && c.kind === "validate" && calls.some(x => /^(POST|PUT|PATCH|DELETE) /.test(x))) {
      set("FAIL", `The form was sent although it had to be refused: ${calls.join("; ")}`);
    } else if (c.kind === "write") {
      const methods = METHODS[c.action ?? "other"];
      const sent = calls.filter(x => new RegExp(`^(${methods}) `).test(x));
      if (c.status === "PASS" && !sent.some(succeeded))
        set("FAIL", `Screen changed but no successful ${methods} reached the API (mock?). ${c.actual}`);
      else if (c.status === "FAIL" && !sent.length)
        set("BLOCKED", "No request was sent, so the form was not submitted (script or validation): not verified.");
      else if (c.status === "FAIL" && !c.actual.includes(" API: "))
        c.actual += ` API: ${sent.join("; ")}`;
    } else if (c.status === "PASS" && (c.kind === "load" || c.kind === "total") && !calls.some(succeeded)) {
      set("NEEDS_CLARIFICATION", `The page shows content but made no data request of its own (static or mock?). ${c.actual}`);
      c.reason = "No module API call.";
    }
    if (c.status === "PASS") passed.add(c.id);
    [c.confidence, c.confidence_reason] = confidence(c);
    return c;
  });
}

export const verdict = (cases: CaseResult[], gaps: string[] = []) =>
  cases.length && cases.every(c => c.status === "PASS") && !gaps.length ? "READY_FOR_QA_REVIEW" : "HOLD";
