export const STATUSES = ["PASS", "FAIL", "FLAKY", "BLOCKED", "NEEDS_CLARIFICATION", "NOT_RUN"] as const;
export type Status = (typeof STATUSES)[number];

export const ACTIONS = ["create", "edit", "import", "delete", "unlink", "disable", "status", "approve", "send", "other"] as const;
export type Action = (typeof ACTIONS)[number];

/** One case of a run. `kind` says what the case proves; `action` is the write it performs or counts. */
export type CaseResult = {
  id: string;
  status: Status;
  expected: string;
  actual: string;
  reason: string;
  evidence: string[];
  attempts: number;
  api?: string[] | null;
  kind?: "write" | "total" | "load" | "validate";
  action?: Action;
  needs?: string[];
  confidence?: string;
  confidence_reason?: string;
  /** What happens when in the video, in seconds. The step where the case got stuck is marked. */
  clip?: { video: string; moments: { at: number; what: string; stuck?: boolean }[] };
};

export type Report = {
  run_id: string;
  release_id: string;
  environment: string;
  verdict: "READY_FOR_QA_REVIEW" | "HOLD";
  cases: CaseResult[];
  gaps: string[];
  scope?: string;
  browser?: string;
  build_id?: string | null;
  started_at?: string;
  finished_at?: string;
  usage?: unknown;
  cleanup_status?: string;
  created_records?: unknown[];
};

/** An error whose message is meant for the user, shown without a stack trace. */
export class UserError extends Error {}

export function need(ok: unknown, message: string): asserts ok {
  if (!ok) throw new UserError(message);
}

const NAME = /^[a-z0-9][a-z0-9-]*$/;

/** Names become folder names, so anything that could leave the folder is refused. */
export function checkName(what: string, value: string): string {
  need(NAME.test(value), `Invalid ${what} "${value}": use lowercase letters, digits and hyphens.`);
  return value;
}
