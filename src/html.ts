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
