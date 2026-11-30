#!/usr/bin/env node
// Records one run of the trading screener for the hosted demo.
//
//   node record/trading-screener.mjs
//
// Calls the kit's hosted proxy (no key needed on your machine), runs the same pipeline as the live
// runner, and saves every call (path, params, trimmed response, duration) to
// site/recipes/trading-screener/data/run.json. The page replays that file step by step and
// re-scores it in the browser. About 50 calls per run (4 tokenized stocks and 4 tokens); the proxy
// allows 300 per hour per IP.
//
// In a sandboxed shell, Node's fetch ignores the proxy settings unless you run:
//   NODE_USE_ENV_PROXY=1 node record/trading-screener.mjs
//
// Override the proxy with KIT_PROXY_BASE=https://<your-site>/api/cg if you host your own copy.

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPipeline } from "../site/recipes/trading-screener/pipeline.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const RECIPE = path.join(HERE, "../site/recipes/trading-screener");
const BASE = (process.env.KIT_PROXY_BASE || "https://faint-thicket-5vqq.here.now/api/cg").replace(/\/$/, "");
const cfg = JSON.parse(readFileSync(path.join(RECIPE, "config.json"), "utf8"));

const calls = [];
const indexOf = new WeakMap(); // response object -> call index

function qs(params = {}) {
  const e = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return e.length ? "?" + new URLSearchParams(e.map(([k, v]) => [k, String(v)])).toString() : "";
}

async function get(apiPath, params = {}, meta = {}) {
  const shown = apiPath + qs(params);
  const t0 = performance.now();
  const res = await fetch(BASE + shown, { headers: { accept: "application/json" } });
  const ms = Math.round(performance.now() - t0);
  const call = { i: calls.length, step: meta.step, xray: meta.xray, token: meta.token || null, method: "GET", path: shown, status: res.status, ms };
  calls.push(call);
  process.stdout.write(`${String(call.i).padStart(2)} ${res.status} ${String(ms).padStart(5)}ms ${shown}\n`);
  if (!res.ok) {
    call.error = (await res.text()).slice(0, 200);
    throw new Error(`HTTP ${res.status} for ${shown}`);
  }
  const data = await res.json();
  call.response = trim(apiPath, data);
  indexOf.set(data, call.i);
  return data;
}

// ---- trimming: keep the response shape, drop fields the recipe doesn't read ----
const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o && k in o).map((k) => [k, o[k]]));

const trimPool = (x) => ({
  id: x.id,
  type: x.type,
  attributes: pick(x.attributes, ["name", "address", "base_token_price_usd", "fdv_usd", "market_cap_usd", "reserve_in_usd", "pool_created_at", "price_change_percentage", "transactions", "volume_usd"]),
  relationships: { base_token: x.relationships?.base_token, dex: x.relationships?.dex },
});

function trim(p, d) {
  if (p.startsWith("/rwas/issuers/")) {
    // 800+ tokens: keep the Solana ones' ids, names and mints (cut down to the screened shortlist after the run)
    return { id: d.id, name: d.name, market_cap: d.market_cap, volume_24h: d.volume_24h, updated_at: d.updated_at, tokens: (d.tokens || []).filter((t) => t.platforms?.solana).map((t) => ({ id: t.id, symbol: t.symbol, name: t.name, platforms: { solana: t.platforms.solana } })) };
  }
  if (p === "/coins/markets") {
    return d.map((x) => pick(x, ["id", "symbol", "name", "current_price", "total_volume", "price_change_percentage_24h"]));
  }
  if (p.includes("/tokens/multi/")) {
    return {
      data: d.data.map((x) => ({ id: x.id, type: x.type, attributes: pick(x.attributes, ["address", "name", "symbol", "coingecko_coin_id", "price_usd", "total_reserve_in_usd", "volume_usd", "market_cap_usd", "image_url"]), relationships: { top_pools: x.relationships?.top_pools } })),
      included: (d.included || []).map(trimPool),
    };
  }
  if (p.endsWith("/megafilter")) {
    return {
      data: d.data.map((x) => ({
        id: x.id,
        attributes: pick(x.attributes, ["name", "address", "base_token_price_usd", "fdv_usd", "market_cap_usd", "reserve_in_usd", "pool_created_at", "price_change_percentage", "transactions", "volume_usd"]),
        relationships: { base_token: x.relationships?.base_token, dex: x.relationships?.dex },
      })),
      included: (d.included || []).map((x) => ({ id: x.id, attributes: pick(x.attributes, ["address", "name", "symbol", "coingecko_coin_id", "image_url"]) })),
    };
  }
  if (p.endsWith("/info")) {
    return { data: { id: d.data.id, attributes: pick(d.data.attributes, ["address", "name", "symbol", "coingecko_coin_id", "gt_score", "gt_score_details", "gt_verified", "categories", "holders", "mint_authority", "freeze_authority", "is_honeypot", "developer_holding_percentage", "launchpad_details"]) } };
  }
  if (p.endsWith("/top_holders")) {
    const a = d.data.attributes;
    return { data: { id: d.data.id, attributes: { last_updated_at: a.last_updated_at, holders: a.holders.map((h) => pick(h, ["rank", "address", "label", "percentage", "value"])) } } };
  }
  if (p.endsWith("/top_traders")) {
    return { data: { id: d.data.id, attributes: { traders: d.data.attributes.traders.map((t) => pick(t, ["address", "realized_pnl_usd", "unrealized_pnl_usd", "token_balance", "total_buy_count", "total_sell_count", "total_buy_usd", "total_sell_usd"])) } } };
  }
  if (p.endsWith("/pnl")) {
    const a = d.data.attributes;
    return {
      data: {
        id: d.data.id,
        attributes: {
          ...pick(a, ["wallet_address", "total_realized_pnl_usd", "total_unrealized_pnl_usd", "total_tokens"]),
          token_stats: (a.token_stats || []).map((s) => pick(s, ["address", "symbol", "realized_pnl_usd", "unrealized_pnl_usd", "total_buy_count", "total_sell_count", "total_buy_usd", "total_sell_usd"])),
        },
      },
    };
  }
  return d;
}

// ---- logos: bundled as data URIs (the artifact can't hotlink images), keyed by token address ----
async function logoFor(url) {
  if (!url || !/^https:\/\//.test(url)) return null;
  try {
    const res = await fetch(url.replace("/large/", "/small/"));
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") || "").split(";")[0];
    if (!/^image\/(png|jpeg|webp|gif)$/.test(type)) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 40_000) return null; // keep run.json small; the page falls back to initials
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch { return null; }
}

const started = new Date();
const { megafilter, stock_screen, inputs } = await runPipeline(get, cfg);

const callOf = (resp) => (resp ? indexOf.get(resp) : null);
const screenCall = calls[callOf(megafilter)];
const multiCall = stock_screen.multi ? calls[callOf(stock_screen.multi)] : null;

// Cut the issuer's token list down to the shortlist the markets call ranked, so run.json stays small.
if (stock_screen.issuer) {
  const keep = new Set(stock_screen.ranked.map((r) => r.mint));
  const issuerCall = calls[callOf(stock_screen.issuer)];
  issuerCall.response.tokens = issuerCall.response.tokens.filter((t) => keep.has(t.platforms.solana));
}
if (stock_screen.markets) {
  const keep = new Set(stock_screen.ranked.map((r) => r.coin_id));
  const marketsCall = calls[callOf(stock_screen.markets)];
  marketsCall.response = marketsCall.response.filter((m) => keep.has(m.id));
}

// Logos: every token in the megafilter page, and the ten busiest stocks. Image URLs aren't needed once bundled.
const logos = {};
const wanted = [
  ...(screenCall.response.included || []),
  ...(multiCall ? multiCall.response.data.slice().sort((x, y) => Number(y.attributes.volume_usd?.h24 || 0) - Number(x.attributes.volume_usd?.h24 || 0)).slice(0, 10) : []),
];
for (const inc of wanted) {
  const a = inc.attributes || {};
  const uri = await logoFor(a.image_url);
  if (uri && a.address) logos[a.address] = uri;
}
for (const inc of screenCall.response.included) delete inc.attributes.image_url;
if (multiCall) for (const t of multiCall.response.data) delete t.attributes.image_url;
console.log(`Bundled ${Object.keys(logos).length} logos`);

const run = {
  recorded_at: started.toISOString(),
  source: "Coingecko API via the kit's hosted proxy",
  note: "Recorded run of the trading screener recipe. Scores and decisions are the recipe's own, not Coingecko API fields. Not financial advice.",
  config: cfg,
  screen_call: callOf(megafilter),
  stock_screen: {
    issuer: callOf(stock_screen.issuer),
    markets: callOf(stock_screen.markets),
    multi: callOf(stock_screen.multi),
  },
  logos,
  candidates: inputs.map((x) => ({
    candidate: x.candidate,
    calls: {
      info: indexOf.get(x.info),
      holders: indexOf.get(x.holders),
      traders: x.traders ? indexOf.get(x.traders) : null,
      pnls: Object.fromEntries(Object.entries(x.pnls).map(([w, r]) => [w, indexOf.get(r)])),
    },
  })),
  calls,
};

mkdirSync(path.join(RECIPE, "data"), { recursive: true });
const out = path.join(RECIPE, "data/run.json");
writeFileSync(out, JSON.stringify(run));
console.log(`\nSaved ${calls.length} calls, ${inputs.length} candidates -> ${path.relative(process.cwd(), out)} (${(JSON.stringify(run).length / 1024).toFixed(0)} KB)`);
