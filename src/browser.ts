import { execFile, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { pathPattern } from "./judge.ts";
import { projectDir, secretsDir } from "./paths.ts";
import type { Project } from "./projects.ts";
import { getSecrets } from "./secrets.ts";
import { need, UserError } from "./types.ts";
import { isReference } from "./ways.ts";
import { FPS } from "./video.ts";

export type Session = { project: Project; env: string; role: string };

/** What an agent may use, with the number of arguments. No scripts, cookies, storage or request mocking. */
export const COMMANDS: Record<string, [min: number, max: number]> = {
  snapshot: [0, 1], find: [1, 1], screenshot: [0, 1], goto: [1, 1], reload: [0, 0], "go-back": [0, 0], "go-forward": [0, 0],
  click: [1, 1], dblclick: [1, 1], hover: [1, 1], fill: [2, 2], type: [1, 1], press: [1, 1], select: [2, 2], check: [1, 1], uncheck: [1, 1],
  drag: [2, 2], upload: [1, Infinity], mousewheel: [2, 2], "dialog-accept": [0, 1], "dialog-dismiss": [0, 0],
  "tab-list": [0, 0], "tab-select": [1, 1], "tab-close": [0, 1],
};
/** The browser tool replaces this name with the password, and the password with this name in everything it prints. */
const PASSWORD = "AI_QA_PASSWORD";
const TOOL = fileURLToPath(import.meta.resolve("@playwright/cli/playwright-cli.js"));
const LOGIN_TIMEOUT = 20_000;

const sessionName = ({ project, env, role }: Session) => `${project.name}_${env}_${role}`;
const folder = (s: Session) => join(projectDir(s.project.name), ".browser", sessionName(s));

const COLOURS = { action: "#d97706", good: "#1a7f37", bad: "#cf222e" };
const playwright = (s: Session, ...args: string[]) => tool(folder(s), sessionName(s), args);

function tool(cwd: string, session: string, args: string[]): Promise<{ ok: boolean; out: string }> {
  // the developer's own settings for this tool must not loosen ours
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PLAYWRIGHT_(MCP|CLI)_/.test(key)));
  return new Promise(done => {
    execFile(process.execPath, [TOOL, `-s=${session}`, ...args], { cwd, env, maxBuffer: 50 * 1024 * 1024 },
      (error, stdout, stderr) => done({ ok: !error && !stdout.includes("### Error"), out: (stdout + stderr).trim() }));
  });
}

/** Downloads the browser, if it is not there yet. */
export const installBrowser = () => spawnSync(process.execPath, [TOOL, "install-browser", "chromium"], { cwd: tmpdir(), stdio: "inherit" }).status === 0;

/** Opens a browser in an empty folder and records a moment of video. Returns what went wrong, if anything. */
export async function testBrowser(dir: string): Promise<string | undefined> {
  mkdirSync(join(dir, ".playwright"));
  const video = join(dir, "test.webm");
  try {
    for (const args of [["open", "--browser=chromium", "about:blank"], ["video-start", video], ["video-stop"]]) {
      const { ok, out } = await tool(dir, "doctor", args);
      if (!ok) return out;
    }
    return existsSync(video) ? undefined : "No video was recorded.";
  } finally {
    await tool(dir, "doctor", ["close"]);
  }
}

/** Runs in the browser tool, once per browser. Aborts requests that could change data unless `writes` is on, and logs API calls for the open case. */
const guard = (allowed: string[]) => `async page => {
  const allowed = ${JSON.stringify(allowed.map(pathPattern))}.map(p => new RegExp("^" + p + "(/|$)"));
  const pathOf = request => request.url().replace(/^[a-z]+:\\/\\/[^/]*/i, "").replace(/[?#].*/, "");
  const reads = ["GET", "HEAD", "OPTIONS"];
  const context = page.context();
  const state = context.aiQa = { writes: false, calls: [] };
  await context.route("**/*", route => {
    const request = route.request();
    return state.writes || reads.includes(request.method()) || allowed.some(p => p.test(pathOf(request))) ? route.fallback() : route.abort();
  });
  const log = (request, status, fromWorker) => {
    const load = request.resourceType() === "document" && !request.serviceWorker() && request.frame().parentFrame() === null;
    if (load || !reads.includes(request.method()) || ["xhr", "fetch", "eventsource"].includes(request.resourceType()))
      state.calls.push({ line: request.method() + " " + status + " " + pathOf(request), load, fromWorker, byWorker: Boolean(request.serviceWorker()) });
  };
  context.on("response", r => log(r.request(), r.status(), r.fromServiceWorker()));
  context.on("requestfailed", r => log(r, 0, false));
}`;

/** Opens a browser and logs in. The password goes neither to the agent nor on a command line. */
export async function openBrowser(s: Session) {
  const { project, env, role } = s;
  const credentials = getSecrets(project.name, env)[role];
  need(credentials, `No password stored. The developer runs: qa secret set ${project.name} ${env} ${role}`);
  await closeBrowser(s);
  // a .playwright folder keeps sessions of different workspaces apart
  mkdirSync(join(folder(s), ".playwright"), { recursive: true, mode: 0o700 });
  const config = join(secretsDir(), `.${sessionName(s)}.${process.pid}.json`);
  const step = async (what: string, ...args: string[]) => {
    const { ok, out } = await playwright(s, ...args);
    if (!ok) throw new UserError(`${what}\n${out.replaceAll(credentials.username, "<username>")}`);
  };
  try {
    writeFileSync(config, JSON.stringify({ outputDir: folder(s), secrets: { [PASSWORD]: credentials.password } }), { mode: 0o600 });
    await step("The browser did not open.", "open", "--browser=chromium", `--config=${config}`, project.environments[env]!.url);
    const { username, password, submit } = project.login;
    const field = (label: string) => `role=textbox[name=${JSON.stringify(label)} i]`;
    const labels = [field(username), field(password), `role=button[name=${JSON.stringify(submit)} i]`];
    // finds the form by its labels, or else by its password field, and marks what to use. Nothing is typed yet, so the message can safely say what is there
    await step("No login form was found.", "run-code", `async page => {
      const labels = ${JSON.stringify(labels)}.map(l => page.locator(l).first());
      const secret = page.locator("input[type=password]:visible").first();
      try { await labels[0].or(secret).first().waitFor({ timeout: ${LOGIN_TIMEOUT} }); } catch {}
      const mark = (target, name) => target.evaluate((e, name) => e.setAttribute("data-ai-qa", name), name);
      const names = ["username", "password", "submit"];
      if ((await Promise.all(labels.map(l => l.count()))).every(Boolean)) {
        for (let i = 0; i < 3; i++) await mark(labels[i], names[i]);
        return;
      }
      // only on the approved address: elsewhere the labels must match
      const found = new URL(page.url()).origin === ${JSON.stringify(new URL(project.environments[env]!.url).origin)} && await secret.count() && await secret.evaluate(password => {
        const visible = e => e.checkVisibility() && !e.disabled;
        const after = e => Boolean(password.compareDocumentPosition(e) & Node.DOCUMENT_POSITION_FOLLOWING);
        const root = password.form ?? document;
        const username = [...root.querySelectorAll("input")].filter(e => ["text", "email", "tel"].includes(e.type) && visible(e) && !after(e)).at(-1);
        const buttons = [...root.querySelectorAll("button, input[type=submit], [role=button]")].filter(e => visible(e) && after(e));
        const named = buttons.filter(e => /log ?in|sign ?in|continue|submit/i.test(e.innerText || e.value || e.getAttribute("aria-label") || ""));
        const submit = named.find(e => e.type === "submit") ?? named[0] ?? buttons.filter(e => e.type === "submit").at(-1);
        if (!username || !submit) return false;
        for (const [e, name] of [[username, "username"], [password, "password"], [submit, "submit"]]) e.setAttribute("data-ai-qa", name);
        return true;
      });
      if (found) return;
      const seen = (await page.locator("body").ariaSnapshot()).split("\\n").map(l => l.trim().replace(/^- /, "")).filter(l => /^(textbox|button|link|heading)/.test(l));
      throw new Error(page.url().replace(/[?#].*/, "") + " has:\\n" + (seen.slice(0, 20).join("\\n") || "nothing to fill in or click"));
    }`);
    await step("Login: the username could not be typed.", "fill", "[data-ai-qa=username]", "--", credentials.username);
    await step("Login: the password could not be typed.", "fill", "[data-ai-qa=password]", PASSWORD);
    await step("Login: the button could not be pressed.", "click", "[data-ai-qa=submit]");
    // a rejected login may reload the form, so look again once the page has loaded
    await step(`Login failed for ${role}: the password field is still shown.`, "run-code", `async page => {
      const field = page.locator("input[type=password]:visible, [data-ai-qa=password]").first();
      await field.waitFor({ state: "hidden", timeout: ${LOGIN_TIMEOUT} });
      await page.waitForLoadState("load");
      if (await field.isVisible()) throw new Error("The login form came back.");
    }`);
    await step("Write requests could not be blocked.", "run-code", guard(project.session_api ?? []));
  } catch (e) {
    await closeBrowser(s);
    throw e;
  } finally {
    rmSync(config, { force: true });
  }
}

/** Closes the browser and deletes its page snapshots, which can hold personal data. */
export async function closeBrowser(s: Session) {
  if (!existsSync(folder(s))) return;
  await playwright(s, "close");
  rmSync(folder(s), { recursive: true, force: true });
}

/** Closes every browser of a project, also if its project.yaml cannot be read. */
export async function closeAllBrowsers(project: string) {
  const dir = join(projectDir(project), ".browser");
  for (const session of existsSync(dir) ? readdirSync(dir) : []) await tool(join(dir, session), session, ["close"]);
  rmSync(dir, { recursive: true, force: true });
}

/** Closes the browser if the current page belongs to another site. */
async function stayInside(s: Session) {
  const { ok, out } = await playwright(s, "--raw", "eval", "() => location.href");
  if (!ok) return; // a dialog is open: only the dialog commands work, and the next command checks again
  const { protocol, origin } = new URL(JSON.parse(out));
  if (!/^https?:$/.test(protocol) || origin === new URL(s.project.environments[s.env]!.url).origin) return;
  await closeBrowser(s);
  throw new UserError(`The page left the app and opened ${origin}. The browser was closed: open it again.`);
}

function checkArgs(s: Session, command: string, args: string[]): string[] {
  const limits = Object.hasOwn(COMMANDS, command) ? COMMANDS[command] : undefined;
  need(limits, `Not allowed: ${command}. Use: open, close, ${Object.keys(COMMANDS).join(", ")}`);
  need(args.length >= limits[0] && args.length <= limits[1], `${command}: wrong number of arguments.`);
  need(!args.some(a => a.includes(PASSWORD)), `${PASSWORD} is reserved for the login.`);
  if (command === "goto") {
    const base = s.project.environments[s.env]!.url;
    need(URL.canParse(args[0]!, base) && new URL(args[0]!, base).origin === new URL(base).origin, `Only pages of ${new URL(base).origin} can be opened.`);
    return [new URL(args[0]!, base).href];
  }
  if (command === "upload") {
    const root = realpathSync(projectDir(s.project.name)) + sep;
    return args.map(a => {
      need(existsSync(a) && realpathSync(resolve(a)).startsWith(root), `Uploads must come from the project folder ${root}`);
      return realpathSync(resolve(a));
    });
  }
  return args;
}

/** Runs one allowed command and returns what the browser tool printed. */
export async function browse(s: Session, command: string, args: string[]): Promise<string> {
  const checked = checkArgs(s, command, args);
  need(existsSync(folder(s)), `No open browser. Run: qa browser ${s.project.name} ${s.env} ${s.role} open`);
  await stayInside(s);
  const { ok, out } = await playwright(s, command, "--", ...checked);
  await stayInside(s);
  if (!ok) throw new UserError(out);
  return out;
}

/** A name for an element that still works after the page changes, for example getByRole('button', { name: 'Save' }). */
export async function lastingName(s: Session, target: string): Promise<string> {
  if (!isReference(target)) return target;
  const { ok, out } = await playwright(s, "--raw", "generate-locator", target);
  return ok && out ? out : target;
}

export type Call = { line: string; load: boolean };

/** Runs our own code in the browser tool and returns its JSON result, or undefined if there is no open browser. */
async function run<T>(s: Session, code: string): Promise<T | undefined> {
  if (!existsSync(folder(s))) return undefined;
  const { ok, out } = await playwright(s, "--raw", "run-code", code);
  return ok && out ? JSON.parse(out) as T : undefined;
}

/** Starts a case on its page: a fresh call log, then video. Writes stay blocked unless the case has one. Returns when the video began. */
export async function startCase(s: Session, page: string, writes: boolean, video?: string): Promise<number> {
  if (!await run(s, "async page => Boolean(page.context().aiQa)")) await openBrowser(s);
  const began = Date.now();
  if (video) {
    const { ok, out } = await playwright(s, "video-start", video, `--size=${s.project.video_quality === "small" ? "960x540" : "1280x720"}`, `--fps=${FPS}`);
    need(ok, `The video did not start.\n${out}`);
    // shows in the video what is clicked and typed into
    await playwright(s, "video-show-actions", "--position=bottom", `--highlight-style=outline: 3px solid ${COLOURS.action}; outline-offset: 2px`);
  }
  await run(s, `async page => { Object.assign(page.context().aiQa, { writes: ${writes}, calls: [] }); return true; }`);
  await browse(s, "goto", [page]);
  return began;
}

/** API calls since the case started, in order. A worker that only passed a request on is not a mock. */
export async function caseCalls(s: Session): Promise<Call[] | undefined> {
  const calls = await run<(Call & { fromWorker: boolean; byWorker: boolean })[]>(s, `async page => {
    await page.waitForLoadState("networkidle", { timeout: 3000 }).catch(() => {});
    return page.context().aiQa?.calls ?? null;
  }`);
  const key = (line: string) => line.replace(/ \d+ /, " ");
  const passedOn = new Set(calls?.filter(c => c.byWorker).map(c => key(c.line)));
  return calls?.filter(c => !(c.fromWorker && passedOn.has(key(c.line))))
    .map(({ line, load, fromWorker }) => ({ line: fromWorker ? `${line} [service-worker]` : line, load }));
}

/** Blocks writes again, stops the video and returns the calls. Undefined if the browser is gone. */
export async function endCase(s: Session, video: boolean): Promise<string[] | undefined> {
  const calls = await caseCalls(s);
  await run(s, "async page => { page.context().aiQa.writes = false; return true; }");
  if (video && existsSync(folder(s))) { await playwright(s, "video-stop"); await playwright(s, "video-hide-actions"); }
  return calls?.filter(c => !c.load).map(c => c.line);
}

export type Reading = { text: string; element: string; page: string };

/** Reads what a person sees in one element. Hidden elements are refused. */
export async function readElement(s: Session, target: string): Promise<Reading> {
  need(target.trim(), "Say which element to read.");
  await stayInside(s);
  const { ok, out } = await playwright(s, "--raw", "eval", "--", `e => ({
    visible: e.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
    text: e.tagName === "SELECT" ? [...e.selectedOptions].map(o => o.text).join(", ") : /^(INPUT|TEXTAREA)$/.test(e.tagName) ? e.value : e.innerText,
    element: e.tagName.toLowerCase() + (e.getAttribute("aria-label") ? " " + JSON.stringify(e.getAttribute("aria-label")) : e.id ? "#" + e.id : ""),
    page: location.pathname
  })`, target);
  need(ok, `Cannot read that element. If the value is missing from the page, point at the list or area where it should be.\n${out}`);
  const { visible, text, element, page } = JSON.parse(out);
  need(visible, "That element is not visible.");
  return { text: text ?? "", element, page };
}

/** Lets the page finish loading, so a value is not called absent too early. */
export const settle = (s: Session) =>
  run(s, `async page => { await page.waitForLoadState("networkidle", { timeout: 5000 }).catch(() => {}); await page.waitForTimeout(500); return true; }`);

const screenshot = async (s: Session, path: string) => { if (existsSync(folder(s))) await playwright(s, "screenshot", `--filename=${path}`); };
/** What the browser shows now, for the live view. Not saved with the run. */
export async function livePicture(s: Session): Promise<Buffer | undefined> {
  const file = join(folder(s), "live.png");
  await screenshot(s, file);
  return existsSync(file) ? readFileSync(file) : undefined;
}
/** Frames the checked element in the video, in green or red. Only for the viewer: a problem here changes no result. Returns when it is visible. */
export async function showCheck(s: Session, target: string, matched: boolean): Promise<number> {
  await playwright(s, "eval", "--", "e => e.scrollIntoViewIfNeeded?.()", target);
  await playwright(s, "highlight", `--style=outline: 4px solid ${matched ? COLOURS.good : COLOURS.bad}; background: transparent`, "--", target);
  const visible = Date.now() + 200; // a frame later
  await new Promise(done => setTimeout(done, matched ? 800 : 2000));
  await playwright(s, "highlight", "--hide");
  return visible;
}
/** The password if the page showed it, for comparing only. Never store or print the result. */
export const withPassword = (s: Session, text: string) =>
  text.replaceAll(`<secret>${PASSWORD}</secret>`, () => getSecrets(s.project.name, s.env)[s.role]?.password ?? "");
