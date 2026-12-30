import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { browse, closeBrowser, openBrowser, type Session } from "../src/browser.ts";
import { openDb } from "../src/db.ts";
import { projectDir, secretsDir } from "../src/paths.ts";
import { addProject, approveSettings, loadProject } from "../src/projects.ts";
import { setSecret } from "../src/secrets.ts";
import { startShop } from "./shop.ts";

const tmp = mkdtempSync(join(tmpdir(), "ai-qa-browser-"));
process.env.AI_QA_HOME = join(tmp, "home");
process.env.AI_QA_CONFIG = join(tmp, "config");
let shop: Awaited<ReturnType<typeof startShop>>;
let s: Session;

before(async () => {
  shop = await startShop();
  const db = openDb();
  addProject(db, "shop", "uat", shop.url, ["admin", "wrong"]);
  approveSettings(db, loadProject("shop"), "uat");
  db.close();
  setSecret("shop", "uat", "admin", "qa@example.com", "s3cret-pass");
  setSecret("shop", "uat", "wrong", "qa@example.com", "not-the-pass");
  s = { project: loadProject("shop"), env: "uat", role: "admin" };
});
after(async () => {
  await closeBrowser(s);
  shop.close();
  rmSync(tmp, { recursive: true, force: true });
});
const button = (name: string) => `role=button[name="${name}"]`;
const email = 'role=textbox[name="Customer email"]';

test("browser: logs in, hides the password and leaves no copy of it", async () => {
  await assert.rejects(browse(s, "snapshot", []), /No open browser/);
  await openBrowser(s);
  assert.match(await browse(s, "snapshot", []), /heading "Orders"/);
  await browse(s, "fill", [email, "s3cret-pass"]);
  assert.doesNotMatch(await browse(s, "snapshot", []), /s3cret-pass/);
  assert.deepEqual(readdirSync(secretsDir()), ["shop.uat.json"]);
  const folder = join(projectDir("shop"), ".browser");
  for (const f of readdirSync(folder, { recursive: true, withFileTypes: true }).filter(f => f.isFile()))
    assert.doesNotMatch(readFileSync(join(f.parentPath, f.name), "utf8"), /s3cret-pass/, f.name);
});

test("browser: blocks writes in every tab, also through a service worker", async () => {
  const count = shop.orders.length;
  await browse(s, "click", [button("Add order")]);
  await browse(s, "reload", []);
  await browse(s, "click", [button("Add order")]);
  await browse(s, "click", ['role=link[name="New tab"]']);
  await browse(s, "tab-select", ["1"]);
  await browse(s, "click", [button("Add order")]);
  await browse(s, "goto", ["/forwarded"]);
  for (let i = 0; i < 20 && !(await browse(s, "snapshot", [])).includes("Worker ready"); i++);
  await browse(s, "goto", ["/orders"]);
  await browse(s, "click", [button("Add order")]);
  assert.equal(shop.forwarded(), true, "the service worker must have been active");
  assert.equal(shop.orders.length, count);
});

test("browser: only listed commands, own pages and project files", async () => {
  for (const command of ["run-code", "eval", "route", "unroute", "cookie-list", "state-save", "open-x", "constructor"])
    await assert.rejects(browse(s, command, ["x"]), /Not allowed/, command);
  await assert.rejects(browse(s, "goto", ["https://example.com/"]), /Only pages of/);
  await assert.rejects(browse(s, "goto", ["//example.com/"]), /Only pages of/);
  await assert.rejects(browse(s, "fill", [email, "AI_QA_PASSWORD"]), /reserved/);
  await assert.rejects(browse(s, "upload", [join(secretsDir(), "shop.uat.json")]), /project folder/);
  symlinkSync(join(secretsDir(), "shop.uat.json"), join(projectDir("shop"), "drafts/link"));
  await assert.rejects(browse(s, "upload", [join(projectDir("shop"), "drafts/link")]), /project folder/);
  // text that looks like an option stays text
  await browse(s, "fill", [email, "-s=other"]);
  assert.match(await browse(s, "snapshot", []), /-s=other/);
});

test("browser: a dialog can be answered, and leaving the app closes the browser", async () => {
  await browse(s, "click", [button("Ask")]);
  await browse(s, "dialog-accept", []);
  assert.match(await browse(s, "snapshot", []), /heading "Orders"/);
  await assert.rejects(browse(s, "click", ['role=link[name="Elsewhere"]']), /left the app/);
  await assert.rejects(browse(s, "snapshot", []), /No open browser/);
});

test("browser: finds the login form without the right labels", async () => {
  const other = { ...s, project: { ...s.project, login: { username: "User ID", password: "PIN", submit: "Enter" } } };
  await openBrowser(other);
  assert.match(await browse(other, "snapshot", []), /Orders/);
  await closeBrowser(other);
});

test("browser: a page without a login form says what is there", async () => {
  const closed = { ...s, project: { ...s.project, environments: { uat: { url: `${shop.url}/closed` } } } };
  await assert.rejects(openBrowser(closed), (e: Error) => /No login form[\s\S]*heading "Closed today"[\s\S]*button "Contact us"/.test(e.message) && !e.message.includes("qa@example.com"));
});

test("browser: a wrong password is a failed login", async () => {
  const wrong = { ...s, role: "wrong" };
  await assert.rejects(openBrowser(wrong), (e: Error) => /Login failed for wrong/.test(e.message) && !e.message.includes("not-the-pass"));
  assert.equal(existsSync(join(projectDir("shop"), ".browser/shop_uat_wrong")), false);
});

test("browser: command line, with a token refresh allowed", async () => {
  const file = join(projectDir("shop"), "project.yaml");
  writeFileSync(file, readFileSync(file, "utf8") + "session_api: [/api/orders]\n");
  const qa = (...args: string[]) => new Promise<string>(done =>
    execFile(process.execPath, [join(import.meta.dirname, "../src/cli.ts"), "browser", "shop", "uat", "admin", ...args], (_, out, err) => done(out + err)));
  const count = shop.orders.length;
  assert.match(await qa("open"), /not approved, or they changed/);
  const db = openDb();
  approveSettings(db, loadProject("shop"), "uat");
  db.close();
  assert.match(await qa("open"), /Logged in as admin/);
  await qa("click", button("Add order"));
  assert.equal(shop.orders.length, count + 1);
  assert.match(await qa("eval", "x"), /Not allowed/);
  assert.match(await qa("calls"), /^POST 201 \/api\/orders$/m);
  assert.match(await qa("close"), /Closed/);
  assert.match(await qa("calls"), /No open browser/);
});
