// Wallet interface: the data pipeline. Pure ES module with no DOM, so the browser app (app.js)
// and the sample recorder (record/consumer-wallet.mjs) run the exact same logic.
//
// deps = {
//   get(path, params, xrayId) -> Promise<json>   a Coingecko API GET (cgGet in the browser)
//   rpc(method, params)       -> Promise<result> a Solana JSON-RPC call (returns `result`)
//   storage?                  -> { getItem, setItem } for the 24h RWA issuer index cache
// }
//
// Flow for a Solana wallet:
//   Solana RPC (getBalance + getTokenAccountsByOwner for Token and Token-2022)
//   -> /onchain/simple/networks/solana/token_price/{addresses}   price, 24h change, liquidity (30 per call)
//   -> /onchain/networks/solana/tokens/multi/{addresses}          names, logos, Coingecko coin ids (30 per call)
//   -> /onchain/networks/solana/tokens/{address}/info             safety, top holdings only
//   -> /onchain/wallets/{address}/pnl?networks=solana             PnL per token
//   -> /rwas/issuers/list + /rwas/issuers/{id}                    tokenized stocks and gold, matched by contract address
// For an EVM wallet, /onchain/wallets/{address}/balances replaces the RPC and price steps.

export const SOL_MINT = "So11111111111111111111111111111111111111112";
export const TOKEN_PROGRAM = "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA";
export const TOKEN_2022_PROGRAM = "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb";
export const EVM_NATIVE = "0xeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeeee";

// EVM networks that /onchain/wallets/{address}/balances accepts (checked 30 Nov 2026).
export const EVM_NETWORKS = ["eth", "base", "arbitrum", "bsc", "polygon_pos", "optimism", "avax", "hyperevm", "linea", "zksync", "unichain", "world-chain", "monad"];

export const NETWORK_LABEL = {
  solana: "Solana", eth: "Ethereum", base: "Base", arbitrum: "Arbitrum", bsc: "BNB Chain", polygon_pos: "Polygon",
  optimism: "OP Mainnet", avax: "Avalanche", hyperevm: "HyperEVM", linea: "Linea", zksync: "zkSync",
  unichain: "Unichain", "world-chain": "World Chain", monad: "Monad",
};

export const DUST_USD = 1;          // holdings under $1 go behind "show more"
export const MIN_LIQUIDITY_USD = 10000; // under this much in pools, a quoted value can't really be sold, so it isn't counted
export const INFO_TOP_N = 8;        // token info (safety) is one call per token, so only the top holdings
export const MAX_PRICED = 150;      // cap on tokens priced per wallet (5 batched calls)
const BATCH = 30;                   // simple token_price and tokens/multi take up to 30 addresses
const RWA_CACHE_KEY = "cw:rwa-index:v1";
const RWA_TTL_MS = 24 * 60 * 60 * 1000;

// ---------- helpers ----------

export function detectChain(addr = "") {
  const a = addr.trim();
  if (/^0x[0-9a-fA-F]{40}$/.test(a)) return "evm";
  if (/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(a)) return "solana";
  return null;
}

/** Same key as cgGet's URL (path + query), so the sample file can stand in for any call. */
export function callKey(path, params = {}) {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return path + (entries.length ? "?" + new URLSearchParams(entries).toString() : "");
}

const n = (v) => (v === null || v === undefined || v === "" || Number.isNaN(Number(v)) ? null : Number(v));
const addrKey = (network, address) => `${network}:${network === "solana" ? address : String(address).toLowerCase()}`;
const chunk = (arr, size) => Array.from({ length: Math.ceil(arr.length / size) }, (_, i) => arr.slice(i * size, i * size + size));

async function pool(items, limit, fn) {
  const out = new Array(items.length);
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); }
  });
  await Promise.all(workers);
  return out;
}

function smallImage(url) {
  if (!url || /missing\.png/.test(url)) return null;
  return url.replace("/large/", "/small/");
}

// ---------- tokenized stocks and gold (RWA issuer index) ----------

/** Label for a tokenized asset. This wording is the recipe's own rule, based on the API's names. */
export function rwaKind(name = "", categories = []) {
  const s = `${name} ${categories.join(" ")}`;
  if (/gold/i.test(s)) return "Gold";
  if (/\bETF\b|exchange-traded/i.test(s)) return "ETF";
  if (/pre-?ipo|prestocks/i.test(s)) return "Pre-IPO";
  if (/silver|platinum|palladium|oil|commodit/i.test(s)) return "Commodity";
  if (/stock|securities|tokenized/i.test(s)) return "Stock";
  return "RWA";
}

/**
 * Build { "<network-or-evm>:<address>": [issuerName, tokenName, coinId] } from every RWA issuer's token list.
 * One /rwas/issuers/list call, then one /rwas/issuers/{id} call per issuer (about 35), cached for 24 hours.
 */
export async function loadRwaIndex(deps) {
  const cached = readCache(deps.storage);
  if (cached) return { index: cached.index, cachedAt: cached.at, fromCache: true };
  const issuers = await deps.get("/rwas/issuers/list", {}, "rwa");
  const index = {};
  await pool(issuers || [], 6, async (iss) => {
    let d;
    try { d = await deps.get(`/rwas/issuers/${iss.id}`, {}, "rwa"); } catch { return; }
    for (const t of d?.tokens || []) {
      for (const [platform, address] of Object.entries(t.platforms || {})) {
        if (!address) continue;
        const key = platform === "solana" ? `solana:${address}` : /^0x[0-9a-fA-F]{40}$/.test(address) ? `evm:${address.toLowerCase()}` : null;
        if (key && !index[key]) index[key] = [d.name || iss.name, t.name, t.id];
      }
    }
  });
  const at = Date.now();
  writeCache(deps.storage, { at, index });
  return { index, cachedAt: at, fromCache: false };
}

function readCache(storage) {
  try {
    const raw = storage?.getItem(RWA_CACHE_KEY);
    if (!raw) return null;
    const c = JSON.parse(raw);
    return c && Date.now() - c.at < RWA_TTL_MS && Object.keys(c.index || {}).length ? c : null;
  } catch { return null; }
}
function writeCache(storage, value) {
  try { storage?.setItem(RWA_CACHE_KEY, JSON.stringify(value)); } catch { /* storage full or blocked: skip the cache */ }
}

export function matchRwa(h, index) {
  const key = h.network === "solana" ? `solana:${h.address}` : `evm:${String(h.address).toLowerCase()}`;
  const hit = index?.[key];
  if (!hit) return null;
  const [issuer, name, coinId] = hit;
  return { issuer, name, coinId, kind: rwaKind(name, h.info?.categories || []) };
}

// ---------- holdings ----------

async function solanaHoldings(address, deps) {
  // three RPC reads, one after another (the public RPC rate-limits bursts)
  const lamports = await deps.rpc("getBalance", [address]);
  const accounts = [];
  for (const programId of [TOKEN_PROGRAM, TOKEN_2022_PROGRAM]) {
    const r = await deps.rpc("getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed" }]);
    for (const a of r?.value || []) accounts.push({ ...a.account.data.parsed.info, program: programId === TOKEN_PROGRAM ? "spl" : "token-2022" });
  }
  const byMint = new Map();
  let nfts = 0;
  for (const a of accounts) {
    const amt = a.tokenAmount || {};
    const bal = Number(amt.uiAmountString ?? amt.uiAmount ?? 0);
    if (!(bal > 0)) continue;
    if (amt.decimals === 0 && bal === 1) { nfts++; continue; } // NFTs aren't priced here
    const prev = byMint.get(a.mint);
    if (prev) prev.balance += bal;
    else byMint.set(a.mint, { key: `solana:${a.mint}`, network: "solana", address: a.mint, balance: bal, decimals: amt.decimals, program: a.program });
  }
  const sol = n(lamports?.value ?? lamports) / 1e9;
  const list = [...byMint.values()];
  if (sol > 0) list.unshift({ key: "solana:native", network: "solana", address: SOL_MINT, native: true, balance: sol, decimals: 9, symbol: "SOL", name: "Solana", program: "native" });
  return { list, nfts };
}

async function priceSolana(holdings, deps, priority = new Set()) {
  // Wallets often hold hundreds of airdropped spam tokens. Price SOL, then tokens the wallet has
  // actually traded (from the PnL call), then Token-2022 tokens (xStocks live there), then the rest.
  const rank = (h) => (h.native || h.address === SOL_MINT ? 0 : priority.has(h.address) ? 1 : h.program === "token-2022" ? 2 : 3);
  const ordered = [...holdings].sort((a, b) => rank(a) - rank(b));
  const mints = [...new Set(ordered.map((h) => h.address))].slice(0, MAX_PRICED);
  const prices = {};
  await pool(chunk(mints, BATCH), 3, async (batch) => {
    const r = await deps.get(`/onchain/simple/networks/solana/token_price/${batch.join(",")}`,
      { include_24hr_price_change: true, include_total_reserve_in_usd: true, include_market_cap: true }, "price");
    const at = r?.data?.attributes || {};
    for (const m of batch) {
      prices[m] = {
        price: n(at.token_prices?.[m]), change: n(at.h24_price_change_percentage?.[m]),
        reserve: n(at.total_reserve_in_usd?.[m]), mcap: n(at.market_cap_usd?.[m]),
      };
    }
  });
  for (const h of holdings) {
    const p = prices[h.address] || {};
    h.priceUsd = p.price; h.change24h = p.change; h.reserveUsd = p.reserve; h.mcapUsd = p.mcap;
    h.valueUsd = p.price != null ? p.price * h.balance : null;
  }
  return mints.length < new Set(holdings.map((h) => h.address)).size;
}

async function evmHoldings(address, deps) {
  const r = await deps.get(`/onchain/wallets/${address}/balances`, { networks: EVM_NETWORKS.join(",") }, "lookup");
  const at = r?.data?.attributes || {};
  const list = (at.balances || []).map((b) => ({
    key: `${b.network}:${b.token_type === "native" ? "native" : b.address.toLowerCase()}`,
    network: b.network, address: b.address, native: b.token_type === "native",
    symbol: b.symbol, name: b.name, decimals: b.decimals, coinId: b.coingecko_coin_id,
    balance: n(b.balance), priceUsd: n(b.price_usd), valueUsd: n(b.value_usd),
    change24h: n(b.h24_price_change_percentage), reserveUsd: n(b.total_reserve_in_usd),
  }));
  const networks = (at.networks || []).map((x) => ({ network: x.network, valueUsd: n(x.value_usd), holdings: x.holdings }));
  return { list, networks, totalHoldings: at.total_holdings, totalValue: n(at.total_value_usd) };
}

async function addMetadata(holdings, deps) {
  // names, logos, coin ids and top pool for the tokens we show (natives excluded)
  const want = holdings.filter((h) => !h.native || h.network === "solana").slice(0, 60);
  const byNet = {};
  for (const h of want) (byNet[h.network] ||= new Set()).add(h.address);
  const meta = {};
  const jobs = Object.entries(byNet).flatMap(([net, set]) => chunk([...set], BATCH).map((b) => [net, b]));
  await pool(jobs, 3, async ([net, batch]) => {
    const r = await deps.get(`/onchain/networks/${net}/tokens/multi/${batch.join(",")}`, {}, "holdings");
    for (const t of r?.data || []) {
      const a = t.attributes || {};
      meta[addrKey(net, a.address)] = {
        name: a.name, symbol: a.symbol, logo: smallImage(a.image_url), coinId: a.coingecko_coin_id,
        topPool: t.relationships?.top_pools?.data?.[0]?.id?.replace(/^[^_]+_/, "") || null,
      };
    }
  });
  for (const h of holdings) {
    const m = meta[addrKey(h.network, h.address)];
    if (!m) continue;
    if (h.native && h.network === "solana") { h.logo = m.logo; h.topPool = m.topPool; h.coinId = h.coinId || "solana"; continue; }
    h.name = h.name || m.name; h.symbol = h.symbol || m.symbol; h.logo = m.logo; h.coinId = h.coinId || m.coinId; h.topPool = m.topPool;
  }
}

// ---------- safety (token info) ----------

export function parseInfo(r) {
  const a = r?.data?.attributes;
  if (!a) return null;
  return {
    gtScore: n(a.gt_score), verified: !!a.gt_verified,
    mint: a.mint_authority ?? null, freeze: a.freeze_authority ?? null, honeypot: a.is_honeypot ?? null,
    top10: n(a.holders?.distribution_percentage?.top_10), holders: n(a.holders?.count),
    categories: a.categories || [], coinId: a.coingecko_coin_id || null, logo: smallImage(a.image_url),
  };
}

/** The recipe's own reading of token info. Colour comes from the GT Score; flags list what to check. */
export function safetyView(info) {
  if (!info) return null;
  const flags = [];
  if (info.honeypot === "yes") flags.push("Flagged as a honeypot");
  if (info.mint === "yes") flags.push("Mint authority is on: more tokens can be created");
  if (info.freeze === "yes") flags.push("Freeze authority is on: balances can be frozen");
  if (info.top10 != null && info.top10 > 50) flags.push(`Top 10 wallets hold ${info.top10.toFixed(1)}% of supply`);
  const s = info.gtScore;
  const level = s == null ? "unknown" : s >= 70 ? "good" : s >= 40 ? "caution" : "risk";
  return { level, score: s, flags };
}

export async function loadInfo(h, deps) {
  if (h.native && h.network !== "solana") return null;
  const r = await deps.get(`/onchain/networks/${h.network}/tokens/${h.address}/info`, {}, "safety");
  return parseInfo(r);
}

// ---------- PnL ----------

async function loadPnl(address, networks, deps) {
  const r = await deps.get(`/onchain/wallets/${address}/pnl`, { networks: networks.join(","), per_page: 300 }, "pnl");
  const at = r?.data?.attributes || {};
  const byKey = {};
  for (const t of at.token_stats || []) {
    byKey[addrKey(t.network, t.address)] = {
      realized: n(t.realized_pnl_usd), unrealized: n(t.unrealized_pnl_usd),
      avgBuy: n(t.average_buy_price_usd), avgSell: n(t.average_sell_price_usd),
      buys: t.total_buy_count, sells: t.total_sell_count, boughtUsd: n(t.total_buy_usd), soldUsd: n(t.total_sell_usd),
      symbol: t.symbol, name: t.name,
    };
  }
  return {
    realized: n(at.total_realized_pnl_usd), unrealized: n(at.total_unrealized_pnl_usd),
    tokens: at.total_tokens ?? (at.token_stats || []).length, byKey,
  };
}

function pnlFor(h, pnl) {
  if (!pnl) return null;
  if (h.native && h.network === "solana") return pnl.byKey[`solana:${SOL_MINT}`] || null;
  if (h.native) return pnl.byKey[`${h.network}:${EVM_NATIVE}`] || null;
  return pnl.byKey[addrKey(h.network, h.address)] || null;
}

// ---------- chart ----------

export async function loadChart(h, deps) {
  if (h.native && h.network !== "solana") return null;
  const r = await deps.get(`/onchain/networks/${h.network}/tokens/${h.address}/ohlcv/hour`, { aggregate: 4, limit: 42 }, "chart");
  const list = r?.data?.attributes?.ohlcv_list || [];
  return list.map((c) => ({ t: c[0] * 1000, close: Number(c[4]) })).sort((a, b) => a.t - b.t);
}

// ---------- totals ----------

/** The recipe's own rule: a token with under $10K of pool liquidity is shown but not counted. */
export function isLowLiquidity(h) {
  return !h.native && h.valueUsd != null && h.reserveUsd != null && h.reserveUsd < MIN_LIQUIDITY_USD;
}

/** Holdings shown by default: priced, worth at least $1, with real liquidity. */
export function isShown(h) {
  return h.valueUsd != null && h.valueUsd >= DUST_USD && !isLowLiquidity(h);
}

export function computeTotals(view) {
  let value = 0, prev = 0, rwaValue = 0, rwaCount = 0, excludedUsd = 0, excludedCount = 0;
  for (const h of view.holdings) {
    if (h.valueUsd == null) continue;
    if (isLowLiquidity(h)) { excludedUsd += h.valueUsd; excludedCount++; continue; }
    value += h.valueUsd;
    prev += h.change24h != null ? h.valueUsd / (1 + h.change24h / 100) : h.valueUsd;
    if (h.rwa) { rwaValue += h.valueUsd; rwaCount++; }
  }
  const change = value - prev;
  view.totals = {
    valueUsd: value, change24hUsd: change, change24hPct: prev > 0 ? (change / prev) * 100 : null,
    realizedUsd: view.pnl?.realized ?? null, unrealizedUsd: view.pnl?.unrealized ?? null,
    rwaValueUsd: rwaValue, rwaCount, excludedUsd, excludedCount,
  };
  return view.totals;
}

// ---------- the whole wallet ----------

/**
 * Load a wallet in stages and call onUpdate(view, stage) after each one, so the UI can render early.
 * Stages: "holdings" -> "prices" -> "meta" -> "details" (info + PnL) -> "rwa".
 */
export async function loadWallet(address, deps, onUpdate = () => {}) {
  const chain = detectChain(address);
  if (!chain) throw new Error("That doesn't look like a Solana or EVM wallet address.");
  const view = { address: address.trim(), chain, holdings: [], networks: [], hidden: { nfts: 0, unpriced: 0, notPriced: 0 }, errors: {}, pnl: null, totals: null };
  const visible = () => view.holdings.filter(isShown);

  // PnL starts right away: it runs alongside the holdings read, and for Solana it also tells us
  // which tokens the wallet really traded, so those get priced first.
  const pnlNetworks = chain === "solana" ? ["solana"] : EVM_NETWORKS;
  const pnlPromise = loadPnl(view.address, pnlNetworks, deps).catch((e) => { view.errors.pnl = e.message; return null; });

  // 1. holdings
  if (chain === "solana") {
    const { list, nfts } = await solanaHoldings(view.address, deps);
    view.holdings = list; view.hidden.nfts = nfts;
    view.networks = [{ network: "solana" }];
    onUpdate(view, "holdings");
    // 2. prices
    let priority = new Set();
    if (list.length > MAX_PRICED) {
      const early = await Promise.race([pnlPromise, new Promise((r) => setTimeout(() => r(null), 8000))]);
      priority = new Set(Object.keys(early?.byKey || {}).map((k) => k.replace(/^solana:/, "")));
    }
    const capped = list.length ? await priceSolana(list, deps, priority) : false;
    if (capped) view.hidden.notPriced = list.length - MAX_PRICED;
  } else {
    const r = await evmHoldings(view.address, deps);
    view.holdings = r.list; view.networks = r.networks.filter((x) => x.valueUsd > 0);
    view.evmTotalHoldings = r.totalHoldings;
  }
  // counted holdings first by value, then low-liquidity and unpriced ones
  const sortValue = (h) => (h.valueUsd == null ? -2 : isLowLiquidity(h) ? -1 + h.valueUsd / 1e15 : h.valueUsd);
  view.holdings.sort((a, b) => sortValue(b) - sortValue(a));
  view.hidden.unpriced = view.holdings.filter((h) => h.valueUsd == null).length;
  computeTotals(view);
  onUpdate(view, "prices");

  // 3. names and logos
  try { await addMetadata(view.holdings, deps); } catch (e) { view.errors.meta = e.message; }
  onUpdate(view, "meta");

  // 4. safety for the top holdings, and the PnL that started at the beginning
  const top = visible().slice(0, INFO_TOP_N);
  await Promise.all([
    pool(top, 4, async (h) => {
      try {
        h.info = await loadInfo(h, deps);
        if (h.info?.logo && !h.logo) h.logo = h.info.logo;
      } catch (e) { h.infoError = e.message; }
    }),
    (async () => {
      view.pnl = await pnlPromise;
      for (const h of view.holdings) h.pnl = pnlFor(h, view.pnl);
    })(),
  ]);
  computeTotals(view);
  onUpdate(view, "details");

  // 5. tokenized stocks and gold
  try {
    const { index, cachedAt, fromCache } = await loadRwaIndex(deps);
    view.rwaIndexAt = cachedAt; view.rwaFromCache = fromCache;
    for (const h of view.holdings) h.rwa = matchRwa(h, index);
  } catch (e) {
    if (deps.rwaFallback) { view.rwaSample = true; for (const h of view.holdings) h.rwa = matchRwa(h, deps.rwaFallback); }
    else view.errors.rwa = e.message;
  }
  computeTotals(view);
  onUpdate(view, "rwa");
  return view;
}
