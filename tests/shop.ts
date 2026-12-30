import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";

const PAGE = (content: string) => `<!doctype html><meta charset="utf-8"><title>Shop</title><link rel="icon" href="data:,">${content}`;

// the form appears late, as in apps that build the page with scripts
const LOGIN = PAGE(`<label>Search <input></label><button>Go</button><form hidden><label>Email <input id="u"></label><label>Password <input id="p" type="password"></label><button type="button">Show password</button><button>Log in</button></form>
<script>setTimeout(() => { document.querySelector("form").hidden = false; }, 1500);
document.querySelector("form").onsubmit = async e => {
  e.preventDefault();
  const r = await fetch("/api/login", {method: "POST", body: JSON.stringify({u: u.value, p: p.value})});
  if (r.ok) location.href = "/orders";
};</script>`);

const ORDERS = PAGE(`<h1>Orders</h1><p>Total: <span data-testid="total"></span></p>
<label>Customer email <input id="email"></label><button id="add">Add order</button><button id="fake">Add without saving</button>
<button id="ask">Ask</button>
<a id="out" href="">Elsewhere</a> <a href="/orders" target="_blank">New tab</a><ul aria-label="Order list"></ul>
<script>
const list = document.querySelector("ul"), total = document.querySelector("[data-testid=total]");
const show = items => { list.innerHTML = ""; for (const i of items) list.append(Object.assign(document.createElement("li"), {textContent: i})); total.textContent = items.length; };
const load = async () => show(await (await fetch("/api/orders")).json());
add.onclick = async () => { await fetch("/api/orders", {method: "POST", body: email.value}).catch(() => {}); load(); };
fake.onclick = () => list.append(Object.assign(document.createElement("li"), {textContent: email.value}));
ask.onclick = () => confirm("Sure?");
out.href = location.href.replace("127.0.0.1", "localhost"); // same server, but another origin
load();
</script>`);

const WORKER = (answer: string) => `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(clients.claim()));
self.addEventListener("fetch", e => { if (e.request.url.endsWith("/api/orders")) e.respondWith(${answer}); });`;
const MOCK = `new Response('["mocked"]', {headers: {"content-type": "application/json"}})`;
const FORWARD = `fetch(new Request(e.request, {headers: {"x-worker": "1"}}))`;
const INSTALL = (script: string) => PAGE(`<h1>Installing</h1><script>navigator.serviceWorker.register("${script}").then(() => navigator.serviceWorker.ready).then(() => { document.querySelector("h1").textContent = "Worker ready"; })</script>`);

async function body(req: IncomingMessage) {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text;
}

/** A small app with a login, one list and one form. `/mocked` installs a service worker that answers instead of the server, `/forwarded` one that passes requests on. */
export async function startShop() {
  const orders: string[] = ["first@example.com"];
  let forwarded = false;
  const answer = async (req: IncomingMessage, res: ServerResponse) => {
    const signedIn = req.headers.cookie?.includes("sid=1");
    const send = (code: number, type: string, text: string, headers = {}) => res.writeHead(code, { "content-type": type, ...headers }).end(text);
    if (req.url === "/api/login") {
      const { u, p } = JSON.parse(await body(req));
      return u === "qa@example.com" && p === "s3cret-pass" ? send(200, "text/plain", "ok", { "set-cookie": "sid=1; Path=/; HttpOnly" }) : send(401, "text/plain", "no");
    }
    if (req.headers["x-worker"]) forwarded = true;
    if (req.url === "/mock.js") return send(200, "text/javascript", WORKER(MOCK));
    if (req.url === "/forward.js") return send(200, "text/javascript", WORKER(FORWARD));
    if (req.url === "/closed") return send(200, "text/html", PAGE("<h1>Closed today</h1><button>Contact us</button>"));
    if (!signedIn) return req.url === "/login" ? send(200, "text/html", LOGIN) : send(302, "text/plain", "", { location: "/login" });
    if (req.url === "/api/orders" && req.method === "POST") { orders.push(await body(req)); return send(201, "application/json", "{}"); }
    if (req.url === "/api/orders") return send(200, "application/json", JSON.stringify(orders));
    if (req.url === "/mocked") return send(200, "text/html", INSTALL("/mock.js"));
    if (req.url === "/forwarded") return send(200, "text/html", INSTALL("/forward.js"));
    return send(200, "text/html", ORDERS);
  };
  const server = createServer((req, res) => void answer(req, res)).listen(0, "127.0.0.1");
  await new Promise(done => server.once("listening", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, orders, forwarded: () => forwarded, close: () => { server.closeAllConnections(); server.close(); } };
}
