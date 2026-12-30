import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { escapeHtml as e } from "./html.ts";
import type { CaseResult, Report } from "./types.ts";

const VIDEO = [".webm", ".mp4"];
const isVideo = (path: string) => VIDEO.includes(extname(path));

/** For `video: fail`: delete videos of passed cases, unless the video is the only evidence. */
export function prunePassed(report: Report, folder: string) {
  for (const c of report.cases) {
    const rest = c.evidence.filter(p => !isVideo(p));
    if (c.status !== "PASS" || !rest.length) continue;
    for (const video of c.evidence.filter(isVideo)) rmSync(join(folder, video), { force: true });
    c.evidence = rest;
  }
}

function finishedAt(folder: string): number {
  const file = join(folder, "results.json");
  const time = existsSync(file) ? Date.parse(JSON.parse(readFileSync(file, "utf8")).finished_at) : NaN;
  return Number.isNaN(time) ? 0 : time;
}

/** A rerun replaces that case's video: remove it from older sibling runs. */
export function dropOldVideos(report: Report, folder: string) {
  const here = resolve(folder);
  const now = Date.parse(report.finished_at ?? "");
  const older = readdirSync(dirname(here), { withFileTypes: true })
    .filter(d => d.isDirectory()).map(d => join(dirname(here), d.name))
    .filter(d => d !== here && finishedAt(d) < now);
  for (const c of report.cases.filter(c => c.attempts))
    for (const run of older) for (const ext of VIDEO) rmSync(join(run, "evidence", c.id + ext), { force: true });
}

export function render(report: Report): string {
  const media = (evidence: string[]) => evidence.filter(isVideo).map(p =>
    `<figure><video controls preload="metadata" width="480" src="${e(p)}"></video><figcaption>${e(basename(p, extname(p)))}</figcaption></figure>`).join("") || "no video";
  const api = (calls: string[] | null | undefined) => {
    if (!calls) return "not logged";
    if (!calls.length) return "<b>no API call</b>";
    return `<details><summary>${calls.length} call(s)</summary>${calls.map(e).join("<br>")}</details>`;
  };
  const row = (c: CaseResult) =>
    `<tr class="${e(c.status)}"><td>${e(c.id)}</td><td title="${e(c.confidence_reason ?? "")}">${e(c.status)}${c.confidence ? ` (${e(c.confidence)} confidence)` : ""}</td><td>${e(c.expected)}</td>` +
    `<td>${e(c.actual || c.reason)}</td><td>${api(c.api)}</td><td>${media(c.evidence)}</td></tr>`;
  const counts = new Map<string, number>();
  for (const c of report.cases) counts.set(c.status, (counts.get(c.status) ?? 0) + 1);
  return `<!doctype html><meta charset="utf-8"><title>QA ${e(report.run_id)}</title>
<style>body{font:14px system-ui;margin:24px}table{border-collapse:collapse}td,th{border:1px solid #ccc;padding:6px;vertical-align:top}
.PASS td:nth-child(2){background:#cfc}.FAIL td:nth-child(2),.FLAKY td:nth-child(2){background:#fcc}</style>
<h1>${e(report.release_id)} / ${e(report.environment)}: ${e(report.verdict)}</h1>
<p>${e([...counts].sort().map(([k, v]) => `${k} ${v}`).join(", "))}</p>
<table><tr><th>Case</th><th>Status</th><th>Expected</th><th>Actual / reason</th><th>API</th><th>Video</th></tr>${report.cases.map(row).join("")}</table>
<h2>Gaps</h2><ul>${report.gaps.map(g => `<li>${e(g)}</li>`).join("")}</ul>`;
}
