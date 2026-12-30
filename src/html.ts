import { Parser } from "htmlparser2";

const BLOCKS = new Set(["li", "p", "h1", "h2", "h3", "h4", "tr"]);
const PAGE_BLOCKS = new Set([...BLOCKS, "h5", "h6", "div", "section", "article", "dt", "dd", "pre", "blockquote", "table", "ul", "ol"]);
const HIDDEN = new Set(["script", "style", "title", "noscript", "svg"]);

/** Visible text of each heading, paragraph, list item and table row. `wholePage` also splits on layout blocks. */
export function textItems(html: string, wholePage = false): string[] {
  const blocks = wholePage ? PAGE_BLOCKS : BLOCKS;
  const items: string[] = [];
  let buffer = "";
  let hidden = 0;
  const flush = () => {
    const text = buffer.split(/\s+/).filter(Boolean).join(" ");
    if (text) items.push(text);
    buffer = "";
  };
  const parser = new Parser({
    onopentag(tag) {
      if (HIDDEN.has(tag)) hidden++;
      if (blocks.has(tag) || tag === "br") flush();
      else if (tag === "td" || tag === "th") buffer += " ";
    },
    onclosetag(tag) {
      if (HIDDEN.has(tag)) hidden--;
      if (blocks.has(tag)) flush();
    },
    ontext(text) {
      if (!hidden) buffer += text;
    },
  });
  parser.end(html);
  flush();
  return items;
}

const ESCAPES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#x27;" };
export const escapeHtml = (value: unknown) => String(value).replace(/[&<>"']/g, c => ESCAPES[c]!);

const STYLE = `:root{color-scheme:light dark;--line:#8884;--soft:#8881;--good:#1a7f37;--bad:#cf222e;--wait:#9a6700}
@media(prefers-color-scheme:dark){:root{--good:#4ac26b;--bad:#ff7b72;--wait:#d4a72c}}
*{box-sizing:border-box}body{font:15px/1.5 system-ui,sans-serif;margin:0 auto;max-width:980px;padding:24px 16px 64px}
h1{font-size:24px;margin:8px 0}h2{font-size:18px;margin:32px 0 8px}h3{font-size:16px;margin:0}p{margin:6px 0}ul{margin:6px 0;padding-left:20px}
section,article{border:1px solid var(--line);border-radius:8px;padding:14px 16px;margin:12px 0}
table{border-collapse:collapse;width:100%}td,th{border-bottom:1px solid var(--line);padding:6px 8px;text-align:left;vertical-align:top}
code{background:var(--soft);padding:2px 6px;border-radius:4px;overflow-wrap:anywhere}video,img{max-width:100%;border:1px solid var(--line);border-radius:6px}
video{width:100%;display:block}figure{margin:10px 0}dl{display:grid;grid-template-columns:90px 1fr;gap:4px 12px;margin:8px 0}dt{opacity:.7}dd{margin:0;overflow-wrap:anywhere}
.tag{font-weight:600;color:var(--wait)}.PASS,.READY_FOR_QA_REVIEW{color:var(--good)}.FAIL,.FLAKY,.HOLD{color:var(--bad)}.muted{opacity:.7}
button,.button{font:inherit;padding:6px 14px;border-radius:6px;border:1px solid currentColor;color:inherit;background:none;cursor:pointer;text-decoration:none;display:inline-block}.danger{color:var(--bad)}.main{font-weight:600}
label{display:block;margin:12px 0;font-weight:600}input,select,textarea{display:block;font:inherit;font-weight:400;width:100%;max-width:480px;padding:7px 10px;margin-top:4px;border:1px solid #888;border-radius:6px;background:transparent;color:inherit}option{color:CanvasText;background:Canvas}small{display:block;font-weight:400;opacity:.7}section h2{margin-top:0}section h3{margin-top:16px}.row h2{margin:0}pre{white-space:pre-wrap;overflow-wrap:anywhere;font:inherit;margin:0}li{white-space:pre-line}.run{display:flex;gap:12px;align-items:end;flex-wrap:wrap;margin:12px 0}.run label{margin:0}.fact{border-bottom:1px solid var(--line);padding:4px 0 12px}.fact button{margin-right:8px}textarea{max-width:none!important;field-sizing:content;min-height:3.6em}.row{display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap}summary{cursor:pointer}`;

/** A complete page. `body` must already be escaped. */
export const page = (title: string, body: string, script = "") => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${escapeHtml(title)}</title><style>${STYLE}</style>${script}</head><body><main>${body}</main></body></html>
`;
const WORDS: Record<string, string> = { READY_FOR_QA_REVIEW: "Ready for your review", HOLD: "Hold", PASS: "Passed", FAIL: "Failed", FLAKY: "Flaky", BLOCKED: "Blocked", NEEDS_CLARIFICATION: "Needs clarification", NOT_RUN: "Not run" };
export const statusWord = (status: string) => WORDS[status] ?? status;
export const tag = (status: string) => `<span class="tag ${escapeHtml(status)}">${escapeHtml(statusWord(status))}</span>`;
export const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;

/** Date and time on this computer's clock, for example 2026-01-31 14:05. */
export const when = (iso?: string) => iso && !Number.isNaN(Date.parse(iso)) ? new Date(iso).toLocaleString("sv-SE", { dateStyle: "short", timeStyle: "short" }) : "";
