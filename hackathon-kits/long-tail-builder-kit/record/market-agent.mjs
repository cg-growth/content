// Records the hosted demo runs for the 24/7 market agent recipe.
//
//   node record/market-agent.mjs                 # all presets, preset wallet
//   node record/market-agent.mjs news moved      # only some presets
//   WALLET=<solana address> node record/market-agent.mjs
//
// No dependencies (Node 22+, which loads the shared ES module tools.js without a package.json). Coingecko calls go to the hosted kit proxy (KIT_BASE), so no key is needed;
// Solana balances come from the public RPC (SOLANA_RPC). Writes site/recipes/market-agent/data/run-<id>.json
// and data/runs.json.
//
// How the recordings are made: each preset is a fixed sequence of the agent's tool calls (the same tools the
// live agent uses, from site/recipes/market-agent/tools.js). Every call's path, params, status, duration and a
// trimmed response are saved. There is no LLM in the recording step: the brief for each preset is written by
// the compose functions below, strictly from the recorded tool outputs, and every number in it cites the
// call id it came from ({{c4|$1.2M}}). The page replays this file step by step.

import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createTools, portfolioSeries } from "../site/recipes/market-agent/tools.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const OUT = path.join(ROOT, "site/recipes/market-agent/data");
const KIT_BASE = (process.env.KIT_BASE || "https://faint-thicket-5vqq.here.now/api/cg").replace(/\/$/, "");
const RPC = process.env.SOLANA_RPC || "https://api.mainnet-beta.solana.com";
// Preset: a large public Solana wallet that holds SOL plus many listed Solana tokens.
const WALLET = process.env.WALLET || "AVPKzX2QZ8E23SWR728yhMTnnqr9UjAZdgemfaE3qHg5";

const PRESETS = {
  news: "Which of my holdings are in today's news?",
  moved: "What moved my portfolio today?",
  trending: "What's trending that I don't hold?",
  market: "Summarise the market in 3 bullets",
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const qs = (p = {}) => {
  const e = Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return e.length ? "?" + new URLSearchParams(e).toString() : "";
};

// ---------- one recorded run ----------
function newRun(id) {
  const run = { id, question: PRESETS[id], wallet: WALLET, network: "solana", recorded_at: null, steps: [], calls: {}, brief: null };
  let n = 0;

  async function cg(p, params = {}, { xray, trim } = {}) {
    const id = `c${++n}`;
    const shown = p + qs(params);
    for (let attempt = 0; ; attempt++) {
      const t0 = performance.now();
      const res = await fetch(KIT_BASE + shown, { headers: { accept: "application/json" } });
      const ms = Math.round(performance.now() - t0);
      if (res.status === 429 && attempt < 3) { await sleep(5000 * (attempt + 1)); continue; }
      if (!res.ok) {
        const body = (await res.text()).slice(0, 300);
        run.calls[id] = { id, api: "coingecko", method: "GET", path: shown, status: res.status, ms, xray, response: { error: body } };
        const err = new Error(`HTTP ${res.status} for ${shown}`);
        err.status = res.status; err.id = id;
        throw err;
      }
      const data = await res.json();
      run.calls[id] = { id, api: "coingecko", method: "GET", path: shown, status: res.status, ms, xray, response: trim ? trim(data) : data };
      return { id, data };
    }
  }

  async function rpc(method, params, { xray, trim } = {}) {
    const id = `c${++n}`;
    for (let attempt = 0; ; attempt++) {
      const t0 = performance.now();
      const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const ms = Math.round(performance.now() - t0);
      if (res.status === 429 && attempt < 4) { await sleep(3000 * (attempt + 1)); continue; }
      const j = await res.json().catch(() => ({}));
      run.calls[id] = { id, api: "solana-rpc", method: "POST", path: `Solana RPC · ${method}`, status: res.status, ms, xray, response: trim ? trim(j.result) : j.result };
      if (!res.ok || j.error) { const err = new Error(`RPC ${method} failed`); err.status = res.status; err.id = id; throw err; }
      return { id, data: j.result };
    }
  }

  const tools = createTools({ cg, rpc });
  const think = (text) => run.steps.push({ type: "think", text });
  async function use(tool, input) {
    const before = n;
    const out = await tools[tool](input);
    const ids = [];
    for (let i = before + 1; i <= n; i++) ids.push(`c${i}`);
    // the result is what the model would see; the page draws each tool's chart from it
    run.steps.push({ type: "tool", tool, input, calls: ids, result: out });
    return out;
  }
  return { run, think, use };
}

// ---------- formatting for briefs ----------
const R = (ids, text) => `{{${[...new Set([].concat(ids).flat().filter(Boolean).join(",").split(","))].join(",")}|${text}}}`;
function usdC(v) {
  const a = Math.abs(v);
  const s = a >= 1e12 ? (a / 1e12).toFixed(2) + "T" : a >= 1e9 ? (a / 1e9).toFixed(2) + "B" : a >= 1e6 ? (a / 1e6).toFixed(2) + "M" : a >= 1e3 ? (a / 1e3).toFixed(1) + "K" : a >= 1 ? a.toFixed(2) : a.toPrecision(3);
  return (v < 0 ? "-$" : "$") + s;
}
function price(v) {
  return v >= 1 ? "$" + v.toLocaleString("en-US", { maximumFractionDigits: 2 }) : "$" + Number(v).toPrecision(4);
}
const pct = (v) => (v > 0 ? "+" : "") + v.toFixed(2) + "%";
const hhmm = (iso) => new Date(iso).toISOString().slice(11, 16) + " UTC";
const sym = (s) => `**${String(s).toUpperCase()}**`;
const list = (arr) => (arr.length <= 1 ? arr.join("") : arr.slice(0, -1).join(", ") + " and " + arr.at(-1));
const holdingRefs = (H, h) => [h.refs.amount, h.refs.price];

// ---------- presets ----------
// Brief blocks: {p}, {ul}, {note} text with **bold** and {{c1,c2|cited number}};
// visual blocks the page draws as charts: {portfolio}, {headlines}, {bars}, {coins}, {stats}.
const PLANS = {
  async news({ think, use, run }) {
    think("To match news to this wallet I need its holdings and their Coingecko coin IDs, so I'll load those first.");
    const H = await use("get_wallet_holdings", { address: WALLET });
    const held = new Map(H.holdings.map((h) => [h.coin_id, h]));
    const top6 = H.holdings.slice(0, 6);
    think(`The wallet holds ${H.listed_tokens} tokens listed on Coingecko. I'll chart the 6 largest over the last day, then read the latest headlines: three pages of news and the insights feed.`);
    const PH = await use("get_price_history", { coin_ids: top6.map((h) => h.coin_id), days: 1 });
    const items = [];
    for (let p = 1; p <= 3; p++) {
      const N = await use("get_news", { page: p, coin_id: "" });
      N.items.forEach((x) => items.push({ ...x, kind: "news", call: N.call_id }));
    }
    for (let p = 1; p <= 2; p++) {
      const I = await use("get_insights", { page: p, coin_id: "" });
      if (I.unavailable) { think("Insights aren't available on this key, so I'll carry on with news only."); break; }
      I.items.forEach((x) => items.push({ ...x, kind: "insight", source: "Coingecko insight", call: I.call_id }));
    }
    const cutoff = Date.now() - 24 * 3600e3;
    const fresh = (x) => Date.parse(x.posted_at) >= cutoff && (x.kind === "insight" || x.type === "news" || !x.type);
    const scan = () => items.filter(fresh).map((x) => ({ ...x, held: (x.related_coin_ids || []).filter((id) => held.has(id)) })).filter((x) => x.held.length);
    let matched = scan();
    const matchedIds = () => new Set(matched.flatMap((x) => x.held));
    const top = top6.filter((h) => !matchedIds().has(h.coin_id)).slice(0, 3);
    if (top.length) {
      think(`${matchedIds().size ? "Some holdings are in the general feed." : "None of the holdings are in the general feed yet."} I'll also ask for coin-specific news on the largest holdings: ${top.map((h) => h.symbol).join(", ")}.`);
      for (const h of top) {
        const N = await use("get_news", { page: 1, coin_id: h.coin_id });
        N.items.forEach((x) => items.push({ ...x, kind: "news", call: N.call_id }));
      }
      const seen = new Set();
      for (let i = items.length - 1; i >= 0; i--) { if (seen.has(items[i].title)) items.splice(i, 1); else seen.add(items[i].title); }
      matched = scan();
    }
    const byCoin = new Map();
    for (const x of matched) for (const id of x.held) {
      const cur = byCoin.get(id);
      if (!cur || Date.parse(x.posted_at) > Date.parse(cur.latest.posted_at)) byCoin.set(id, { latest: x, count: (cur?.count || 0) + 1 });
      else cur.count++;
    }
    const coins = [...byCoin.keys()].sort((a, b) => held.get(b).value_usd - held.get(a).value_usd).slice(0, 4);
    const moves = {};
    if (coins.length) {
      think(`${byCoin.size} of the holdings are in the last 24 hours of headlines. Checking how each has moved since its latest headline went out.`);
      for (const id of coins) moves[id] = await use("get_price_since", { coin_id: id, since: byCoin.get(id).latest.posted_at });
    }
    const multi = matched.filter((x) => x.held.length >= 2).sort((a, b) => b.held.length - a.held.length)[0];
    const multiMoves = {};
    if (multi) {
      for (const id of multi.held) {
        multiMoves[id] = moves[id]?.since === multi.posted_at ? moves[id] : await use("get_price_since", { coin_id: id, since: multi.posted_at });
      }
    }
    think("Writing the brief, with each number linked to the call it came from.");

    const newsCalls = [...new Set(items.map((x) => x.call))];
    const matchedHold = [...byCoin.keys()].map((id) => held.get(id));
    const mv = matchedHold.reduce((s, h) => s + h.value_usd, 0);
    const holdCalls = [H.call_ids.token_accounts, H.call_ids.token_data, H.call_ids.prices_24h, H.call_ids.sol_balance];
    const blocks = [];
    if (!matchedHold.length) {
      blocks.push({ p: `None of the wallet's ${R(holdCalls, H.listed_tokens + " listed holdings")} appear in the last 24 hours of Coingecko news.` });
    } else {
      blocks.push({ p: `${R(newsCalls, String(matchedHold.length))} of the wallet's holdings appear in the last 24 hours of Coingecko news${run.steps.some((s) => s.tool === "get_insights") ? " and insights" : ""}. Together they're worth ${R(holdCalls, usdC(mv))}, ${R(holdCalls, ((mv / H.total_value_usd) * 100).toFixed(1) + "%")} of the wallet's ${R(holdCalls, usdC(H.total_value_usd))}.` });
      if (multi) {
        const hs = multi.held.map((id) => held.get(id));
        const v = hs.reduce((s, h) => s + h.value_usd, 0);
        const w = hs.reduce((s, h) => s + h.value_usd * (multiMoves[h.coin_id]?.change_pct ?? 0), 0) / v;
        blocks.push({ p: `One headline touches ${R(multi.call, hs.length + " of your holdings")} (${list(hs.map((h) => sym(h.symbol)))}): “${multi.title}” (${multi.source}, ${R(multi.call, hhmm(multi.posted_at))}). They're worth ${R(hs.flatMap((h) => holdingRefs(H, h)), usdC(v))} together and are ${R(hs.map((h) => multiMoves[h.coin_id].call_id), (w < 0 ? "down " : "up ") + Math.abs(w).toFixed(2) + "%")} since it was posted, weighted by value.` });
      }
      blocks.push({
        headlines: coins.map((id) => {
          const h = held.get(id), x = byCoin.get(id).latest, m = moves[id];
          return {
            symbol: h.symbol, coin_id: id, title: x.title, source: x.source, url: x.url || null,
            held: R(holdingRefs(H, h), usdC(h.value_usd)),
            time: R(x.call, hhmm(x.posted_at)),
            posted_at: x.posted_at,
            move: m?.points ? { change: R(m.call_id, pct(m.change_pct)), change_pct: m.change_pct, from: R(m.call_id, price(m.price_then)), to: R(m.call_id, price(m.price_now)), series: m.series } : null,
          };
        }),
      });
      const quiet = H.holdings.filter((h) => !byCoin.has(h.coin_id)).slice(0, 4);
      if (quiet.length) blocks.push({ p: `Not in today's news: ${quiet.map((h) => sym(h.symbol)).join(", ")}, worth ${R(quiet.flatMap((h) => holdingRefs(H, h)), usdC(quiet.reduce((s, h) => s + h.value_usd, 0)))} combined.` });
    }
    const P = portfolioSeries(H, PH);
    if (P) blocks.push({ portfolio: { ...P, label: `Top ${P.coins.length} holdings, 24h`, change: R(P.refs, pct(P.change_pct)), end_label: R(P.refs, usdC(P.end)) } });
    blocks.push({ note: "Moves are measured on Coingecko's price chart from each headline's timestamp. Information only, not financial advice." });
    return { blocks };
  },

  async moved({ think, use }) {
    think("I'll price the wallet with 24-hour changes, chart its largest holdings over the day, then compare it with the whole market and today's biggest movers.");
    const H = await use("get_wallet_holdings", { address: WALLET });
    const PH = await use("get_price_history", { coin_ids: H.holdings.slice(0, 6).map((h) => h.coin_id), days: 1 });
    const G = await use("get_global", {});
    const M = await use("get_top_movers", { duration: "24h" });
    think("Working out how much each holding added or took away over the last 24 hours, from its value now and its 24h change.");
    const rows = H.holdings.filter((h) => h.change_24h_pct !== null).map((h) => ({ ...h, usd: h.value_usd - h.value_usd / (1 + h.change_24h_pct / 100) }));
    const total = rows.reduce((s, h) => s + h.usd, 0);
    const p = (total / (H.total_value_usd - total)) * 100;
    const all = [H.call_ids.sol_balance, H.call_ids.token_accounts, H.call_ids.token_data, H.call_ids.prices_24h];
    const drags = rows.filter((h) => h.usd < 0).sort((a, b) => a.usd - b.usd).slice(0, 3);
    const lifts = rows.filter((h) => h.usd > 0).sort((a, b) => b.usd - a.usd).slice(0, 3);
    const heldIds = new Set(H.holdings.map((h) => h.coin_id));
    const inMovers = [...M.top_gainers, ...M.top_losers].filter((x) => heldIds.has(x.id));
    const g = G.market_cap_change_24h_pct;
    const P = portfolioSeries(H, PH);
    const bar = (h) => ({ symbol: h.symbol, value: Math.round(h.usd), label: R([h.refs.amount, h.refs.price, h.refs.change_24h], (h.usd < 0 ? "-" : "+") + usdC(Math.abs(h.usd))), sub: R(h.refs.change_24h, pct(h.change_24h_pct)) });
    const blocks = [
      { p: `The wallet's listed holdings are worth ${R(all, usdC(H.total_value_usd))}, ${R(all, (total < 0 ? "down " : "up ") + usdC(Math.abs(total)))} (${R(all, pct(p))}) over 24 hours. The total crypto market cap moved ${R(G.call_id, pct(g))} in the same window, so the wallet did ${p > g ? "better" : "worse"} than the market.` },
      ...(P ? [{ portfolio: { ...P, label: `Top ${P.coins.length} holdings, 24h`, change: R(P.refs, pct(P.change_pct)), end_label: R(P.refs, usdC(P.end)) } }] : []),
      { bars: [...lifts, ...drags.slice().reverse()].map(bar), label: "Biggest contributions, 24h" },
      { p: inMovers.length
          ? `In today's top movers: ${inMovers.map((x) => `${sym(x.symbol)} ${R(M.call_id, pct(x.change_pct))}`).join(", ")}.`
          : `None of the holdings are in today's top 10 gainers or losers. The top gainer is ${sym(M.top_gainers[0].symbol)}, ${R(M.call_id, pct(M.top_gainers[0].change_pct))}.` },
      { note: "Each holding's contribution is its 24h change applied to its value now, so trades made during the day aren't counted. The chart uses current balances. Information only, not financial advice." },
    ];
    return { blocks };
  },

  async trending({ think, use }) {
    think("First the wallet, so I know what it already holds.");
    const H = await use("get_wallet_holdings", { address: WALLET });
    think("Now what people are searching for on Coingecko, plus today's top gainers for a second view.");
    const T = await use("get_trending", {});
    const M = await use("get_top_movers", { duration: "24h" });
    const heldIds = new Set(H.holdings.map((h) => h.coin_id));
    const notHeld = T.coins.filter((c) => !heldIds.has(c.id));
    const heldTrend = T.coins.filter((c) => heldIds.has(c.id));
    const gainersNotHeld = M.top_gainers.filter((c) => !heldIds.has(c.id) && !T.coins.some((t) => t.id === c.id)).slice(0, 3);
    think(`${notHeld.length} of the ${T.coins.length} trending coins aren't in the wallet. Listing them with their moves.`);
    const all = [H.call_ids.token_accounts, H.call_ids.token_data];
    const coin = (c, call, chg) => ({ symbol: c.symbol, name: c.name, change_pct: chg, rank: c.market_cap_rank ? R(call, "#" + c.market_cap_rank) : null, change: chg !== null && chg !== undefined ? R(call, pct(chg)) : null });
    const blocks = [
      { p: `${R([T.call_id, ...all], String(notHeld.length))} of the ${R(T.call_id, String(T.coins.length))} coins trending in Coingecko searches today aren't held here.${heldTrend.length ? ` The wallet already holds ${list(heldTrend.map((c) => sym(c.symbol)))}.` : ""}` },
      { coins: notHeld.slice(0, 7).map((c) => coin(c, T.call_id, c.change_24h_pct)), label: "Trending, not held · 24h change" },
    ];
    if (gainersNotHeld.length) {
      blocks.push({ p: `Not trending but moving: ${list(gainersNotHeld.map((c) => sym(c.symbol)))} are among today's top gainers, and the wallet holds none of them.` });
      blocks.push({ coins: gainersNotHeld.map((c) => coin(c, M.call_id, c.change_pct)), label: "Top gainers, not held · 24h change" });
    }
    blocks.push({ note: "Trending means search interest on Coingecko, not quality. Information only, not financial advice." });
    return { blocks };
  },

  async market({ think, use }) {
    think("This one doesn't need the wallet. I'll pull the global market numbers, today's movers, what's trending and the latest headlines.");
    const G = await use("get_global", {});
    const M = await use("get_top_movers", { duration: "24h" });
    const T = await use("get_trending", {});
    const N = await use("get_news", { page: 1, coin_id: "" });
    think("Counting which coins come up most in the latest headlines, then writing three bullets.");
    const counts = {};
    N.items.forEach((x) => (x.related_coin_ids || []).forEach((id) => (counts[id] = (counts[id] || 0) + 1)));
    const [topCoin, topCount] = Object.entries(counts).sort((a, b) => b[1] - a[1])[0] || [];
    const coinName = (id) => [...T.coins, ...M.top_gainers, ...M.top_losers].find((c) => c.id === id)?.name || id.split("-").map((w) => w[0].toUpperCase() + w.slice(1)).join(" ");
    const headline = N.items.find((x) => (x.related_coin_ids || []).includes(topCoin)) || N.items[0];
    const dom = G.dominance.slice(0, 2);
    const blocks = [
      { stats: [
        { label: "Total market cap", value: R(G.call_id, usdC(G.total_market_cap_usd)) },
        { label: "24h change", value: R(G.call_id, pct(G.market_cap_change_24h_pct)), tone: G.market_cap_change_24h_pct < 0 ? "down" : "up" },
        { label: "24h volume", value: R(G.call_id, usdC(G.total_volume_24h_usd)) },
        { label: `${dom[0].symbol} dominance`, value: R(G.call_id, dom[0].pct.toFixed(1) + "%") },
      ] },
      { ul: [
        `Total crypto market cap is ${R(G.call_id, usdC(G.total_market_cap_usd))}, ${R(G.call_id, pct(G.market_cap_change_24h_pct))} in 24 hours. ${dom.map((d) => `${d.symbol} is ${R(G.call_id, d.pct.toFixed(1) + "%")}`).join(" and ")} of it.`,
        `Biggest moves among the top 1,000 coins: ${sym(M.top_gainers[0].symbol)} ${R(M.call_id, pct(M.top_gainers[0].change_pct))} and ${sym(M.top_gainers[1].symbol)} ${R(M.call_id, pct(M.top_gainers[1].change_pct))} up, ${sym(M.top_losers[0].symbol)} ${R(M.call_id, pct(M.top_losers[0].change_pct))} down. Most searched on Coingecko: ${list(T.coins.slice(0, 3).map((c) => sym(c.symbol)))}.`,
        topCoin
          ? `In the news, ${coinName(topCoin)} comes up in ${R(N.call_id, String(topCount))} of the last ${R(N.call_id, String(N.items.length))} headlines, more than any other coin. Latest: “${headline.title}” (${headline.source}).`
          : `Latest headline: “${headline.title}” (${headline.source}).`,
      ] },
      { coins: [...M.top_gainers.slice(0, 3), ...M.top_losers.slice(0, 3)].map((c) => ({ symbol: c.symbol, name: c.name, change_pct: c.change_pct, rank: c.market_cap_rank ? R(M.call_id, "#" + c.market_cap_rank) : null, change: R(M.call_id, pct(c.change_pct)) })), label: "Top gainers and losers · 24h" },
      { note: "Information only, not financial advice." },
    ];
    return { blocks };
  },
};

// ---------- main ----------
const want = process.argv.slice(2).filter((a) => PRESETS[a]);
const ids = want.length ? want : Object.keys(PRESETS);
await mkdir(OUT, { recursive: true });
const index = { wallet: WALLET, network: "solana", runs: [] };
for (const id of ids) {
  const ctx = newRun(id);
  process.stdout.write(`recording ${id} ... `);
  const t0 = Date.now();
  const { blocks } = await PLANS[id](ctx);
  ctx.run.recorded_at = new Date().toISOString();
  ctx.run.duration_ms = Date.now() - t0;
  ctx.run.brief = blocks;
  await writeFile(path.join(OUT, `run-${id}.json`), JSON.stringify(ctx.run, null, 1));
  console.log(`${Object.keys(ctx.run.calls).length} calls, ${ctx.run.duration_ms} ms`);
  for (const b of blocks) console.log("   ", JSON.stringify(b));
}
// keep entries for presets not re-recorded this time
const { readFile } = await import("node:fs/promises");
for (const id of Object.keys(PRESETS)) {
  try {
    const r = JSON.parse(await readFile(path.join(OUT, `run-${id}.json`), "utf8"));
    index.runs.push({ id, question: r.question, file: `run-${id}.json`, recorded_at: r.recorded_at, calls: Object.keys(r.calls).length });
  } catch { /* not recorded yet */ }
}
await writeFile(path.join(OUT, "runs.json"), JSON.stringify(index, null, 1));
console.log(`wrote ${path.relative(ROOT, OUT)}/runs.json`);
