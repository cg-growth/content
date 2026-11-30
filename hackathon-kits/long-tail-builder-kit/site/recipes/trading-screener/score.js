// Screener logic: pick candidates, read the checks, score, decide, write the Telegram card.
//
// Plain ES module with no browser or Node APIs, so the same file runs in three places:
//   - the browser demo (re-scores the recorded run when you move a slider)
//   - record/trading-screener.mjs (records a run for the demo)
//   - live/run.js (the scheduled runner that posts to your Telegram bot)
//
// Every score, label and decision here is this recipe's own rule, computed from Coingecko API
// data. None of them are Coingecko API fields, and none of them are financial advice.
// Wallet labels and the skill rules are ported from Smart Money Radar (core/wallets.py).
//
// A run covers two kinds of asset: tokenized stocks on Solana ("stock") and regular tokens ("token").
// Where a stock is judged differently, the numbers live in config.json under "rules" so you can read
// and change them: rules.token and rules.stock have the same shape.

export const DECISIONS = ["Buy", "Watch", "Avoid"];

const STABLE_SYMBOLS = new Set(["USDC", "USDT", "DAI", "USDG", "USDS", "USDE", "PYUSD", "FDUSD", "TUSD", "USD1", "SOL", "WSOL"]);

const f = (x, d = null) => {
  if (x === null || x === undefined || x === "") return d;
  const n = Number(x);
  return Number.isFinite(n) ? n : d;
};
const clamp = (n, lo = 0, hi = 100) => Math.min(hi, Math.max(lo, n));
const round = (n, d = 0) => (n === null || n === undefined ? null : Math.round(n * 10 ** d) / 10 ** d);
const compactUsd = (n) => {
  if (n === null || n === undefined) return "n/a";
  const a = Math.abs(n);
  const s = a >= 1e9 ? (a / 1e9).toFixed(2) + "B" : a >= 1e6 ? (a / 1e6).toFixed(2) + "M" : a >= 1e3 ? (a / 1e3).toFixed(1) + "K" : a.toFixed(0);
  return (n < 0 ? "-$" : "$") + s;
};
const signed = (n, d = 1) => (n === null || n === undefined ? "n/a" : (n > 0 ? "+" : "") + n.toFixed(d) + "%");

// ---------------------------------------------------------------------------------------------
// 1. Screen: two lanes, tokenized stocks and regular tokens
// ---------------------------------------------------------------------------------------------

/** Pool rows in a response: megafilter returns them in `data`, a tokens/multi call with include=top_pools in `included`. */
export function poolRows(resp) {
  if (!resp) return [];
  const inc = (resp.included || []).filter((i) => i.type === "pool" || i.attributes?.reserve_in_usd !== undefined);
  return (resp.data || []).filter((d) => d.attributes?.reserve_in_usd !== undefined).concat(inc);
}

/** The pool row for a candidate, looked up in the screen responses (megafilter and/or the stock lookup). */
export function poolFor(responses, poolAddress) {
  for (const r of Array.isArray(responses) ? responses : [responses]) {
    const hit = poolRows(r).find((p) => p.attributes?.address === poolAddress);
    if (hit) return hit;
  }
  return null;
}

/** Solana mints of the issuer's tokens, keyed by Coingecko coin id (from /rwas/issuers/{id}). */
export function issuerMints(issuer) {
  const out = new Map();
  for (const t of issuer?.tokens || []) if (t.platforms?.solana) out.set(t.id, { mint: t.platforms.solana, symbol: t.symbol, name: t.name });
  return out;
}

/** The busiest stocks by 24h volume (the markets call is already sorted) that have a Solana mint, capped for one multi-token call. */
export function rankStockMints(issuer, markets, cfg) {
  const mints = issuerMints(issuer);
  const out = [];
  for (const m of markets || []) {
    const t = mints.get(m.id);
    if (t && !out.some((o) => o.mint === t.mint)) out.push({ coin_id: m.id, ...t });
    if (out.length >= cfg.stocks.rank_by_volume) break;
  }
  return out;
}

/**
 * Tokenized-stock lane. Reads the multi-token response (tokens plus their top pool), applies the stock floors
 * and keeps the busiest pools. Returns one row per looked-up token with a status, and the candidates.
 */
export function stockLane(multi, ranked, cfg) {
  const pools = new Map(poolRows(multi).map((p) => [p.id, p]));
  const meta = new Map(ranked.map((r) => [r.mint, r]));
  const fl = cfg.stocks.floors;
  const rows = [];
  for (const t of multi?.data || []) {
    const a = t.attributes || {};
    const poolId = t.relationships?.top_pools?.data?.[0]?.id;
    const pool = poolId ? pools.get(poolId) : null;
    const pa = pool?.attributes || {};
    const tx = pa.transactions?.h24 || {};
    const reserve = f(pa.reserve_in_usd, 0), vol = f(pa.volume_usd?.h24, 0), txs = (tx.buys || 0) + (tx.sells || 0);
    const m = meta.get(a.address) || {};
    rows.push({
      token: a.address, symbol: a.symbol || m.symbol || "?", name: a.name || m.name || "", coin_id: a.coingecko_coin_id || m.coin_id || null,
      pool: pa.address || null, pool_name: pa.name || "", dex: pool?.relationships?.dex?.data?.id || "",
      reserve_usd: reserve, volume_h24_usd: vol, price_change_h24: f(pa.price_change_percentage?.h24),
      passes: !!pool && reserve >= fl.reserve_in_usd_min && vol >= fl.h24_volume_usd_min && txs >= fl.tx_count_min,
    });
  }
  rows.sort((x, y) => y.volume_h24_usd - x.volume_h24_usd);
  let n = 0;
  for (const r of rows) r.status = !r.passes ? "floors" : n++ < cfg.stocks.max_candidates ? "pick" : "cap";
  const candidates = rows.filter((r) => r.status === "pick").map((r, i) => ({
    token: r.token, pool: r.pool, symbol: r.symbol, name: r.name, dex: r.dex, rank: i + 1,
    kind: "stock", issuer: issuerLabel(cfg), underlying: underlyingTicker(r.symbol), coin_id: r.coin_id,
  }));
  return { rows, candidates };
}

export const issuerLabel = (cfg) => (cfg.stocks.issuer || "").replace(/-ecosystem$/, "").replace(/^xstocks$/, "xStocks");
/** NVDAx -> NVDA (xStocks symbols are the ticker plus a trailing x). */
export const underlyingTicker = (symbol) => String(symbol || "").replace(/x$/i, "").toUpperCase();

/** One status per megafilter pool: the single source of truth for which tokens go on to the checks. */
export function tokenLane(megafilter, cfg, stockMints = new Set()) {
  const included = new Map((megafilter?.included || []).map((i) => [i.id, i.attributes || {}]));
  const skip = new Set(cfg.screen.skip_base_tokens || []);
  const seen = new Set();
  const rows = [];
  let n = 0;
  for (const p of megafilter?.data || []) {
    const baseId = p.relationships?.base_token?.data?.id || "";
    const address = baseId.replace(/^solana_/, "");
    const base = included.get(baseId) || {};
    const symbol = base.symbol || p.attributes?.name?.split(" / ")[0] || "?";
    let status;
    if (!address || skip.has(address) || STABLE_SYMBOLS.has(String(symbol).toUpperCase())) status = "base";
    else if (stockMints.has(address)) status = "stock";
    else if (seen.has(address)) status = "dupe";
    else { status = n++ < cfg.screen.max_candidates ? "pick" : "cap"; }
    if (address) seen.add(address);
    rows.push({ pool: p.attributes?.address, token: address, symbol, name: base.name || "", dex: p.relationships?.dex?.data?.id || "", status });
  }
  return rows;
}

/** Distinct base tokens from a megafilter page, skipping SOL, stablecoins, listed stocks and repeats. */
export function pickCandidates(megafilter, cfg, stockMints = new Set()) {
  return tokenLane(megafilter, cfg, stockMints).filter((r) => r.status === "pick").map((r, i) => ({
    token: r.token, pool: r.pool, symbol: r.symbol, name: r.name, dex: r.dex, rank: i + 1, kind: "token",
  }));
}

/** Alternate stocks and tokens so a run reads as a mix, then append whatever is left of either. */
export function interleave(stocks, tokens) {
  const out = [];
  for (let i = 0; i < Math.max(stocks.length, tokens.length); i++) {
    if (stocks[i]) out.push(stocks[i]);
    if (tokens[i]) out.push(tokens[i]);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// 2. Smart money: which top traders are worth profiling, and what each one is doing
// ---------------------------------------------------------------------------------------------

/** One top_traders row, normalized (from Smart Money Radar's token_row). */
export function traderRow(t) {
  const balance = f(t.token_balance, 0);
  const buys = t.total_buy_count || 0;
  const sells = t.total_sell_count || 0;
  return {
    address: t.address,
    realized_usd: f(t.realized_pnl_usd, 0),
    unrealized_usd: f(t.unrealized_pnl_usd),
    balance,
    buys,
    sells,
    bought_usd: f(t.total_buy_usd, 0),
    sold_usd: f(t.total_sell_usd, 0),
  };
}

/** What a wallet is doing in this token: accumulating, holding or exited (Smart Money Radar's holder_stance). */
export function stance(row) {
  if (row.balance > 0 || row.open) return row.buys > row.sells * 1.5 ? "accumulating" : "holding";
  return row.sells > 0 ? "exited" : "holding";
}

/** The rule set for a kind of asset ("stock" or "token"), from config.json. */
export const rulesFor = (cfg, kind) => cfg.rules[kind === "stock" ? "stock" : "token"];

/** Top traders worth a wallet PnL lookup: skip likely bots and wallets that never bought (airdrops, insiders). */
export function pickWallets(topTraders, cfg, kind = "token") {
  const cutoff = rulesFor(cfg, kind).bot_trades_in_token;
  const rows = (topTraders?.data?.attributes?.traders || []).map(traderRow);
  const real = rows.filter((r) => r.buys > 0 && r.buys + r.sells <= cutoff);
  return real.slice(0, cfg.smart_money.wallets_to_profile).map((r) => r.address);
}

// Past this, a wallet's lifetime PnL is treated as unreliable (a broken token with a fake price can
// report an absurd number). Smart Money Radar uses $25M; this recipe raises it because the top traders
// of large Solana tokens such as TRUMP really do show $40M+ realized.
const PNL_SANITY_CEILING_USD = 500_000_000;

/**
 * Lifetime Solana PnL summary for a wallet (ported from Smart Money Radar's pnl_features).
 * The pipeline asks for the wallet's 50 largest positions by buy size (sort=total_buy_usd_desc), so the
 * win rate isn't skewed toward its best trades the way a realized-PnL sort would be.
 */
export function walletProfile(pnl, cfg) {
  const a = pnl?.data?.attributes;
  if (!a) return { available: false };
  // Leave out positions whose PnL is wildly out of line with their own traded volume.
  const stats = (a.token_stats || []).filter((s) => {
    const v = Math.abs(f(s.realized_pnl_usd, 0));
    const vol = f(s.total_buy_usd, 0) + f(s.total_sell_usd, 0);
    return !(v > Math.max(vol * 25, 2_000_000) && v > 250_000);
  });
  const excluded = (a.token_stats || []).length - stats.length;
  const total = f(a.total_realized_pnl_usd);
  const realized = total !== null && Math.abs(total) <= PNL_SANITY_CEILING_USD ? total : null;
  const sold = stats.filter((s) => (s.total_sell_count || 0) > 0).map((s) => f(s.realized_pnl_usd, 0));
  const wins = sold.filter((v) => v > 0).length;
  const winRate = sold.length ? wins / sold.length : null;
  const tokens = a.total_tokens || 0;
  let label;
  if (tokens > cfg.smart_money.high_churn_tokens) label = "high_churn";
  else if (sold.length >= 5 && (winRate || 0) >= 0.6 && (realized ?? 0) > 0) label = "proven_trader";
  else if (realized === null) label = "unreliable";
  else if (realized > 0) label = "profitable";
  else label = "unprofitable";
  return {
    available: true,
    tokens_traded: tokens,
    tokens_sold_in_sample: sold.length,
    win_rate: winRate === null ? null : round(winRate, 3),
    realized_usd: round(realized, 0),
    outliers_excluded: excluded,
    label,
  };
}

export const WALLET_LABELS = {
  proven_trader: "Proven trader: 5+ tokens sold, 60%+ of them at a profit, positive realized PnL",
  profitable: "Profitable: positive realized PnL, not enough wins to call it proven",
  unprofitable: "Unprofitable: realized PnL at or below zero",
  high_churn: "High churn: traded thousands of tokens, likely automated",
  unreliable: "Unreliable: the lifetime PnL is too large to trust (likely a mispriced token)",
};
const WALLET_WEIGHT = { proven_trader: 1, profitable: 0.6, high_churn: 0.3, unreliable: 0.2, unprofitable: 0.2 };

// ---------------------------------------------------------------------------------------------
// 3. Features: the facts each score reads, pulled out of the raw responses
// ---------------------------------------------------------------------------------------------

/**
 * @param {object} x
 * @param {object} x.candidate  from pickCandidates
 * @param {object} x.pool       megafilter pool row
 * @param {object} x.info       /tokens/{address}/info response
 * @param {object} x.holders    /tokens/{address}/top_holders response
 * @param {object} x.traders    /tokens/{address}/top_traders response (null if unsupported)
 * @param {object} x.pnls       { [wallet]: /wallets/{wallet}/pnl response }
 */
export function extractFeatures({ candidate, pool, info, holders, traders, pnls = {} }, cfg) {
  const pa = pool?.attributes || {};
  const ia = info?.data?.attributes || {};
  // A token Coingecko files under Tokenized Stocks is judged as a stock even if the screen found it as a token.
  const kind = candidate.kind === "stock" || (ia.gt_category_ids || []).includes("tokenized-stocks") ? "stock" : "token";
  const rules = rulesFor(cfg, kind);

  // security
  const holderRows = holders?.data?.attributes?.holders || [];
  const exLp = holderRows.filter((h) => !/\bLP\b/i.test(h.label || "") && h.address !== candidate.pool).slice(0, 10);
  const top10ExLp = holderRows.length ? exLp.reduce((s, h) => s + f(h.percentage, 0), 0) : null;
  const security = {
    gt_score: f(ia.gt_score),
    gt_verified: !!ia.gt_verified,
    mint_authority: ia.mint_authority ?? null,
    freeze_authority: ia.freeze_authority ?? null,
    is_honeypot: ia.is_honeypot ?? null,
    holders: ia.holders?.count ?? null,
    top10_pct: f(ia.holders?.distribution_percentage?.top_10),
    top10_pct_ex_lp: top10ExLp === null ? null : round(top10ExLp, 2),
    developer_pct: f(ia.developer_holding_percentage),
    coingecko_coin_id: ia.coingecko_coin_id || null,
    issuer: candidate.issuer || null,
  };

  // smart money
  // The top holders list fills in a trader's balance when the top traders row has none, so the two checks agree.
  const heldAmount = new Map(holderRows.map((h) => [h.address, f(h.amount, 0)]));
  const rows = (traders?.data?.attributes?.traders || []).map(traderRow).map((r) => (r.balance > 0 || !(heldAmount.get(r.address) > 0) ? r : { ...r, balance: heldAmount.get(r.address), balance_from: "holders" }));
  const real = rows.filter((r) => r.buys > 0 && r.buys + r.sells <= rules.bot_trades_in_token);
  const wallets = Object.keys(pnls).map((addr) => {
    let row = rows.find((r) => r.address === addr) || null;
    // Some tokens (the stock tokens, for one) come back from Top Traders with no balances. The wallet's own PnL row for
    // this token has an unrealized PnL only while a position is open, so use that as a second source.
    const stat = (pnls[addr]?.data?.attributes?.token_stats || []).find((x) => x.address === candidate.token);
    if (row && stat && f(stat.unrealized_pnl_usd) !== null && !(row.balance > 0)) row = { ...row, open: true, balance_from: "wallet_pnl" };
    return { address: addr, token: row, stance: row ? stance(row) : null, profile: walletProfile(pnls[addr], cfg) };
  });
  const smart = {
    available: !!traders,
    scanned: rows.length,
    likely_bots: rows.filter((r) => r.buys + r.sells > rules.bot_trades_in_token).length,
    never_bought: rows.filter((r) => r.buys === 0 && r.sells > 0).length,
    real_traders: real.length,
    still_holding: real.filter((r) => r.balance > 0).length,
    top_holders_also_traders: rows.filter((r) => heldAmount.get(r.address) > 0).length,
    wallets,
  };

  // momentum (all from the megafilter pool row: no extra calls)
  const tx = pa.transactions || {};
  const vol = pa.volume_usd || {};
  const pc = pa.price_change_percentage || {};
  const frames = ["m5", "m15", "m30", "h1", "h6", "h24"];
  const momentum = {
    frames: Object.fromEntries(frames.map((k) => [k, {
      buys: tx[k]?.buys ?? null, sells: tx[k]?.sells ?? null, buyers: tx[k]?.buyers ?? null, sellers: tx[k]?.sellers ?? null,
      volume_usd: f(vol[k]), price_change_pct: f(pc[k]),
    }])),
  };

  const created = pa.pool_created_at ? Date.parse(pa.pool_created_at) : null;
  const market = {
    pool_name: pa.name || "",
    price_usd: f(pa.base_token_price_usd),
    liquidity_usd: f(pa.reserve_in_usd),
    volume_h24_usd: f(vol.h24),
    fdv_usd: f(pa.fdv_usd),
    market_cap_usd: f(pa.market_cap_usd),
    price_change_h24: f(pc.h24),
    pool_created_at: pa.pool_created_at || null,
    pool_created_ms: Number.isFinite(created) ? created : null,
  };

  return { ...candidate, kind, name: candidate.name || ia.name || "", market, security, smart, momentum };
}

// ---------------------------------------------------------------------------------------------
// 4. Score: four 0 to 100 parts, weighted by config.weights, with reasons.
//    Numbers that differ between a stock and a token come from config.rules (see "rules" there).
// ---------------------------------------------------------------------------------------------

const KIND_NAME = { stock: "tokenized stock", token: "token" };

function safetyScore(s, rules, kind) {
  const w = rules.safety_weights;
  const reasons = [];
  const gt = s.gt_score ?? 0;
  // Regular token: mint and freeze authority should both be revoked.
  // Stock token: the issuer holds them on purpose (to mint on deposit, redeem and freeze for compliance),
  // so they score issuer trust instead: listed under an RWA issuer on Coingecko, and GT Verified.
  const auth = (s.mint_authority === "no" ? 50 : 0) + (s.freeze_authority === "no" ? 50 : 0);
  const ip = rules.issuer_points || {};
  const issuer = Math.min(100, (s.issuer ? ip.listed_by_issuer || 0 : 0) + (s.gt_verified ? ip.gt_verified || 0 : 0));
  const top10 = s.top10_pct_ex_lp ?? s.top10_pct;
  const c = rules.top10_pct_ex_lp;
  const conc = top10 === null ? 50 : clamp(100 - ((top10 - c.full_marks_at) / (c.zero_at - c.full_marks_at)) * 100);
  const holders = s.holders ? clamp((Math.log10(s.holders) / Math.log10(50000)) * 100) : 0;
  const parts = { gt_score: gt, authorities: auth, issuer, concentration: conc, holders };
  const totalW = Object.keys(w).reduce((t, k) => t + (w[k] || 0), 0) || 1;
  const score = Object.keys(w).reduce((t, k) => t + (w[k] || 0) * (parts[k] ?? 0), 0) / totalW;
  reasons.push(`GT Score ${s.gt_score === null ? "n/a" : s.gt_score.toFixed(1)}${s.gt_verified ? " (GT Verified)" : ""}`);
  if (kind === "stock") {
    reasons.push(`${s.issuer ? `Issued by ${s.issuer}` : "Issuer not identified"}; mint authority ${s.mint_authority ?? "unknown"} and freeze authority ${s.freeze_authority ?? "unknown"} are the issuer's controls, not a red flag by themselves`);
  } else if (s.mint_authority === "no" && s.freeze_authority === "no") reasons.push("Mint and freeze authority revoked");
  else reasons.push(`Mint authority ${s.mint_authority ?? "unknown"}, freeze authority ${s.freeze_authority ?? "unknown"}`);
  if (top10 !== null) reasons.push(`Top 10 holders own ${top10.toFixed(1)}%${s.top10_pct_ex_lp !== null ? " excluding the LP" : ""}${kind === "stock" ? ` (stock limit ${c.gate}%, often custody or protocol wallets)` : ""}`);
  if (s.holders) reasons.push(`${s.holders.toLocaleString("en-US")} holders`);
  return { score: round(score), reasons };
}

/** Read what the profitable top traders and holders are doing, in plain words: "Smart money is net buying TSLAx". */
export function smartVerdict(sm, symbol, kind) {
  const good = sm.wallets.filter((w) => w.profile.available && w.stance && (w.profile.label === "proven_trader" || w.profile.label === "profitable"));
  const inn = good.filter((w) => w.stance !== "exited").length;
  const adding = good.filter((w) => w.stance === "accumulating").length;
  const out = good.length - inn;
  if (!good.length) return { verdict: "none", text: `No profitable top traders to follow in ${symbol}` };
  if (inn === 0) return { verdict: "out", text: kind === "stock" ? `Smart money is flat on ${symbol}: none of the ${good.length} profitable top traders holds it now` : `Smart money has exited ${symbol}` };
  if (out === 0 && adding > 0) return { verdict: "buying", text: `Smart money is net buying ${symbol}: ${adding} of ${good.length} profitable top traders are adding` };
  if (out === 0) return { verdict: "holding", text: `Smart money is holding ${symbol}: ${inn} of ${good.length} profitable top traders still in, none adding` };
  return { verdict: "mixed", text: `Smart money is split on ${symbol}: ${inn} of ${good.length} profitable top traders still in, ${out} out` };
}

function smartScore(sm, rules, kind, symbol) {
  if (!sm.available) return { score: 50, reasons: ["No top-trader data for this token (Beta endpoint), scored neutral"] };
  const profiled = sm.wallets.filter((w) => w.profile.available && w.stance);
  const sv = rules.stance_values;
  let num = 0, den = 0;
  for (const w of profiled) {
    const q = WALLET_WEIGHT[w.profile.label] ?? 0.2;
    num += q * sv[w.stance];
    den += q;
  }
  const walletPart = den ? clamp(50 + (50 * num) / den) : 50;
  const holdShare = sm.real_traders ? sm.still_holding / sm.real_traders : 0;
  const crowdPart = clamp((holdShare / rules.holding_share_for_full_marks) * 100);
  const score = 0.7 * walletPart + 0.3 * crowdPart;
  const v = smartVerdict(sm, symbol, kind);
  const reasons = [v.text];
  const proven = profiled.filter((w) => w.profile.label === "proven_trader");
  if (proven.length) reasons.push(`${proven.length} proven trader${proven.length > 1 ? "s" : ""}: ${proven.map((w) => w.stance).join(", ")}`);
  reasons.push(`${sm.still_holding} of ${sm.real_traders} real top traders hold ${symbol} now`);
  if (sm.top_holders_also_traders) reasons.push(`${sm.top_holders_also_traders} of the top traders are also among the largest holders`);
  if (sm.likely_bots) reasons.push(`${sm.likely_bots} of the top ${sm.scanned} traders look like bots or market makers (skipped)`);
  if (sm.never_bought >= 3) reasons.push(`${sm.never_bought} top traders sold tokens they never bought`);
  return { score: round(score), reasons, verdict: v.verdict };
}

function momentumScore(m, rules) {
  const fr = m.frames;
  const ratio = (k) => {
    const b = fr[k]?.buyers, s = fr[k]?.sellers;
    return b !== null && s !== null && b + s > 0 ? b / (b + s) : null;
  };
  const r1 = ratio("h1"), r6 = ratio("h6");
  const bp = [r1, r6].filter((x) => x !== null);
  const buyShare = bp.length ? bp.reduce((a, b) => a + b, 0) / bp.length : 0.5;
  const pressure = clamp(((buyShare - 0.35) / 0.3) * 100);
  const hourlyAvg = (fr.h24?.volume_usd ?? 0) / 24;
  const accel = hourlyAvg > 0 ? (fr.h1?.volume_usd ?? 0) / hourlyAvg : 0;
  const accelScore = clamp(accel * 50);
  const trend = clamp(50 + (fr.h6?.price_change_pct ?? 0) * rules.trend_points_per_pct);
  const score = 0.4 * pressure + 0.3 * accelScore + 0.3 * trend;
  const reasons = [
    `Buyers were ${(buyShare * 100).toFixed(0)}% of unique traders over 1h and 6h`,
    `Last hour's volume is ${accel.toFixed(2)}x its 24h hourly average`,
    `Price ${signed(fr.h6?.price_change_pct)} over 6h, ${signed(fr.h24?.price_change_pct)} over 24h`,
  ];
  return { score: round(score), reasons, buy_share: round(buyShare, 3), accel: round(accel, 2) };
}

function liquidityScore(mk) {
  const liq = mk.liquidity_usd || 0;
  const depth = liq > 0 ? clamp(((Math.log10(liq) - 4.5) / 2) * 100) : 0;
  const turnover = liq > 0 ? (mk.volume_h24_usd || 0) / liq : 0;
  const turn = turnover < 0.2 ? (turnover / 0.2) * 60 : turnover <= 5 ? 100 : clamp(100 - ((turnover - 5) / 15) * 60, 40);
  const score = 0.6 * depth + 0.4 * turn;
  const reasons = [`${compactUsd(liq)} liquidity in the pool`, `24h volume is ${turnover.toFixed(1)}x liquidity${turnover > 5 ? " (high, may include wash trading)" : ""}`];
  return { score: round(score), reasons, turnover: round(turnover, 2) };
}

/**
 * Hard gates: rules that force Avoid whatever the score. For regular tokens these come from the grokbot
 * scanner's "never alert" list. For stocks, active mint or freeze authority and developer holding are not
 * gates (the issuer holds those controls by design); a honeypot flag and extreme concentration still are.
 */
export function gates(feat, cfg) {
  const rules = rulesFor(cfg, feat.kind);
  const s = feat.security;
  const hits = [];
  if (rules.authorities_are_gates && s.mint_authority === "yes") hits.push("Mint authority is still active");
  if (rules.authorities_are_gates && s.freeze_authority === "yes") hits.push("Freeze authority is still active");
  if (String(s.is_honeypot).toLowerCase() === "yes") hits.push("Flagged as a honeypot");
  const top10 = s.top10_pct_ex_lp ?? s.top10_pct;
  const lim = rules.top10_pct_ex_lp.gate;
  if (lim && top10 !== null && top10 > lim) hits.push(`Top 10 holders own ${top10.toFixed(1)}% (limit ${lim}%)`);
  if (rules.max_developer_pct && s.developer_pct !== null && s.developer_pct > rules.max_developer_pct) hits.push(`Developer holds ${s.developer_pct.toFixed(1)}% (limit ${rules.max_developer_pct}%)`);
  return hits;
}

/** Score one candidate and make the Buy / Watch / Avoid call. Pure: same features + config, same result. */
export function scoreCandidate(feat, cfg) {
  const rules = rulesFor(cfg, feat.kind);
  const parts = {
    safety: safetyScore(feat.security, rules, feat.kind),
    smart_money: smartScore(feat.smart, rules, feat.kind, feat.symbol),
    momentum: momentumScore(feat.momentum, rules),
    liquidity: liquidityScore(feat.market),
  };
  const w = cfg.weights;
  const totalW = Object.keys(parts).reduce((s, k) => s + (Number(w[k]) || 0), 0) || 1;
  const score = Math.round(Object.keys(parts).reduce((s, k) => s + parts[k].score * (Number(w[k]) || 0), 0) / totalW);
  const blocked = gates(feat, cfg);
  const t = cfg.thresholds;
  const decision = blocked.length ? "Avoid" : score >= t.buy ? "Buy" : score >= t.watch ? "Watch" : "Avoid";
  const rule = blocked.length
    ? `Gate: ${blocked[0]}`
    : decision === "Buy" ? `Score ${score} is at or above the Buy line (${t.buy})`
    : decision === "Watch" ? `Score ${score} is between the Watch line (${t.watch}) and the Buy line (${t.buy})`
    : `Score ${score} is under the Watch line (${t.watch})`;
  return { ...feat, score, decision, rule, gates: blocked, parts };
}

const RANK = { Buy: 0, Watch: 1, Avoid: 2 };

/** Score every candidate. Sorted Buy first, then Watch, then Avoid, highest score first within each. */
export function scoreAll(features, cfg) {
  return features.map((x) => scoreCandidate(x, cfg)).sort((a, b) => RANK[a.decision] - RANK[b.decision] || b.score - a.score);
}

// ---------------------------------------------------------------------------------------------
// 5. Alert: the Telegram message (HTML parse mode), format adapted from the grokbot scanner
// ---------------------------------------------------------------------------------------------

const htmlEsc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const ICON = { Buy: "🟢", Watch: "🟡", Avoid: "🔴" };
const PART_NAME = { safety: "Safety", smart_money: "Smart money", momentum: "Momentum", liquidity: "Liquidity" };

/** The exact text sent with Telegram's sendMessage (parse_mode HTML). */
export function telegramText(c, { when } = {}) {
  const mk = c.market;
  const lines = [
    `${ICON[c.decision]} <b>${c.decision.toUpperCase()} · ${htmlEsc(c.symbol)}</b>  score ${c.score}/100`,
    `${htmlEsc(c.name ? c.name + " · " : "")}${c.kind === "stock" ? "tokenized stock · " : ""}${htmlEsc(mk.pool_name)} · ${htmlEsc(c.dex)} · Solana`,
    `Liq ${compactUsd(mk.liquidity_usd)} · Vol 24h ${compactUsd(mk.volume_h24_usd)} · 24h ${signed(mk.price_change_h24)}`,
    "",
    `<b>Why</b>`,
    ...Object.entries(c.parts).map(([k, p]) => `• ${PART_NAME[k]} ${p.score}: ${htmlEsc(p.reasons[0])}`),
    `• Rule: ${htmlEsc(c.rule)}`,
    "",
    `CA: <code>${htmlEsc(c.token)}</code>`,
    `<a href="https://www.geckoterminal.com/solana/pools/${htmlEsc(c.pool)}">Chart</a>` +
      (c.security.coingecko_coin_id ? ` · <a href="https://www.coingecko.com/en/coins/${htmlEsc(c.security.coingecko_coin_id)}">Coingecko</a>` : ""),
    "",
    `<i>Reference build. Recipe score, not a Coingecko field. Not financial advice.${when ? " " + htmlEsc(when) : ""}</i>`,
  ];
  return lines.join("\n");
}

/** The sendMessage request body. chat_id comes from your env (TELEGRAM_CHAT_ID). */
export function telegramPayload(c, chatId, opts) {
  return { chat_id: chatId, text: telegramText(c, opts), parse_mode: "HTML", disable_web_page_preview: true };
}

/** One decision-log entry (the live runner appends these to decisions.jsonl). */
export function logEntry(c, at) {
  return {
    at,
    token: c.token,
    symbol: c.symbol,
    kind: c.kind,
    pool: c.pool,
    decision: c.decision,
    score: c.score,
    parts: Object.fromEntries(Object.entries(c.parts).map(([k, p]) => [k, p.score])),
    rule: c.rule,
    reasons: Object.values(c.parts).flatMap((p) => p.reasons),
  };
}
