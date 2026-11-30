// Long Tail Builder Kit — Coingecko API client for the browser.
//
// The browser never holds a key. Every call goes to /api/cg/<path>, which is:
//   - on the hosted kit: a here.now proxy route that adds the key server-side (.herenow/proxy.json)
//   - locally: dev/server.mjs, which adds your key from .env (or forwards to the hosted proxy)
//
// Every call is announced on window as a "cg:call" event, so the X-ray call log can show
// what the page just requested (live, recorded or sample data).

const BASE = new URL("../api/cg", import.meta.url).pathname.replace(/\/$/, "");
const cache = new Map(); // per-tab memo so repeat views don't spend credits

function emit(detail) {
  window.dispatchEvent(new CustomEvent("cg:call", { detail }));
}

function qs(params = {}) {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return entries.length ? "?" + new URLSearchParams(entries).toString() : "";
}

/**
 * GET a Coingecko API path, e.g. cgGet("/onchain/networks/solana/tokens/<addr>/info").
 * @param {string} path  API path after /api/v3
 * @param {object} [params] query params
 * @param {object} [opts]
 * @param {string} [opts.xray]   X-ray element id this call powers (shown in the call log)
 * @param {any}    [opts.sample] fallback data used if the live call fails (marked "sample")
 * @param {boolean}[opts.fresh]  skip the per-tab memo
 */
export async function cgGet(path, params = {}, opts = {}) {
  const url = BASE + path + qs(params);
  const shown = path + qs(params);
  if (!opts.fresh && cache.has(url)) {
    emit({ method: "GET", path: shown, status: 200, ms: 0, source: "cache", xray: opts.xray });
    return cache.get(url);
  }
  const t0 = performance.now();
  try {
    const res = await fetch(url, { headers: { accept: "application/json" } });
    const ms = Math.round(performance.now() - t0);
    if (!res.ok) {
      emit({ method: "GET", path: shown, status: res.status, ms, source: "live", xray: opts.xray, error: true });
      throw new CgError(res.status, await safeText(res));
    }
    const data = await res.json();
    cache.set(url, data);
    emit({ method: "GET", path: shown, status: res.status, ms, source: "live", xray: opts.xray });
    return data;
  } catch (err) {
    if (opts.sample !== undefined) {
      emit({ method: "GET", path: shown, status: 200, ms: 0, source: "sample", xray: opts.xray });
      return typeof opts.sample === "function" ? opts.sample() : opts.sample;
    }
    throw err;
  }
}

/** Load bundled JSON (recordings, samples) from the site, e.g. loadJSON("./data/run.json"). */
export async function loadJSON(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Couldn't load ${url} (${res.status})`);
  return res.json();
}

/**
 * Replay a recorded call into the call log (for the recorded agent / trading demos).
 * @param {{method?:string,path:string,status?:number,ms?:number,xray?:string}} call
 */
export function replayCall(call) {
  emit({ method: call.method || "GET", path: call.path, status: call.status ?? 200, ms: call.ms ?? 0, source: "recorded", xray: call.xray });
}

export class CgError extends Error {
  constructor(status, body) {
    super(`Coingecko API ${status}${status === 429 ? " (rate limited, try again in a minute)" : ""}`);
    this.status = status;
    this.body = body;
  }
}

async function safeText(res) {
  try { return await res.text(); } catch { return ""; }
}

// ---------- small formatting helpers shared by recipes ----------

export function usd(n, { compact = false, digits } = {}) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  const v = Number(n);
  if (compact && Math.abs(v) >= 1000) {
    return "$" + Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 2 }).format(v);
  }
  const d = digits ?? (Math.abs(v) >= 1 ? 2 : Math.abs(v) >= 0.01 ? 4 : 8);
  return "$" + v.toLocaleString("en-US", { minimumFractionDigits: Math.min(d, 2), maximumFractionDigits: d });
}

export function pct(n, digits = 2) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  const v = Number(n);
  return (v > 0 ? "+" : "") + v.toFixed(digits) + "%";
}

export function num(n, { compact = true } = {}) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  return Intl.NumberFormat("en-US", compact ? { notation: "compact", maximumFractionDigits: 2 } : {}).format(Number(n));
}

export function shortAddr(a = "") {
  return a.length > 12 ? `${a.slice(0, 4)}…${a.slice(-4)}` : a;
}

export function esc(s = "") {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
