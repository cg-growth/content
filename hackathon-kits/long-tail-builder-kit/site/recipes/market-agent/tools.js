// 24/7 market agent: the agent's tools, shared by three runtimes.
//
//   - the browser (live panel in app.js), where Coingecko calls go through cgGet() and the kit proxy
//   - record/market-agent.mjs, which records the hosted demo's runs from the kit proxy
//   - runner/agent.js, the 24/7 version you run on a schedule with your own keys
//
// Each runtime passes two adapters:
//   cg(path, params, { xray, trim })   -> { id, data }   GET a Coingecko API path (throws { status, id } on HTTP errors)
//   rpc(method, params, { xray, trim }) -> { id, data }  call the Solana JSON-RPC
// and gets back handlers keyed by tool name. `id` is the call id ("c4") that the brief cites, so every
// number the agent writes can link back to the call it came from. `trim` shrinks a response for logs.

export const SOL_MINT = "So11111111111111111111111111111111111111112";
const TOKEN_PROGRAMS = ["TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA", "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"];
const MULTI_MAX = 50; // tokens/multi takes up to 50 addresses on Analyst and above
const MAX_MINTS = 150; // spam-heavy wallets hold thousands of dust tokens; price the first 150 accounts only

/**
 * The tool registry: one definition per tool, in Anthropic Messages format (strict JSON schema).
 * providers.js translates it for OpenAI and OpenRouter (function tools) and Gemini (functionDeclarations).
 */
export const TOOL_DEFS = [
  {
    name: "get_wallet_holdings",
    description: "Solana wallet holdings, priced. Reads balances from the Solana RPC, then Coingecko onchain token data (price, Coingecko coin ID) and 24h change. Only tokens listed on Coingecko (with a coin ID) are valued. Returns holdings sorted by USD value, each with the call ids behind its numbers.",
    input_schema: { type: "object", properties: { address: { type: "string", description: "Solana wallet address (base58)" } }, required: ["address"], additionalProperties: false },
  },
  {
    name: "get_news",
    description: "Latest crypto news from Coingecko, 20 per page, newest first. Each item has related_coin_ids (Coingecko coin IDs) for linking headlines to holdings. Pass coin_id to get one coin's news, or an empty string for all news.",
    input_schema: { type: "object", properties: { page: { type: "integer", description: "1 to 5" }, coin_id: { type: "string", description: "Coingecko coin ID, or empty string for all" } }, required: ["page", "coin_id"], additionalProperties: false },
  },
  {
    name: "get_insights",
    description: "Latest short coin insights from Coingecko, 20 per page, with related_coin_ids. May be unavailable on some API plans; if so, carry on without it.",
    input_schema: { type: "object", properties: { page: { type: "integer", description: "1 to 3" }, coin_id: { type: "string", description: "Coingecko coin ID, or empty string for all" } }, required: ["page", "coin_id"], additionalProperties: false },
  },
  {
    name: "get_trending",
    description: "Coins trending in Coingecko searches over the last 24 hours, with market cap rank, price and 24h change.",
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "get_top_movers",
    description: "Top 10 gainers and losers among coins ranked in the top 1000 by market cap, for a time window.",
    input_schema: { type: "object", properties: { duration: { type: "string", enum: ["1h", "24h", "7d", "14d", "30d"] } }, required: ["duration"], additionalProperties: false },
  },
  {
    name: "get_global",
    description: "Whole crypto market: total market cap, 24h volume, 24h market cap change and dominance of the largest coins.",
    input_schema: { type: "object", properties: {}, required: [], additionalProperties: false },
  },
  {
    name: "get_price_since",
    description: "How a coin's USD price has moved since a timestamp (for example a headline's posted_at): price then, price now and the % change. Uses Coingecko's historical chart (5-minute points within the last day).",
    input_schema: { type: "object", properties: { coin_id: { type: "string" }, since: { type: "string", description: "ISO 8601 timestamp" } }, required: ["coin_id", "since"], additionalProperties: false },
  },
  {
    name: "get_price_history",
    description: "USD price history for up to 8 Coingecko coin IDs over the last 1 to 7 days (about 48 points each). Use it on the wallet's largest holdings so the page can chart the portfolio's value over time.",
    input_schema: { type: "object", properties: { coin_ids: { type: "array", items: { type: "string" } }, days: { type: "integer", description: "1 to 7" } }, required: ["coin_ids", "days"], additionalProperties: false },
  },
  {
    name: "get_coin_prices",
    description: "Current USD price, market cap and 24h change for up to 50 Coingecko coin IDs.",
    input_schema: { type: "object", properties: { coin_ids: { type: "array", items: { type: "string" } } }, required: ["coin_ids"], additionalProperties: false },
  },
  {
    name: "get_wallet_pnl",
    description: "All-time realized and unrealized PnL of a wallet's onchain trades on Solana, with the top tokens by realized PnL. Wallets that never swapped onchain (custody or exchange wallets) return zero.",
    input_schema: { type: "object", properties: { address: { type: "string" } }, required: ["address"], additionalProperties: false },
  },
].map((t) => ({ ...t, strict: true }));

// keep about `max` evenly spaced points (always the first and last) so charts stay small
export function downsample(points = [], max = 48) {
  if (points.length <= max) return points;
  const step = (points.length - 1) / (max - 1);
  return Array.from({ length: max }, (_, i) => points[Math.round(i * step)]);
}
const pt = ([t, p]) => [t, Math.round(p * 1e8) / 1e8];

const n = (v) => (v === null || v === undefined || v === "" ? null : Number(v));
const round = (v, d = 2) => (v === null || Number.isNaN(v) ? null : Math.round(v * 10 ** d) / 10 ** d);

export function createTools({ cg, rpc }) {
  return {
    async get_wallet_holdings({ address }) {
      let balCall;
      try {
        balCall = await rpc("getBalance", [address], { xray: "holdings", trim: (r) => ({ lamports: r?.value }) });
      } catch (e) {
        // the browser adapter marks RPC failures it can't fix (rate limited, route unreachable) as soft:
        // the agent then carries on without balances instead of failing the run
        if (!e.soft) throw e;
        return { address, network: "solana", balances_unavailable: true, warning: `${e.message} No wallet balances this run.`, instruction: "Answer from market data only, and say that the wallet's balances were unavailable.", total_value_usd: null, listed_tokens: 0, holdings: [], call_ids: { sol_balance: e.id } };
      }
      const sol = (balCall.data?.value ?? 0) / 1e9;
      const amounts = {};
      const accountCalls = [];
      let accountsError = null;
      for (const programId of TOKEN_PROGRAMS) {
        let c;
        try {
          c = await rpc("getTokenAccountsByOwner", [address, { programId }, { encoding: "jsonParsed" }], {
            xray: "holdings",
            trim: (r) => ({ accounts: (r?.value || []).length, nonzero: (r?.value || []).map((x) => x.account.data.parsed.info).filter((i) => Number(i.tokenAmount.uiAmount) > 0).slice(0, 60).map((i) => ({ mint: i.mint, amount: i.tokenAmount.uiAmount })) }),
          });
        } catch (e) {
          // some keyless RPCs refuse this method; carry on with SOL only and say so
          accountCalls.push(e.id);
          accountsError = e.message;
          continue;
        }
        accountCalls.push(c.id);
        for (const x of c.data?.value || []) {
          const info = x.account.data.parsed.info;
          const amt = Number(info.tokenAmount.uiAmount);
          if (amt > 0) amounts[info.mint] = (amounts[info.mint] || 0) + amt;
        }
      }
      const allMints = Object.keys(amounts);
      const mints = allMints.slice(0, MAX_MINTS);
      const tokens = {};
      const multiCalls = [];
      for (let i = 0; i < mints.length; i += MULTI_MAX) {
        const chunk = mints.slice(i, i + MULTI_MAX);
        const c = await cg(`/onchain/networks/solana/tokens/multi/${chunk.join(",")}`, {}, {
          xray: "holdings",
          trim: (d) => (d?.data || []).map((t) => ({ address: t.attributes.address, symbol: t.attributes.symbol, coingecko_coin_id: t.attributes.coingecko_coin_id, price_usd: t.attributes.price_usd })),
        });
        multiCalls.push(c.id);
        for (const t of c.data?.data || []) tokens[t.attributes.address] = { ...t.attributes, call: c.id };
      }
      // value listed tokens only (unlisted onchain prices can come from thin pools)
      let rows = Object.entries(amounts)
        .map(([mint, amount]) => ({ mint, amount, t: tokens[mint] }))
        .filter((r) => r.t?.coingecko_coin_id && n(r.t.price_usd))
        .map((r) => ({ symbol: r.t.symbol, name: r.t.name, coin_id: r.t.coingecko_coin_id, mint: r.mint, amount: round(r.amount, 4), price_usd: n(r.t.price_usd), value_usd: round(r.amount * n(r.t.price_usd)), price_call: r.t.call }));
      rows = rows.filter((r) => r.value_usd >= 1);
      const ids = [...new Set(["solana", ...rows.map((r) => r.coin_id)])].slice(0, 50);
      const pc = await cg("/simple/price", { ids: ids.join(","), vs_currencies: "usd", include_24hr_change: "true" }, { xray: "holdings" });
      const solRow = sol > 0 ? [{ symbol: "SOL", name: "Solana", coin_id: "solana", mint: "native", amount: round(sol, 4), price_usd: n(pc.data?.solana?.usd), value_usd: round(sol * (n(pc.data?.solana?.usd) || 0)), price_call: pc.id }] : [];
      rows = [...solRow, ...rows].map((r) => ({
        ...r,
        change_24h_pct: round(n(pc.data?.[r.coin_id]?.usd_24h_change)),
        refs: { amount: r.mint === "native" ? balCall.id : accountCalls.join(","), price: r.price_call, change_24h: pc.id },
      }));
      rows.sort((a, b) => b.value_usd - a.value_usd);
      const total = rows.reduce((s, r) => s + r.value_usd, 0);
      return {
        address,
        network: "solana",
        total_value_usd: round(total),
        listed_tokens: rows.length,
        unlisted_or_unpriced_tokens: allMints.length - (rows.length - solRow.length),
        token_accounts_priced: mints.length,
        ...(accountsError ? { warning: `Token balances unavailable from this Solana RPC (${accountsError}), so only SOL is counted.` } : {}),
        token_accounts_total: allMints.length,
        holdings: rows.slice(0, 25).map(({ price_call, ...r }) => r),
        call_ids: { sol_balance: balCall.id, token_accounts: accountCalls, token_data: multiCalls, prices_24h: pc.id },
      };
    },

    async get_news({ page = 1, coin_id = "" }) {
      const c = await cg("/news", { per_page: 20, page: Math.min(Math.max(1, page), 5), coin_id: coin_id || undefined }, {
        xray: "news",
        trim: (d) => (Array.isArray(d) ? d : []).map(newsItem),
      });
      return { call_id: c.id, items: (Array.isArray(c.data) ? c.data : []).map(newsItem) };
    },

    async get_insights({ page = 1, coin_id = "" }) {
      try {
        const c = await cg("/insights", { per_page: 20, page: Math.min(Math.max(1, page), 3), coin_id: coin_id || undefined }, {
          xray: "news",
          trim: (d) => (Array.isArray(d) ? d : []).map(insightItem),
        });
        return { call_id: c.id, items: (Array.isArray(c.data) ? c.data : []).map(insightItem) };
      } catch (e) {
        if (e.status >= 400 && e.status < 500) return { call_id: e.id, unavailable: true, note: `Insights returned HTTP ${e.status} on this API key, so this run uses news only.` };
        throw e;
      }
    },

    async get_trending() {
      const trim = (d) => (d?.coins || []).map(({ item: i }) => ({ id: i.id, symbol: i.symbol, name: i.name, market_cap_rank: i.market_cap_rank, price_usd: round(n(i.data?.price), 6), change_24h_pct: round(n(i.data?.price_change_percentage_24h?.usd)) }));
      const c = await cg("/search/trending", {}, { xray: "trending", trim });
      return { call_id: c.id, coins: trim(c.data) };
    },

    async get_top_movers({ duration = "24h" }) {
      const key = `usd_${duration}_change`;
      const row = (x) => ({ id: x.id, symbol: String(x.symbol || "").toUpperCase(), name: x.name, market_cap_rank: x.market_cap_rank, price_usd: round(n(x.usd), 6), change_pct: round(n(x[key])) });
      const trim = (d) => ({ top_gainers: (d?.top_gainers || []).slice(0, 10).map(row), top_losers: (d?.top_losers || []).slice(0, 10).map(row) });
      const c = await cg("/coins/top_gainers_losers", { vs_currency: "usd", duration, top_coins: "1000" }, { xray: "movers", trim });
      return { call_id: c.id, duration, ...trim(c.data) };
    },

    async get_global() {
      const trim = (d) => {
        const g = d?.data || {};
        const dom = Object.entries(g.market_cap_percentage || {}).sort((a, b) => b[1] - a[1]).slice(0, 4).map(([k, v]) => ({ symbol: k.toUpperCase(), pct: round(v) }));
        return { total_market_cap_usd: round(n(g.total_market_cap?.usd), 0), total_volume_24h_usd: round(n(g.total_volume?.usd), 0), market_cap_change_24h_pct: round(n(g.market_cap_change_percentage_24h_usd)), dominance: dom, active_coins: g.active_cryptocurrencies, updated_at: g.updated_at ? new Date(g.updated_at * 1000).toISOString() : null };
      };
      const c = await cg("/global", {}, { xray: "market", trim });
      return { call_id: c.id, ...trim(c.data) };
    },

    async get_price_since({ coin_id, since }) {
      const t0 = Math.floor(new Date(since).getTime() / 1000);
      if (!Number.isFinite(t0)) return { error: "since must be an ISO 8601 timestamp" };
      const now = Math.floor(Date.now() / 1000);
      const from = Math.min(t0 - 600, now - 3600);
      const summarize = (d) => {
        const pts = (d?.prices || []).filter((p) => p[0] / 1000 >= t0 - 300);
        const first = pts[0], last = (d?.prices || []).at(-1);
        if (!first || !last) return { points: 0 };
        return { points: pts.length, price_then: round(first[1], 8), then_at: new Date(first[0]).toISOString(), price_now: round(last[1], 8), now_at: new Date(last[0]).toISOString(), change_pct: round(((last[1] - first[1]) / first[1]) * 100), series: downsample(d.prices, 48).map(pt) };
      };
      const c = await cg(`/coins/${encodeURIComponent(coin_id)}/market_chart/range`, { vs_currency: "usd", from, to: now }, { xray: "price-since", trim: summarize });
      return { call_id: c.id, coin_id, since, ...summarize(c.data) };
    },

    async get_price_history({ coin_ids = [], days = 1 }) {
      const d = Math.min(Math.max(1, days), 7);
      const series = {}, change_pct = {}, call_ids = {};
      for (const id of coin_ids.slice(0, 8)) {
        const trim = (r) => ({ points: (r?.prices || []).length, series: downsample(r?.prices || [], 48).map(pt) });
        try {
          const c = await cg(`/coins/${encodeURIComponent(id)}/market_chart`, { vs_currency: "usd", days: d }, { xray: "chart", trim });
          const s = trim(c.data).series;
          series[id] = s;
          call_ids[id] = c.id;
          if (s.length > 1) change_pct[id] = round(((s.at(-1)[1] - s[0][1]) / s[0][1]) * 100);
        } catch (e) {
          call_ids[id] = e.id;
        }
      }
      return { days: d, call_ids, change_pct, series };
    },

    async get_coin_prices({ coin_ids = [] }) {
      const ids = coin_ids.slice(0, 50);
      const c = await cg("/simple/price", { ids: ids.join(","), vs_currencies: "usd", include_market_cap: "true", include_24hr_change: "true" }, { xray: "market" });
      return { call_id: c.id, prices: Object.fromEntries(Object.entries(c.data || {}).map(([k, v]) => [k, { usd: v.usd, market_cap_usd: round(v.usd_market_cap, 0), change_24h_pct: round(v.usd_24h_change) }])) };
    },

    async get_wallet_pnl({ address }) {
      const trim = (d) => {
        const a = d?.data?.attributes || {};
        return {
          total_realized_pnl_usd: round(n(a.total_realized_pnl_usd)), total_unrealized_pnl_usd: round(n(a.total_unrealized_pnl_usd)), tokens_traded: a.total_tokens,
          top_tokens: (a.token_stats || []).slice(0, 10).map((t) => ({ symbol: t.symbol, address: t.address, realized_pnl_usd: round(n(t.realized_pnl_usd)), unrealized_pnl_usd: round(n(t.unrealized_pnl_usd)), buys: t.total_buy_count, sells: t.total_sell_count })),
        };
      };
      const c = await cg(`/onchain/wallets/${address}/pnl`, { networks: "solana", per_page: 20 }, { xray: "pnl", trim });
      return { call_id: c.id, address, ...trim(c.data) };
    },
  };
}

function newsItem(x) {
  return { title: x.title, type: x.type, source: x.source_name, posted_at: x.posted_at, related_coin_ids: x.related_coin_ids || [], url: x.url };
}
function insightItem(x) {
  return { title: x.title, description: x.description, posted_at: x.posted_at, related_coin_ids: x.related_coin_ids || [] };
}

/** System prompt for the live agent (BYOK panel and the 24/7 runner). */
export function systemPrompt({ wallet, now = new Date() } = {}) {
  return `You are a market agent for a Solana wallet. You read Coingecko market data through your tools and explain what matters for the wallet's holdings.

Current time: ${now.toISOString()}.${wallet ? ` The wallet to analyse is ${wallet} on Solana.` : ""}

How to work:
- Call get_wallet_holdings first when the question is about the wallet. Link news to holdings by matching each item's related_coin_ids to the holdings' coin_id values.
- For a headline that touches a holding, use get_price_since with the headline's posted_at to say how the coin moved since.
- When the question is about the wallet, also call get_price_history (days 1) for its 6 largest holdings, so the page can chart the portfolio.
- Read at most 3 pages of news. If insights are unavailable, carry on with news only.
- Make as few tool calls as you need, and run independent calls in parallel.

Grounding rule (required): every number you write must come from a tool result. Wrap each number in a citation of the call id(s) it came from, in this exact form: {{c4|$1.2M}} or {{c2,c5|3 holdings}}. Call ids are in each tool result (call_id, call_ids or refs). If you computed a number from several calls (a sum or a % move), cite all of them. Never state a number you cannot cite.

Write the answer as a short brief: one plain sentence that answers the question, then 2 to 5 bullet lines starting with "- ". No headings. Under 170 words. Plain English, no hype, no em dashes, write "Coingecko" with a lowercase g. Bold coin symbols with **SYMBOL**. This is information, not financial advice, so do not tell the user to buy or sell.`;
}

/**
 * Portfolio value over time from a holdings result and a price history result:
 * each covered holding's current balance times its price at each point. Used for the 24h portfolio chart.
 */
export function portfolioSeries(holdings, history) {
  if (!holdings?.holdings?.length || !history?.series) return null;
  const rows = holdings.holdings.filter((h) => history.series[h.coin_id]?.length > 1);
  if (!rows.length) return null;
  const near = (s, t) => {
    let best = s[0];
    for (const p of s) if (Math.abs(p[0] - t) < Math.abs(best[0] - t)) best = p;
    return best[1];
  };
  const base = history.series[rows[0].coin_id];
  const series = base.map(([t]) => [t, Math.round(rows.reduce((sum, h) => sum + h.amount * near(history.series[h.coin_id], t), 0) * 100) / 100]);
  const covered = rows.reduce((s, h) => s + h.value_usd, 0);
  const start = series[0][1], end = series.at(-1)[1];
  return {
    series, start, end,
    change_pct: Math.round(((end - start) / start) * 10000) / 100,
    coins: rows.map((h) => h.symbol),
    coverage_pct: Math.round((covered / holdings.total_value_usd) * 1000) / 10,
    refs: [...new Set([...rows.map((h) => history.call_ids[h.coin_id]), ...rows.flatMap((h) => String(h.refs.amount).split(","))].filter(Boolean))],
  };
}
