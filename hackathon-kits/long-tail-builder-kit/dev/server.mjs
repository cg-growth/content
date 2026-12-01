// Local dev server for the Long Tail Builder Kit. No dependencies (Node 18+).
//
//   node dev/server.mjs            -> http://localhost:5173
//
// Serves ./site and answers /api/cg/* the same way the hosted kit does:
//   - with COINGECKO_API_KEY (in .env or your shell): calls pro-api.coingecko.com with your key
//   - without a key: forwards to the hosted kit's proxy (KIT_PROXY_BASE), handy for UI work
// Only the routes declared in site/.herenow/proxy.json are allowed, so local matches hosted.

import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const SITE = path.join(ROOT, "site");
const PORT = Number(process.env.PORT || 5173);

// tiny .env loader (KEY=value lines)
const envFile = path.join(ROOT, ".env");
try {
  if (existsSync(envFile)) {
    for (const line of readFileSync(envFile, "utf8").split("\n")) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, "");
    }
  }
} catch { /* unreadable .env: fall back to the hosted proxy */ }

const KEY = process.env.COINGECKO_API_KEY || "";
const KIT_PROXY_BASE = (process.env.KIT_PROXY_BASE || "https://faint-thicket-5vqq.here.now").replace(/\/$/, "");

const proxy = JSON.parse(readFileSync(path.join(SITE, ".herenow/proxy.json"), "utf8")).proxies;
const routes = Object.entries(proxy).filter(([p]) => p.startsWith("/api/cg/") || p.startsWith("/api/cg-live/")).map(([p, cfg]) => ({
  prefix: p.endsWith("/*"),
  path: p.replace(/\/\*$/, ""),
  // the hosted wildcard routes go through the path-guard Worker; locally, with your own key, call Coingecko directly
  upstream: cfg.upstream.replace(/^https:\/\/[^/]+\.workers\.dev/, "https://pro-api.coingecko.com"),
}));

// same rule as deploy/path-guard: a wildcard remainder may not leave its prefix
// (no percent-encoding except commas, no backslashes, no empty / . / .. segments)
function safeRemainder(rest) {
  const p = rest.replace(/%2c/gi, ",");
  if (p.includes("%") || p.includes("\\")) return false;
  return p.split("/").slice(1).every((s) => s !== "" && s !== "." && s !== ".." && /^[A-Za-z0-9_\-.,]+$/.test(s));
}

function matchRoute(pathname) {
  for (const r of routes) {
    if (!r.prefix && pathname === r.path) return r.upstream;
    if (r.prefix && pathname.startsWith(r.path + "/")) {
      const rest = pathname.slice(r.path.length);
      return safeRemainder(rest) ? r.upstream + rest : null;
    }
  }
  return null;
}

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
  ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
  ".webp": "image/webp", ".md": "text/markdown; charset=utf-8", ".txt": "text/plain; charset=utf-8",
  ".ico": "image/x-icon", ".gif": "image/gif", ".mp4": "video/mp4",
};

async function serveStatic(res, pathname) {
  let file = path.join(SITE, decodeURIComponent(pathname));
  if (!(file === SITE || file.startsWith(SITE + path.sep)) || pathname.startsWith("/.herenow")) { res.writeHead(404).end("Not found"); return; }
  try {
    if ((await stat(file)).isDirectory()) file = path.join(file, "index.html");
    const body = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[path.extname(file)] || "application/octet-stream", "cache-control": "no-store" });
    res.end(body);
  } catch {
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found");
  }
}

async function serveApi(res, url) {
  const upstream = matchRoute(url.pathname);
  if (!upstream) {
    res.writeHead(404, { "content-type": "text/plain" }).end("Not found (route not in site/.herenow/proxy.json)");
    return;
  }
  const target = KEY ? upstream + url.search : KIT_PROXY_BASE + url.pathname + url.search;
  try {
    const r = await fetch(target, { headers: { accept: "application/json", ...(KEY ? { "x-cg-pro-api-key": KEY } : {}) } });
    res.writeHead(r.status, { "content-type": r.headers.get("content-type") || "application/json", "cache-control": "no-store" });
    res.end(Buffer.from(await r.arrayBuffer()));
  } catch (e) {
    res.writeHead(502, { "content-type": "application/json" }).end(JSON.stringify({ error: String(e.message || e) }));
  }
}

http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname.startsWith("/api/cg/") || url.pathname.startsWith("/api/cg-live/")) return serveApi(res, url);
  return serveStatic(res, url.pathname);
}).listen(PORT, "127.0.0.1", () => { // localhost only, so your key isn't reachable from your network
  console.log(`Long Tail Builder Kit on http://localhost:${PORT}`);
  console.log(KEY ? "API: using your COINGECKO_API_KEY" : `API: no key found, forwarding to ${KIT_PROXY_BASE}`);
});
