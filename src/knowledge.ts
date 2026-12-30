import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import mammoth from "mammoth";
import { extractText } from "unpdf";
import { parse, stringify } from "yaml";
import { transaction } from "./db.ts";
import { textItems } from "./html.ts";
import { projectDir } from "./paths.ts";
import { checkName, need } from "./types.ts";

export type Source = { id: string; title: string; from: string; kind: "tutorial" | "requirement"; modules: string[]; fetched: string; /** When a refresh last found other text. */ changed?: string };

const MAX_BYTES = 30 * 1024 * 1024;
const PASSAGE = 800;
const TYPES: Record<string, string> = {
  "text/html": ".html", "application/xhtml+xml": ".html", "text/plain": ".txt", "text/markdown": ".md", "application/pdf": ".pdf",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": ".docx",
};
const isUrl = (from: string) => /^https?:\/\//i.test(from);
const dirOf = (project: string) => join(projectDir(project), "knowledge");

export const listSources = (project: string): Source[] => parse(readFileSync(join(dirOf(project), "sources.yaml"), "utf8")) ?? [];

async function toText(data: Buffer, ext: string): Promise<string> {
  if (ext === ".html" || ext === ".htm") return textItems(data.toString("utf8"), true).join("\n");
  if (ext === ".pdf") return (await extractText(new Uint8Array(data), { mergePages: false })).text.join("\n\n");
  if (ext === ".docx") return (await mammoth.extractRawText({ buffer: data })).value;
  need([".md", ".txt"].includes(ext), `Cannot read ${ext || "this"} files. Use a web page, .html, .md, .txt, .pdf or .docx.`);
  return data.toString("utf8");
}

async function download(url: string): Promise<{ data: Buffer; ext: string }> {
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  need(response.ok, `${url} answered ${response.status}. If it needs a login, save the page as a file and add that.`);
  const type = (response.headers.get("content-type") ?? "").split(";")[0]!.trim().toLowerCase();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    need(size <= MAX_BYTES, `${url} is larger than 30 MB.`);
    chunks.push(chunk);
  }
  return { data: Buffer.concat(chunks), ext: TYPES[type] ?? extname(new URL(url).pathname).toLowerCase() };
}

async function read(from: string) {
  let data: Buffer, ext: string;
  if (isUrl(from)) ({ data, ext } = await download(from));
  else {
    need(existsSync(from), `File not found: ${from}`);
    data = readFileSync(from);
    ext = extname(from).toLowerCase();
    need(data.length <= MAX_BYTES, `${from} is larger than 30 MB.`);
  }
  const text = (await toText(data, ext)).trim();
  need(text, `No readable text in ${from}. If the page needs JavaScript or is a scan, add a text or PDF copy.`);
  return { data, ext, text };
}

/** Splits on line breaks into passages short enough to hand to an agent. */
function passages(text: string): string[] {
  const out: string[] = [];
  let current = "";
  for (const line of text.split(/\n+/).flatMap(l => l.match(new RegExp(`.{1,${PASSAGE}}(?:\\s|$)|.{1,${PASSAGE}}`, "gu")) ?? [])) {
    if (current && current.length + line.length > PASSAGE) { out.push(current); current = ""; }
    current += (current ? "\n" : "") + line.trim();
  }
  return current ? [...out, current] : out;
}

function store(db: DatabaseSync, project: string, source: Source, content: Awaited<ReturnType<typeof read>>) {
  const dir = dirOf(project);
  for (const folder of ["originals", "text"]) mkdirSync(join(dir, folder), { recursive: true });
  writeFileSync(join(dir, "originals", source.id + content.ext), content.data);
  writeFileSync(join(dir, "text", `${source.id}.md`), content.text + "\n");
  transaction(db, () => {
    db.prepare("DELETE FROM knowledge_text WHERE project = ? AND source = ?").run(project, source.id);
    const insert = db.prepare("INSERT INTO knowledge_text VALUES (?, ?, ?)");
    for (const passage of passages(content.text)) insert.run(project, source.id, passage);
  });
  const sources = listSources(project).filter(s => s.id !== source.id);
  writeFileSync(join(dir, "sources.yaml"), stringify([...sources, source]));
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60);

export async function addSource(db: DatabaseSync, project: string, from: string,
  options: { id?: string; title?: string; kind?: string; modules?: string[] } = {}): Promise<Source> {
  const kind = options.kind ?? "tutorial";
  need(kind === "tutorial" || kind === "requirement", "Kind must be tutorial or requirement.");
  const last = isUrl(from) ? new URL(from).pathname.split("/").filter(Boolean).at(-1) ?? new URL(from).hostname : from;
  const id = checkName("knowledge id (use --id)", options.id ?? slug(basename(last, extname(last))));
  need(!listSources(project).some(s => s.id === id), `Knowledge ${id} already exists. Use --id for another name.`);
  const content = await read(from);
  const source: Source = { id, title: options.title ?? content.text.split("\n")[0]!.slice(0, 100), from, kind, modules: options.modules ?? [], fetched: new Date().toISOString().slice(0, 10) };
  store(db, project, source, content);
  return source;
}

/** The whole text of one document, to follow a tutorial from start to end. */
export function readText(project: string, id: string): string {
  const path = join(dirOf(project), "text", `${checkName("knowledge id", id)}.md`);
  need(existsSync(path), `No document ${id}. See: qa knowledge list ${project}`);
  return readFileSync(path, "utf8");
}

/** Fetches web pages again. Returns the ids whose text changed, and the ones that failed. */
export async function refreshSources(db: DatabaseSync, project: string) {
  const changed: string[] = [], failed: string[] = [];
  for (const source of listSources(project).filter(s => isUrl(s.from))) {
    try {
      const content = await read(source.from);
      const today = new Date().toISOString().slice(0, 10);
      const differs = content.text + "\n" !== readText(project, source.id);
      if (differs) changed.push(source.id);
      store(db, project, { ...source, fetched: today, ...(differs && { changed: today }) }, content);
    } catch (e) {
      failed.push(`${source.id}: ${(e as Error).message}`);
    }
  }
  return { changed, failed };
}

/** Best passages that contain every word, or any word if none has them all. */
export function search(db: DatabaseSync, project: string, query: string, limit = 5): { source: string; body: string }[] {
  const words = query.split(/\s+/).filter(w => /[\p{L}\p{N}]/u.test(w)).map(w => `"${w.replaceAll('"', '""')}"`);
  need(words.length, "Type at least one word to search for.");
  const find = db.prepare("SELECT source, body FROM knowledge_text WHERE knowledge_text MATCH ? AND project = ? ORDER BY rank LIMIT ?");
  const all = find.all(words.join(" AND "), project, limit);
  return (all.length ? all : find.all(words.join(" OR "), project, limit)) as { source: string; body: string }[];
}
