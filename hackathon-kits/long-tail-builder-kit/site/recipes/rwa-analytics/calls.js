// Every Coingecko call this recipe makes, in one place.
// app.js uses these in the browser; data/build-sample.mjs uses the same list in Node
// to save data/sample.json, so the sample fallback always matches what the page asks for.

/** Assets in the picker. id = RWA id from /rwas/list. */
/** Assets in the picker. id = RWA id from /rwas/list; name = what the page calls it. */
export const ASSETS = [
  { id: "nvidia", name: "NVIDIA", label: "NVIDIA" },
  { id: "tesla", name: "Tesla", label: "Tesla" },
  { id: "circle-internet-group", name: "Circle", label: "Circle" },
  { id: "spdr-s-p-500-etf-trust", name: "S&P 500", label: "S&P 500 (SPY)" },
  { id: "invesco-qqq-etf", name: "Nasdaq 100", label: "Nasdaq 100 (QQQ)" },
  { id: "gold", name: "Gold", label: "Gold" },
];

export const DEFAULT_ASSET = "nvidia";

// Live trades feed. Polls through a dedicated proxy route so it has its own rate limit:
// /api/cg-live/onchain/networks/* (see NOTES.md). Not WebSocket: the hosted proxy forwards HTTP only.
export const LIVE_PREFIX = "/api/cg-live";
export const LIVE_POLL_MS = 5000;        // one request every 5 s while the section is visible
export const LIVE_IDLE_MS = 3 * 60000;   // stop after 3 minutes without a click, key press or scroll
export const LIVE_KEEP = 150;            // trades kept in memory for the buy/sell flow

export const C = {
  // module 1: how much is tokenized
  categories: () => ["/coins/categories", {}],
  // module 2: every issuer of one stock
  rwa: (id) => [`/rwas/${id}`, { tokens: "true", tokenized_market_data: "true" }],
  tokenMarkets: (ids) => ["/coins/markets", { vs_currency: "usd", ids: ids.join(","), per_page: 100 }],
  // quote coins (USDC, SOL, ...) of the asset's markets: only their logos are used
  quoteMarkets: (ids) => ["/coins/markets", { vs_currency: "usd", ids: ids.join(","), per_page: 100 }],
  // one call for every range: the page slices 30D / 90D / 1Y / Max in the browser
  rwaChart: (id) => [`/rwas/${id}/market_chart`, { days: "max", interval: "daily" }],
  // module 3: issuer leaderboard
  issuers: () => ["/rwas/issuers/list", {}],
  issuer: (id) => [`/rwas/issuers/${id}`, {}],
  // module 4: where to trade it, Solana first
  tickers: (id) => [`/rwas/${id}/tickers`, { order: "volume_desc" }],
  // base_token and quote_token carry both token logos of each pair (image_url); dex gives the DEX id and name
  solPools: (addr) => [`/onchain/networks/solana/tokens/${addr}/pools`, { include: "base_token,quote_token,dex" }],
  // module 5: onchain depth on Solana
  solInfo: (addr) => [`/onchain/networks/solana/tokens/${addr}/info`, {}],
  solTrades: (addr) => [`/onchain/networks/solana/tokens/${addr}/trades`, {}],
  // live feed: the same endpoint, polled every few seconds through its own proxy route (LIVE_PREFIX), 50 newest trades
  solTradesLive: (addr) => [`/onchain/networks/solana/tokens/${addr}/trades`, { per_page: 50 }],
  // module 6: 24/7 off-hours signal (2 to 90 days returns hourly points on every plan)
  hourly: (coinId) => [`/coins/${coinId}/market_chart`, { vs_currency: "usd", days: 30 }],
};

/** Coin ids on the quote side of an asset's markets (USDC, SOL, ...), minus the asset's own tokens, sorted and capped. */
export function quoteIds(tickers = [], tokenIds = []) {
  const own = new Set(tokenIds);
  return [...new Set(tickers.map((t) => t.target_coin_id).filter((id) => id && !own.has(id)))].sort().slice(0, 40);
}

/** Docs page for each Coingecko endpoint, for inline links on the page. */
export const DOCS = {
  "/coins/categories": "https://docs.coingecko.com/reference/coins-categories",
  "/coins/markets": "https://docs.coingecko.com/reference/coins-markets",
  "/coins/{id}/market_chart": "https://docs.coingecko.com/reference/coins-id-market-chart",
  "/rwas/{id}": "https://docs.coingecko.com/reference/rwas-id",
  "/rwas/{id}/market_chart": "https://docs.coingecko.com/reference/rwas-id-market-chart",
  "/rwas/{id}/tickers": "https://docs.coingecko.com/reference/rwas-id-tickers",
  "/rwas/issuers/list": "https://docs.coingecko.com/reference/rwas-issuers-list",
  "/rwas/issuers/{id}": "https://docs.coingecko.com/reference/rwas-issuers-id",
  "/onchain/networks/solana/tokens/{address}/pools": "https://docs.coingecko.com/reference/top-pools-contract-address",
  "/onchain/networks/solana/tokens/{address}/info": "https://docs.coingecko.com/reference/token-info-contract-address",
  "/onchain/networks/solana/tokens/{address}/trades": "https://docs.coingecko.com/reference/token-trades-contract-address",
  "OnchainTrade": "https://docs.coingecko.com/websocket/onchaintrade",
};

/** Which bundled sample file holds a call: per asset, or "common" for calls that don't depend on the asset. */
export const SAMPLE_COMMON = "common";

/** Stable key for a call, used to look up the bundled sample. Same format as cg.js shows in the call log. */
export function callKey(path, params = {}) {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return path + (entries.length ? "?" + new URLSearchParams(entries).toString() : "");
}

// ---------- public benchmarks (not from Coingecko) ----------
// Each one carries its source and as-of date, and is shown with them on the page.
// Update these when a newer figure is published.
export const TROY_OZ_PER_TONNE = 32150.7466;

export const BENCHMARKS = {
  gold: {
    label: "above-ground gold",
    tonnes: 219891,
    source: "World Gold Council, above-ground stocks",
    asOf: "end of 2025",
    url: "https://www.gold.org/goldhub/data/how-much-gold",
  },
  equities: {
    label: "global listed equity",
    usd: 157.8e12,
    source: "SIFMA 2026 Capital Markets Fact Book",
    asOf: "end of 2025",
    url: "https://www.sifma.org/research/statistics/fact-book",
  },
  money: {
    label: "M2 money supply (US, China, euro area, Japan)",
    usd: 104e12,
    source: "StreetStats estimate, reported by Yahoo Finance (approximate)",
    asOf: "Nov 2026",
    url: "https://finance.yahoo.com/markets/currencies/articles/global-m2-money-supply-contracts-130216346.html",
  },
};

/** Which Coingecko categories count toward each benchmark (ids from /coins/categories). */
export const NUMERATORS = {
  gold: ["tokenized-gold"],
  equities: ["tokenized-stock"],
  money: ["stablecoins", "tokenized-treasuries"],
};

// NYSE full-day closures and early closes (13:00 ET). Hard-coded; extend for later years.
export const NYSE_HOLIDAYS = [
  "2026-01-01", "2026-01-19", "2026-02-16", "2026-04-03", "2026-05-25", "2026-06-19",
  "2026-07-03", "2026-09-07", "2026-11-26", "2026-12-25", "2027-01-01", "2027-01-18",
];
export const NYSE_EARLY_CLOSE = ["2026-11-27", "2026-12-24"];
