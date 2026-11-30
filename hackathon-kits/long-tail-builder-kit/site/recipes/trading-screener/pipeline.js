// The screen, step by step. Shared by record/trading-screener.mjs and live/run.js.
//
// `get(path, params, meta)` is whatever fetches from the Coingecko API in your setup:
//   - the record script passes one that calls the kit's hosted proxy and logs every call
//   - the live runner passes one that calls pro-api.coingecko.com with your own key
// It must return the parsed JSON, or throw on an HTTP error.
//
// A run screens two lanes and checks both the same way:
//   Tokenized stocks (3 calls): /rwas/issuers/{id} lists the issuer's tokens and their Solana mints,
//     /coins/markets ranks them by 24h volume, /onchain/networks/solana/tokens/multi returns each one's top pool.
//   Regular tokens (1 call): /onchain/pools/megafilter.
//   Then per candidate: info, top_holders, top_traders, and one wallet PnL per profiled wallet (deduplicated).
// With 4 stocks and 4 tokens that is about 52 calls at most.

import { pickCandidates, pickWallets, poolFor, extractFeatures, issuerMints, rankStockMints, stockLane, interleave, tokenLane } from "./score.js";

export async function runPipeline(get, cfg) {
  // 1a. Screen, tokenized stocks. Megafilter can't filter by base token, so the shortlist comes from RWA data.
  //     If this lane fails the run carries on with tokens only.
  let issuer = null, markets = null, multi = null, ranked = [], stocks = { rows: [], candidates: [] };
  try {
    issuer = await get(`/rwas/issuers/${cfg.stocks.issuer}`, {}, { step: "screen", xray: "screen" });
    markets = await get("/coins/markets", { vs_currency: "usd", category: cfg.stocks.category, order: "volume_desc", per_page: cfg.stocks.markets_per_page, page: 1 }, { step: "screen", xray: "screen" });
    ranked = rankStockMints(issuer, markets, cfg);
    multi = await get(`/onchain/networks/solana/tokens/multi/${ranked.map((r) => r.mint).join(",")}`, { include: "top_pools" }, { step: "screen", xray: "screen" });
    stocks = stockLane(multi, ranked, cfg);
  } catch (err) {
    console.warn(`Tokenized-stock lane skipped: ${err.message}`);
  }

  // 1b. Screen, regular tokens (listed stocks are skipped here, they have their own lane)
  const megafilter = await get(cfg.screen.path, cfg.screen.params, { step: "screen", xray: "screen" });
  const stockMints = new Set([...issuerMints(issuer).values()].map((t) => t.mint));
  const tokens = pickCandidates(megafilter, cfg, stockMints);

  const screens = [megafilter, multi].filter(Boolean);
  const pnlCache = new Map();
  const out = [];
  for (const c of interleave(stocks.candidates, tokens)) {
    const base = `/onchain/networks/solana/tokens/${c.token}`;

    // 2. Security
    const info = await get(`${base}/info`, {}, { step: "security", xray: "security", token: c.symbol });
    const holders = await get(`${base}/top_holders`, { holders: 20 }, { step: "security", xray: "security", token: c.symbol });

    // 3. Smart money (top_traders is Beta: tokens created after 1 Sep 2023, no stablecoins or wrapped SOL)
    let traders = null;
    try {
      traders = await get(`${base}/top_traders`, { traders: cfg.smart_money.traders_to_scan, sort: "realized_pnl_usd_desc" }, { step: "smart_money", xray: "smart-money", token: c.symbol });
    } catch (err) {
      traders = null; // scored neutral, with a reason saying why
    }
    const pnls = {};
    for (const wallet of traders ? pickWallets(traders, cfg, c.kind) : []) {
      if (!pnlCache.has(wallet)) {
        let pnl = null;
        try {
          pnl = await get(`/onchain/wallets/${wallet}/pnl`, { networks: "solana", sort: "total_buy_usd_desc", per_page: 50 }, { step: "smart_money", xray: "smart-money", token: c.symbol });
        } catch { pnl = null; }
        pnlCache.set(wallet, pnl);
      }
      if (pnlCache.get(wallet)) pnls[wallet] = pnlCache.get(wallet);
    }

    // 4. Momentum comes from the screen's own pool row (transactions and volume_usd, m5 to h24)
    out.push({ candidate: c, pool: poolFor(screens, c.pool), info, holders, traders, pnls });
  }

  return {
    megafilter,
    stock_screen: { issuer, markets, multi, ranked, rows: stocks.rows },
    token_rows: tokenLane(megafilter, cfg, stockMints),
    inputs: out,
    features: out.map((x) => extractFeatures(x, cfg)),
  };
}
