import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { basename, dirname, extname, join, resolve } from "node:path";
import { count, escapeHtml as e, page, statusWord, tag, when } from "./html.ts";
import type { CaseResult, Report, Status } from "./types.ts";

const VIDEO = [".webm", ".mp4"];
const isVideo = (path: string) => VIDEO.includes(extname(path));

/** For `video: fail`: delete videos of passed cases. */
export function prunePassed(report: Report, folder: string) {
  for (const c of report.cases) {
    if (c.status !== "PASS") continue;
    for (const video of c.evidence.filter(isVideo)) rmSync(join(folder, video), { force: true });
    c.evidence = c.evidence.filter(p => !isVideo(p));
    delete c.clip;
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

const ORDER: Status[] = ["FAIL", "FLAKY", "BLOCKED", "NEEDS_CLARIFICATION", "NOT_RUN", "PASS"];

/** What changed since an earlier run of the same release. */
export function changes(report: Report, previous: Report): string[] {
  const before = new Map(previous.cases.map(c => [c.id, c.status]));
  return report.cases.flatMap(c => {
    const old = before.get(c.id);
    return !old ? [`${c.id}: new, ${statusWord(c.status)}`] : old !== c.status ? [`${c.id}: ${statusWord(old)}, now ${statusWord(c.status)}`] : [];
  });
}

function duration(from?: string, to?: string): string {
  const seconds = Math.round((Date.parse(to ?? "") - Date.parse(from ?? "")) / 1000);
  if (Number.isNaN(seconds)) return "not known";
  return seconds < 60 ? `${seconds} seconds` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

/** The final summary of a run, built only from stored results. Links to evidence are relative to the run folder. */
export function render(report: Report, previous?: Report): string {
  const cases = ORDER.flatMap(status => report.cases.filter(c => c.status === status));
  const ids = (status: Status) => cases.filter(c => c.status === status).map(c => c.id);
  const counts = ORDER.filter(s => ids(s).length);
  const reasons = [...counts.filter(s => s !== "PASS").map(s => `${tag(s)}: ${e(ids(s).join(", "))}`), ...report.gaps.map(g => `Gap: ${e(g)}`)];
  const list = (items: string[]) => `<ul>${items.map(i => `<li>${i}</li>`).join("")}</ul>`;
  const name = (path: string) => e(basename(path, extname(path)));

  /** Opens where the case got stuck. Each step is a link to its moment: the dashboard moves the player, a saved page opens the video there. */
  const player = (path: string, moments: NonNullable<CaseResult["clip"]>["moments"]) => {
    const stuck = moments.find(m => m.stuck);
    const link = (m: (typeof moments)[number]) => `<a href="${e(path)}#t=${m.at}">${clock(m.at)}</a> ${e(m.what)}`;
    return `<figure><video controls preload="metadata" src="${e(path)}${stuck ? `#t=${stuck.at}` : ""}"></video><figcaption><span class="muted">${name(path)}</span>${stuck ? `<p class="FAIL">Stuck at ${link(stuck)}</p>` : ""}
${moments.length ? `<details${stuck ? " open" : ""}><summary>${count(moments.length, "step")}</summary><ol>${moments.map(m => `<li${m.stuck ? ` class="FAIL"` : ""}>${link(m)}</li>`).join("")}</ol></details>` : ""}</figcaption></figure>`;
  };
  const one = (c: CaseResult) => {
    const images = c.evidence.filter(p => /\.(png|jpe?g)$/i.test(p));
    const api = c.api === undefined || c.api === null ? "not logged" : !c.api.length ? "none" : `<details><summary>${count(c.api.length, "call")}</summary>${c.api.map(e).join("<br>")}</details>`;
    return `<article id="${e(c.id)}"><h3>${e(c.id)} ${tag(c.status)}${c.confidence ? ` <span class="muted">(${e(c.confidence)} confidence)</span>` : ""}</h3><dl>
<dt>Expected</dt><dd>${e(c.expected)}</dd>${c.actual ? `<dt>Found</dt><dd>${e(c.actual)}</dd>` : ""}${c.reason ? `<dt>Reason</dt><dd>${e(c.reason)}</dd>` : ""}
${c.confidence_reason ? `<dt>Proof</dt><dd>${e(c.confidence_reason)}</dd>` : ""}<dt>API calls</dt><dd>${api}</dd></dl>
${c.evidence.filter(isVideo).map(p => player(p, c.clip?.video === p ? c.clip.moments : [])).join("") || (c.attempts ? `<p class="muted">No video.</p>` : "")}
${images.length ? `<details><summary>${count(images.length, "screenshot")}</summary>${images.map(p => `<figure><img loading="lazy" alt="${name(p)}" src="${e(p)}"><figcaption class="muted">${name(p)}</figcaption></figure>`).join("")}</details>` : ""}</article>`;
  };
  const changed = previous && changes(report, previous);
  return page(`${report.release_id} on ${report.environment}`, `<h1>${e(report.release_id)} on ${e(report.environment)}: ${tag(report.verdict)}</h1>
<p class="muted">${e(report.run_id)}${report.finished_at ? `, finished ${when(report.finished_at)}` : ""}</p>
<section><p>${counts.map(s => `${tag(s)} ${ids(s).length}`).join(" &nbsp; ") || "No cases."}</p>
${report.verdict === "HOLD" ? `<p>Why it is on hold:</p>${list(reasons)}` : "<p>Every case passed. A person decides on the release.</p>"}
<dl><dt>Time</dt><dd>${duration(report.started_at, report.finished_at)}</dd><dt>AI usage</dt><dd>${report.usage ? e(typeof report.usage === "string" ? report.usage : JSON.stringify(report.usage)) : "not known"}</dd>
<dt>Test data</dt><dd>${e(report.cleanup_status || "not recorded")}</dd></dl></section>
${changed ? `<h2>Since the last run</h2><p class="muted">Compared with ${e(previous.run_id)}</p>${changed.length ? list(changed.map(e)) : "<p>No case changed.</p>"}` : ""}
<h2>Cases</h2>${cases.map(one).join("")}`);
}
