// Saves the bundled fallback data and logos for the recipe.
//
//   node site/recipes/rwa-analytics/data/build-sample.mjs           reuse calls already saved, fetch the rest
//   node site/recipes/rwa-analytics/data/build-sample.mjs --fresh   fetch everything again
//   node site/recipes/rwa-analytics/data/build-sample.mjs --refresh=markets,tickers,issuer,pools,trades
//                                                                   refetch just those calls (and re-embed their logos)
//
// Writes:
//   data/sample/common.json     calls that don't depend on the picked asset (categories, gold history, issuers)
//   data/sample/<asset>.json    every call the page makes for one asset, including each of its Solana tokens
//   data/logos.json             token and exchange logos (data URIs) picked from site/assets/wall.json
//   data/logos-tables.json      logos the tables need in the review artifact: coins, Solana mints (pool tokens),
//                               markets (CEX and DEX) and issuers, downloaded from the Coingecko image CDN,
//                               shrunk to 44px WebP and stored once in "imgs" (the other maps hold indexes).
//                               The page loads it only when it falls back to saved data.
//
// The page only fetches these when a live call fails (for example inside the review artifact, where the
// API proxy isn't reachable), so live visitors never download them. Calls go through the kit's hosted
// proxy (no key needed). Set KIT_PROXY_BASE to use another one. Behind an HTTP proxy, run with
// NODE_USE_ENV_PROXY=1 so Node's fetch uses it (hosts: the proxy, coin-images.coingecko.com,
// assets.geckoterminal.com). Logo embedding needs python3 with Pillow.
//
// Image URLs are read from the raw responses and not kept in the samples: the page uses the embedded
// logos when it runs on saved data, and the live URLs from the API when it runs on live data.

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ASSETS, C, callKey, SAMPLE_COMMON, quoteIds } from "../calls.js";

const BASE = (process.env.KIT_PROXY_BASE || "https://faint-thicket-5vqq.here.now").replace(/\/$/, "") + "/api/cg";
const DIR = fileURLToPath(new URL("./", import.meta.url));
const FRESH = process.argv.includes("--fresh");
const REFRESH = new Set((process.argv.find((a) => a.startsWith("--refresh=")) || "").slice(10).split(",").filter(Boolean));
const manifest = []; // { kind, key, url } for every logo found in the responses fetched in this run
const files = {};
const have = {};

// reuse what earlier runs saved (also the old single-file data/sample.json)
if (!FRESH) {
  for (const f of ["sample.json", ...[SAMPLE_COMMON, ...ASSETS.map((a) => a.id)].map((n) => `sample/${n}.json`)]) {
    try { Object.assign(have, JSON.parse(await readFile(DIR + f, "utf8")).calls); } catch { /* not there yet */ }
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function fetchJSON(key) {
  for (let i = 0; i < 6; i++) {
    const res = await fetch(BASE + key, { headers: { accept: "application/json" } });
    if (res.status === 429) { console.log("rate limited, waiting 65s:", key); await sleep(65000); continue; }
    if (!res.ok) throw new Error(`${res.status} on ${key}`);
    return res.json();
  }
  throw new Error(`still rate limited on ${key}`);
}

async function save(file, [path, params], trim = (x) => x, { kind = "", harvest = () => {} } = {}) {
  const key = callKey(path, params);
  let data = have[key];
  if (data === undefined || (kind && REFRESH.has(kind))) {
    const full = await fetchJSON(key);
    harvest(full);
    data = trim(full);
    have[key] = data;
    console.log("fetched", key.slice(0, 150));
  }
  (files[file] ||= {})[key] = data;
  return data;
}

const pick = (o, keys) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]));
const round = (n, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

const T = {
  categories: (d) => d.filter((c) => ["tokenized-gold", "tokenized-stock", "stablecoins", "tokenized-treasuries", "real-world-assets-rwa"].includes(c.id))
    .map((c) => pick(c, ["id", "name", "market_cap", "volume_24h"])),
  rwa: (d) => ({
    ...pick(d, ["id", "symbol", "name", "asset_type"]),
    tokenized_market_data: pick(d.tokenized_market_data, ["current_price", "market_cap", "total_volume", "price_change_percentage_24h", "market_cap_change_percentage_24h"]),
    tokens: (d.tokens || []).map((t) => pick(t, ["id", "symbol", "name", "platforms", "issuer_details"])),
  }),
  markets: (d) => d.map((m) => pick(m, ["id", "symbol", "market_cap", "current_price", "total_volume"])),
  quoteMarkets: (d) => d.map((m) => pick(m, ["id", "symbol"])),
  chart: (d) => ({
    tokenized_prices: (d.tokenized_prices || []).map(([t, v]) => [t, round(v, 4)]),
    tokenized_market_caps: (d.tokenized_market_caps || []).map(([t, v]) => [t, Math.round(v)]),
  }),
  tickers: (d) => ({
    tickers: (d.tickers || []).map((t) => ({
      ...pick(t, ["base", "target", "coin_id", "target_coin_id", "bid_ask_spread_percentage", "is_stale", "is_anomaly"]),
      market: { name: t.market?.name },
      converted_last: { usd: t.converted_last?.usd },
      converted_volume: { usd: t.converted_volume?.usd },
    })),
  }),
  pools: (d) => ({
    data: (d.data || []).map((p) => ({
      id: p.id,
      attributes: pick(p.attributes, ["name", "address", "reserve_in_usd", "volume_usd", "transactions", "price_change_percentage"]),
      relationships: pick(p.relationships, ["base_token", "quote_token", "dex"]),
    })),
    // dex names, and token symbols (the logos come from logos.json in this build)
    included: (d.included || []).map((x) => ({ id: x.id, type: x.type, attributes: x.type === "dex" ? { name: x.attributes?.name } : pick(x.attributes, ["address", "symbol", "name"]) })),
  }),
  info: (d) => ({ data: { attributes: pick(d.data?.attributes, ["name", "symbol", "address", "gt_score", "holders", "mint_authority", "freeze_authority"]) } }),
  trades: (d) => ({
    // 40 newest trades; long decimals shortened. The live feed replays these when the proxy isn't reachable.
    data: (d.data || []).slice(0, 40).map((x) => {
      const a = pick(x.attributes, ["kind", "block_timestamp", "volume_in_usd", "from_token_address", "to_token_address", "from_token_amount", "to_token_amount", "pool_dex", "tx_hash"]);
      for (const k of ["volume_in_usd", "from_token_amount", "to_token_amount"]) if (a[k] != null) a[k] = String(Number(Number(a[k]).toPrecision(8)));
      return { id: x.id, attributes: a };
    }),
  }),
  hourly: (d) => ({ prices: (d.prices || []).map(([t, p]) => [t, round(p)]) }),
  issuer: (d) => ({
    ...pick(d, ["id", "name", "market_cap", "market_cap_change_24h", "volume_24h"]),
    // the ranking only counts tokens and Solana mints, so keep just that
    tokens: (d.tokens || []).map((t) => (t.platforms?.solana ? { platforms: { solana: t.platforms.solana } } : {})),
  }),
};

// ---------- calls that don't depend on the asset ----------
const G = SAMPLE_COMMON;
await save(G, C.categories(), T.categories);
await save(G, C.rwa("gold"), T.rwa);
await save(G, C.rwaChart("gold"), T.chart);
const issuers = await save(G, C.issuers());
const hIssuer = (d) => { const u = d.image?.small || d.image?.thumb; if (u) manifest.push({ kind: "issuers", key: d.id, url: u }); };
for (const it of issuers) await save(G, C.issuer(it.id), T.issuer, { kind: "issuer", harvest: hIssuer });

// ---------- every asset in the picker, with each of its Solana tokens ----------
const symbols = new Set();
for (const a of ASSETS) {
  const rwa = await save(a.id, C.rwa(a.id), T.rwa);
  const ids = rwa.tokens.map((t) => t.id);
  const solMints = new Set(rwa.tokens.map((t) => t.platforms?.solana?.toUpperCase()).filter(Boolean));
  const hCoins = (d) => d.forEach((m) => m.image && manifest.push({ kind: "coins", key: m.id, url: m.image }));
  if (ids.length) await save(a.id, C.tokenMarkets(ids), T.markets, { kind: "markets", harvest: hCoins });
  await save(a.id, C.rwaChart(a.id), T.chart);
  // venue logos: the 40 busiest markets and every Solana one (the table shows 12, "show all" up to 100)
  const hTickers = (d) => {
    const rows = (d.tickers || []).map((t) => ({ t, v: t.converted_volume?.usd || 0, sol: solMints.has(t.base.toUpperCase()) || solMints.has(t.target.toUpperCase()) }));
    rows.sort((x, y) => y.v - x.v);
    rows.forEach((r, i) => { if ((i < 40 || r.sol) && r.t.market?.logo) manifest.push({ kind: "markets", key: r.t.market.name, url: r.t.market.logo }); });
  };
  const tk = await save(a.id, C.tickers(a.id), T.tickers, { kind: "tickers", harvest: hTickers });
  const qids = quoteIds(tk.tickers, ids);
  if (qids.length) await save(a.id, C.quoteMarkets(qids), T.quoteMarkets, { kind: "markets", harvest: hCoins });
  for (const t of rwa.tokens) {
    symbols.add((t.symbol || "").toUpperCase());
    const addr = t.platforms?.solana;
    if (!addr) continue;
    // pool token logos: only the 8 pools the table shows (largest liquidity first)
    const hPools = (d) => {
      const inc = Object.fromEntries((d.included || []).map((x) => [x.id, x]));
      [...(d.data || [])].sort((x, y) => Number(y.attributes.reserve_in_usd) - Number(x.attributes.reserve_in_usd)).slice(0, 8).forEach((p) => {
        for (const side of ["base_token", "quote_token"]) {
          const tk = inc[p.relationships?.[side]?.data?.id]?.attributes;
          if (tk?.image_url) manifest.push({ kind: "mints", key: tk.address, url: tk.image_url });
        }
      });
    };
    await save(a.id, C.solPools(addr), T.pools, { kind: "pools", harvest: hPools });
    await save(a.id, C.solInfo(addr), T.info);
    await save(a.id, C.solTrades(addr), T.trades, { kind: "trades" });
    await save(a.id, C.hourly(t.id), T.hourly);
  }
}

// DEXs that don't appear as a market in /rwas/{id}/tickers and have no image in the pool data: Coingecko has no
// DEX logo endpoint on the routes this recipe uses, so use the DEX's own token as its brand mark (build-time only).
const DEX_BRAND = { "Pump.fun": "pump-fun", PumpSwap: "pump-fun" };
{
  const d = await fetchJSON(callKey("/coins/markets", { vs_currency: "usd", ids: "pump-fun" }));
  for (const [name, id] of Object.entries(DEX_BRAND)) { const m = d.find((x) => x.id === id); if (m?.image) manifest.push({ kind: "markets", key: name, url: m.image }); }
}

await mkdir(DIR + "sample", { recursive: true });
const saved_at = new Date().toISOString();
for (const [name, calls] of Object.entries(files)) {
  const body = JSON.stringify({ saved_at, note: "Trimmed Coingecko API responses, keyed by call. Used only when a live call fails. Rebuild with data/build-sample.mjs.", calls });
  await writeFile(`${DIR}sample/${name}.json`, body + "\n");
  console.log(`wrote sample/${name}.json (${Math.round(body.length / 1024)} KB, ${Object.keys(calls).length} calls)`);
}

// ---------- logos: only the ones this recipe can show ----------
const wall = JSON.parse(await readFile(fileURLToPath(new URL("../../../assets/wall.json", import.meta.url)), "utf8"));
const tokens = {}, exchanges = {};
for (const g of wall.groups) {
  for (const i of g.items) {
    if (g.id === "exchanges" && i.n && !exchanges[i.n.trim()]) exchanges[i.n.trim()] = i.img;
    else if (i.s && symbols.has(i.s.toUpperCase()) && !tokens[i.s.toUpperCase()]) tokens[i.s.toUpperCase()] = i.img;
  }
}
// ---------- logos for the tables: download, shrink, embed ----------
// One python helper (Pillow) downloads each unique image with curl and returns a 44px WebP data URI.
const PY = `
import sys, json, base64, io, subprocess
from concurrent.futures import ThreadPoolExecutor
from PIL import Image
urls = json.load(sys.stdin)
def one(u):
    try:
        raw = subprocess.run(["curl", "-sS", "--fail", "-m", "30", "--retry", "2", "-A", "long-tail-kit-build/1.0", u], capture_output=True, check=True).stdout
        im = Image.open(io.BytesIO(raw)).convert("RGBA")
        im.thumbnail((44, 44), Image.LANCZOS)
        out = io.BytesIO(); im.save(out, "WEBP", quality=58, method=6)
        return u, "data:image/webp;base64," + base64.b64encode(out.getvalue()).decode()
    except Exception as e:
        print("skip", u, e, file=sys.stderr); return u, None
with ThreadPoolExecutor(6) as ex: print(json.dumps(dict(ex.map(one, urls))))
`;
let prev = {};
try { prev = JSON.parse(await readFile(DIR + "logos-tables.json", "utf8")); } catch { /* first run */ }
const imgs = prev.imgs || [];
const maps = { coins: prev.coins || {}, mints: prev.mints || {}, markets: prev.markets || {}, issuers: prev.issuers || {} };
if (manifest.length) {
  const urls = [...new Set(manifest.map((m) => m.url))];
  console.log(`embedding ${urls.length} logos (${manifest.length} uses)`);
  const r = spawnSync("python3", ["-c", PY], { input: JSON.stringify(urls), encoding: "utf8", maxBuffer: 1 << 28 });
  if (r.status !== 0) throw new Error("logo embedding failed: " + r.stderr);
  if (r.stderr) console.log(r.stderr.trim());
  const uris = JSON.parse(r.stdout), idx = {};
  for (const m of manifest) {
    const uri = uris[m.url];
    if (!uri) continue;
    idx[uri] ??= imgs.push(uri) - 1;
    maps[m.kind][m.key] = idx[uri];
  }
}
const logos = JSON.stringify({ note: "Subset of site/assets/wall.json: token logos keyed by symbol, exchange logos keyed by name.", tokens, exchanges });
await writeFile(DIR + "logos.json", logos + "\n");
const tables = JSON.stringify({ note: "Logos the tables need when the page runs on saved data (the review artifact): coins (by Coingecko coin id), mints (by Solana mint), markets (by market name) and issuers (by issuer id) as indexes into imgs, 44px WebP data URIs. Loaded only when a saved sample is used.", ...maps, imgs });
await writeFile(DIR + "logos-tables.json", tables + "\n");
console.log(`wrote logos.json (${Math.round(logos.length / 1024)} KB: ${Object.keys(tokens).length} tokens, ${Object.keys(exchanges).length} exchanges)`);
console.log(`wrote logos-tables.json (${Math.round(tables.length / 1024)} KB: ${imgs.length} images for ${Object.keys(maps.coins).length} coins, ${Object.keys(maps.mints).length} mints, ${Object.keys(maps.markets).length} markets, ${Object.keys(maps.issuers).length} issuers)`);
