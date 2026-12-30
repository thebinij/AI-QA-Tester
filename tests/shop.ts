import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

const PAGE = (body: string) => `<!doctype html><meta charset="utf-8"><title>Shop</title><link rel="icon" href="data:,">${body}`;

const LOGIN = PAGE(`<form><label>Email <input id="u"></label><label>Password <input id="p" type="password"></label><button>Log in</button></form>
<script>document.querySelector("form").onsubmit = async e => {
  e.preventDefault();
  const r = await fetch("/api/login", {method: "POST", body: JSON.stringify({u: u.value, p: p.value})});
  if (r.ok) location.href = "/orders";
};</script>`);

const ORDERS = PAGE(`<h1>Orders</h1><p>Total: <span data-testid="total"></span></p>
<label>Customer email <input id="email"></label><button id="add">Add order</button><button id="fake">Add without saving</button>
<a href="https://example.com/">Elsewhere</a><ul aria-label="Order list"></ul>
<script>
const list = document.querySelector("ul"), total = document.querySelector("[data-testid=total]");
const show = items => { list.innerHTML = ""; for (const i of items) list.append(Object.assign(document.createElement("li"), {textContent: i})); total.textContent = items.length; };
const load = async () => show(await (await fetch("/api/orders")).json());
add.onclick = async () => { await fetch("/api/orders", {method: "POST", body: email.value}).catch(() => {}); load(); };
fake.onclick = () => list.append(Object.assign(document.createElement("li"), {textContent: email.value}));
load();
</script>`);

const WORKER = `self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(clients.claim()));
self.addEventListener("fetch", e => { if (e.request.url.endsWith("/api/orders")) e.respondWith(new Response('["mocked"]', {headers: {"content-type": "application/json"}})); });`;

async function body(req: IncomingMessage) {
  let text = "";
  for await (const chunk of req) text += chunk;
  return text;
}

/** A small app with a login, one list and one form. `/mocked` installs a service worker that answers instead of the server. */
export async function startShop() {
  const orders: string[] = ["first@example.com"];
  const server = createServer(async (req, res) => {
    const signedIn = req.headers.cookie?.includes("sid=1");
    const send = (code: number, type: string, text: string, headers = {}) => res.writeHead(code, { "content-type": type, ...headers }).end(text);
    if (req.url === "/api/login") {
      const { u, p } = JSON.parse(await body(req));
      return u === "qa@example.com" && p === "s3cret-pass" ? send(200, "text/plain", "ok", { "set-cookie": "sid=1; Path=/; HttpOnly" }) : send(401, "text/plain", "no");
    }
    if (req.url === "/sw.js") return send(200, "text/javascript", WORKER);
    if (!signedIn) return req.url === "/login" ? send(200, "text/html", LOGIN) : send(302, "text/plain", "", { location: "/login" });
    if (req.url === "/api/orders" && req.method === "POST") { orders.push(await body(req)); return send(201, "application/json", "{}"); }
    if (req.url === "/api/orders") return send(200, "application/json", JSON.stringify(orders));
    if (req.url === "/mocked") return send(200, "text/html", PAGE(`<h1>Mocked</h1><script>navigator.serviceWorker.register("/sw.js")</script>`));
    return send(200, "text/html", ORDERS);
  }).listen(0, "127.0.0.1");
  await new Promise(done => server.once("listening", done));
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, orders, close: () => { server.closeAllConnections(); server.close(); } };
}
