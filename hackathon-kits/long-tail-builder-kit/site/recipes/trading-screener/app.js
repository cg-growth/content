// Screener with a decision log: recipe app (vanilla ES module, no build step).
//
// The hosted demo replays a recorded run (data/run.json, made by record/trading-screener.mjs).
// Every call goes into the X-ray call log as it replays. Scoring runs here in the browser with the
// same score.js the live runner uses, so the sliders re-score the recorded candidates instantly.
// No network calls besides the bundled files, so it also runs inside a Claude artifact.

import { loadJSON, replayCall, usd, num, shortAddr, esc } from "../../shared/cg.js";
import { mountXray } from "../../shared/xray.js";
import * as S from "./score.js";

const $ = (sel) => document.querySelector(sel);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;
const clone = (o) => JSON.parse(JSON.stringify(o));
const money = (v) => (v === null || v === undefined || Number.isNaN(Number(v)) ? "n/a" : usd(v, { compact: true }));
const pctTxt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(Number(v)) ? "n/a" : (v > 0 ? "+" : "") + Number(v).toFixed(d) + "%");

const PART = { safety: "Safety", smart_money: "Smart money", momentum: "Momentum", liquidity: "Liquidity" };
const STANCE = { accumulating: "Accumulating", holding: "Holding", exited: "Exited" };
const LABEL = { proven_trader: "Proven", profitable: "Profitable", unprofitable: "Unprofitable", high_churn: "High churn", unreliable: "Unreliable" };

const DOCS = {
  issuer: ["/rwas/issuers/{id}", "https://docs.coingecko.com/reference/rwas-issuers-id"],
  markets: ["/coins/markets", "https://docs.coingecko.com/reference/coins-markets"],
  multi: ["/tokens/multi/{addresses}", "https://docs.coingecko.com/reference/tokens-data-contract-addresses"],
  megafilter: ["/onchain/pools/megafilter", "https://docs.coingecko.com/reference/pools-megafilter"],
  info: ["/tokens/{address}/info", "https://docs.coingecko.com/reference/token-info-contract-address"],
  holders: ["/tokens/{address}/top_holders", "https://docs.coingecko.com/reference/top-token-holders-token-address"],
  traders: ["/tokens/{address}/top_traders", "https://docs.coingecko.com/reference/top-token-traders-token-address"],
  pnl: ["/wallets/{address}/pnl", "https://docs.coingecko.com/reference/wallet-pnl"],
};
const ep = (k) => `<a class="ts-ep" href="${DOCS[k][1]}" target="_blank" rel="noopener"><code>${esc(DOCS[k][0])}</code></a>`;

const TOUR = [
  { id: "screen", body: "Two lanes. The RWA endpoints list the tokenized stocks on Solana and one multi-token call returns their pools. Megafilter screens regular tokens by liquidity, volume, age, activity and GT Score." },
  { id: "security", body: "Token Info gives the GT Score, mint and freeze authority, holders and developer share. Top Holders takes the LP out of the top 10 share. A stock token is judged by its own rules in config.json." },
  { id: "smart-money", body: "Top Traders shows who made money on the token and whether they are still in. Wallet PnL checks each wallet's lifetime record on Solana. The card reads it as, for example, smart money is net buying TSLAx." },
  { id: "momentum", body: "Buyers vs sellers and volume from m5 to h24 come with the pool rows, so momentum costs no extra calls." },
  { id: "scoring", body: "The recipe's own 0 to 100 score, weighted in config.json. Gates force Avoid whatever the score." },
  { id: "decisions", body: "Each Buy, Watch or Avoid with the rule that fired and its reasons. The live runner appends the same entries to decisions.jsonl." },
  { id: "telegram", body: "The message the live runner posts with your own Telegram bot. This page only previews it." },
];

const PROMPTS = [
  "Add the Ondo and Backpack stock issuers to the stock lane in config.json, and tag each pick with its issuer so the same company's tokens can be compared.",
  "Add a Solana RPC check that the LP tokens are burned or locked, and make it a hard gate in score.js.",
  "Track each Buy as a paper position: record the entry price from the pool, mark it every run, and post the paper PnL to Telegram once a day.",
  "Swap the smart-money step for my own wallet list: score a token higher when wallets I follow hold it.",
  "Compare each stock token's pool price with the underlying stock's last close and flag a gap above 1% when the US market is open.",
];

const st = {
  run: null,
  base: null, // config at record time
  cfg: null, // current (slider) config
  features: [],
  scored: [],
  selected: null,
  alertWatch: false,
  playId: 0,
  started: false,
  replayed: new Set(), // call indexes already put in the X-ray log this pass
  logos: {},
};

main().catch((err) => {
  console.error(err);
  $("#ts-stats").textContent = "Couldn't load the recording";
  $("#ts-now").textContent = String(err.message || err);
});

async function main() {
  const [run, spec] = await Promise.all([loadJSON("./data/run.json"), loadJSON("./xray.json")]);
  st.run = run;
  st.base = clone(run.config);
  st.cfg = clone(run.config);
  st.logos = run.logos || {};

  const R = (i) => (i === null || i === undefined ? null : run.calls[i]?.response ?? null);
  const mf = R(run.screen_call);
  const ss = run.stock_screen || {};
  const multi = R(ss.multi);
  st.shots = { mf, multi, issuer: R(ss.issuer), markets: R(ss.markets) };
  st.features = run.candidates.map((c) =>
    S.extractFeatures(
      {
        candidate: c.candidate,
        pool: S.poolFor([mf, multi], c.candidate.pool),
        info: R(c.calls.info),
        holders: R(c.calls.holders),
        traders: R(c.calls.traders),
        pnls: Object.fromEntries(Object.entries(c.calls.pnls).map(([w, i]) => [w, R(i)])),
      },
      st.cfg,
    ),
  );

  const when = new Date(run.recorded_at);
  st.whenText = when.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";
  $("#ts-recorded").textContent = `Recorded ${st.whenText}`;
  const nStocks = st.features.filter((f) => f.kind === "stock").length;
  $("#ts-stats").textContent = `${run.calls.length} Coingecko calls · ${nStocks} tokenized stocks and ${st.features.length - nStocks} tokens`;

  renderScreen();
  renderChecks();
  renderControls();
  renderEndpoints(spec);
  renderPrompts();
  rescore();

  mountXray({ spec, tour: TOUR });
  // The tour and the X-ray need every element on screen, so jump to the end of the replay first.
  document.addEventListener("click", (e) => { if (e.target.closest('[data-xr="tour"], [data-xr="toggle"]')) finish(); }, true);

  $("#ts-replay").disabled = $("#ts-skip").disabled = false;
  $("#ts-replay").addEventListener("click", () => play());
  $("#ts-skip").addEventListener("click", () => finish());
  document.addEventListener("click", onPick);

  setStage(null);
  const io = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) { io.disconnect(); if (!st.started) play(); }
  }, { threshold: 0.15 });
  io.observe($("#demo"));
}

// ---------------------------------------------------------------------------------------------
// replay
// ---------------------------------------------------------------------------------------------

const STAGES = ["screen", "checks", "score", "decide", "alert"];

function setStage(current) {
  const idx = current === "done" ? STAGES.length : STAGES.indexOf(current);
  document.querySelectorAll("#ts-steps li").forEach((li, i) => {
    li.classList.toggle("done", i < idx);
    li.classList.toggle("current", i === idx);
  });
  document.querySelectorAll("[data-stage]").forEach((el) => {
    const i = STAGES.indexOf(el.dataset.stage);
    el.classList.toggle("ts-wait", current !== "done" && (idx < 0 || i > idx));
  });
}

function revealCandidate(ci, on = true) {
  document.querySelectorAll(`[data-ci="${ci}"]`).forEach((el) => el.classList.toggle("ts-hidden", !on));
}

function lastCallOf(c) {
  return Math.max(c.calls.info ?? -1, c.calls.holders ?? -1, c.calls.traders ?? -1, ...Object.values(c.calls.pnls));
}

function emit(call) {
  if (st.replayed.has(call.i)) return;
  st.replayed.add(call.i);
  replayCall({ path: call.path, ms: call.ms, status: call.status, xray: call.xray });
}

async function play() {
  const id = ++st.playId;
  const run = st.run;
  st.started = true;
  st.replayed = new Set();
  if (reduceMotion) return finish();
  run.candidates.forEach((_, ci) => revealCandidate(ci, false));
  $("#ts-screen").classList.add("ts-hidden");
  $("#ts-scatter").classList.add("ts-hidden");
  setStage("screen");
  const lastOf = run.candidates.map(lastCallOf);
  const screenLast = Math.max(run.screen_call, ...Object.values(run.stock_screen || {}).filter((v) => v !== null && v !== undefined));
  for (const call of run.calls) {
    if (id !== st.playId) return;
    emit(call);
    $("#ts-now").textContent = `Call ${call.i + 1} of ${run.calls.length} · GET ${call.path.split("?")[0]}`;
    if (call.i === screenLast) {
      $("#ts-screen").classList.remove("ts-hidden");
      $("#ts-scatter").classList.remove("ts-hidden");
      await sleep(900);
      if (id !== st.playId) return;
      setStage("checks");
    }
    const ci = lastOf.indexOf(call.i);
    if (ci >= 0) revealCandidate(ci);
    await sleep(90);
  }
  for (const stage of ["score", "decide", "alert"]) {
    if (id !== st.playId) return;
    setStage(stage);
    $("#ts-now").textContent = stage === "score" ? "Scoring with score.js" : stage === "decide" ? "Writing the decision log" : "Building the Telegram message";
    await sleep(650);
  }
  if (id === st.playId) done();
}

/** Jump to the end: put any calls not replayed yet into the log, then show everything. */
function finish() {
  if (!st.run) return;
  st.started = true;
  st.playId++;
  st.run.calls.forEach(emit);
  st.run.candidates.forEach((_, ci) => revealCandidate(ci));
  $("#ts-screen").classList.remove("ts-hidden");
  $("#ts-scatter").classList.remove("ts-hidden");
  done();
}

function done() {
  setStage("done");
  $("#ts-now").textContent = `${st.run.calls.length} calls replayed`;
}

// ---------------------------------------------------------------------------------------------
// small visual helpers
// ---------------------------------------------------------------------------------------------

function logo(address, symbol, cls = "") {
  const src = st.logos[address];
  if (src) return `<img class="ts-logo ${cls}" src="${src}" alt="" loading="lazy">`;
  return `<span class="ts-logo ts-initials ${cls}" aria-hidden="true">${esc(String(symbol || "?").slice(0, 3))}</span>`;
}

const decBadge = (c) => `<span class="ts-dec ${c.decision.toLowerCase()}">${c.decision.toUpperCase()} ${c.score}</span>`;

/** Price path from the pool's price_change_percentage fields: the price N ago is price / (1 + change). */
function pricePath(f) {
  const p = f.market.price_usd;
  const fr = f.momentum.frames;
  const keys = ["h24", "h6", "h1", "m30", "m15", "m5"];
  if (!p) return null;
  const pts = keys.map((k) => {
    const ch = fr[k]?.price_change_pct;
    return ch === null || ch === undefined ? null : p / (1 + ch / 100);
  });
  if (pts.some((x) => x === null || !Number.isFinite(x))) return null;
  return [...pts, p];
}

function spark(pts, up) {
  if (!pts) return "";
  const w = 120, h = 36, min = Math.min(...pts), max = Math.max(...pts);
  const xy = pts.map((v, i) => [(i * w) / (pts.length - 1), h - 3 - ((v - min) / (max - min || 1)) * (h - 6)]);
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const color = up ? "var(--green-hi)" : "var(--red)";
  return `<svg class="ts-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-hidden="true"><path d="${line}L${w},${h}L0,${h}Z" fill="${color}" opacity=".14"/><path d="${line}" fill="none" stroke="${color}" stroke-width="1.8" vector-effect="non-scaling-stroke"/></svg>`;
}

function ring(value, max = 100) {
  const v = value === null || value === undefined ? 0 : Math.max(0, Math.min(max, value));
  const r = 15, c = 2 * Math.PI * r, off = c * (1 - v / max);
  const color = v >= 75 ? "var(--green-hi)" : v >= 50 ? "var(--amber)" : "var(--red)";
  return `<svg class="ts-ring" viewBox="0 0 40 40" aria-hidden="true"><circle cx="20" cy="20" r="${r}" fill="none" stroke="var(--surface-2)" stroke-width="5"/><circle cx="20" cy="20" r="${r}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-dasharray="${c.toFixed(2)}" stroke-dashoffset="${off.toFixed(2)}" transform="rotate(-90 20 20)"/></svg>`;
}

function changeCell(v) {
  if (v === null || v === undefined || Number.isNaN(Number(v))) return `<span class="muted">n/a</span>`;
  const n = Number(v);
  return `<span class="${n >= 0 ? "up" : "down"}">${pctTxt(n)}</span>`;
}

// ---------------------------------------------------------------------------------------------
// 1. Screen: scatter chart + table
// ---------------------------------------------------------------------------------------------

/** One row per screened pool, from both lanes: tokenized stocks first, then regular tokens. */
function screenRows() {
  const cfg = st.base;
  const { mf, multi, issuer, markets } = st.shots;
  const picked = new Map(st.run.candidates.map((c, i) => [c.candidate.pool, i]));
  const rows = [];
  if (multi) {
    const ranked = S.rankStockMints(issuer, markets, cfg);
    for (const r of S.stockLane(multi, ranked, cfg).rows) {
      rows.push({ lane: "stock", addr: r.token, sym: r.symbol, name: r.pool_name || r.symbol, dex: r.dex, reserve: r.reserve_usd, vol: r.volume_h24_usd, ch24: r.price_change_h24, status: picked.has(r.pool) ? "pick" : r.status === "pick" ? "cap" : r.status, ci: picked.get(r.pool) });
    }
  }
  const stockMints = new Set([...S.issuerMints(issuer).values()].map((t) => t.mint));
  const byPool = new Map((mf.data || []).map((p) => [p.attributes.address, p]));
  for (const r of S.tokenLane(mf, cfg, stockMints)) {
    const a = byPool.get(r.pool)?.attributes || {};
    rows.push({ lane: "token", addr: r.token, sym: r.symbol, name: a.name || r.symbol, dex: r.dex, reserve: Number(a.reserve_in_usd), vol: Number(a.volume_usd?.h24), ch24: a.price_change_percentage?.h24, status: picked.has(r.pool) ? "pick" : r.status === "pick" ? "cap" : r.status, ci: picked.get(r.pool) });
  }
  return rows;
}

function renderScreen() {
  const p = st.base.screen.params, sc = st.base.stocks;
  const nStock = st.shots.multi ? S.rankStockMints(st.shots.issuer, st.shots.markets, st.base).length : 0;
  $("#ts-screen-copy").innerHTML = `Two lanes feed the same checks. <b>Tokenized stocks:</b> ${ep("issuer")} lists the ${esc(S.issuerLabel(st.base))} tokens with their Solana mints, ${ep("markets")} ranks them by 24h volume, and ${ep("multi")} returns the top pool of the ${nStock} busiest. The ${sc.max_candidates} busiest pools above ${money(sc.floors.reserve_in_usd_min)} liquidity and ${money(sc.floors.h24_volume_usd_min)} volume go on. <b>Tokens:</b> ${ep("megafilter")} returns Solana pools with at least ${money(p.reserve_in_usd_min)} liquidity, ${money(p.h24_volume_usd_min)} 24h volume, ${p.tx_count_min} transactions, ${p.pool_created_hour_min} hours of age and a GT Score of 75 or more. The first ${st.base.screen.max_candidates} distinct tokens go on.`;
  const rows = screenRows();
  renderScatter(rows);

  const STATUS = {
    pick: `<span class="ts-tag pick">Checked</span>`, base: `<span class="ts-tag">SOL or stablecoin</span>`, dupe: `<span class="ts-tag">Same token</span>`,
    cap: `<span class="ts-tag">Over the cap</span>`, floors: `<span class="ts-tag">Under the floors</span>`, stock: `<span class="ts-tag">In the stock lane</span>`,
  };
  const LANE = {
    stock: { title: "Tokenized stocks", note: `${S.issuerLabel(st.base)}, busiest by 24h volume` },
    token: { title: "Tokens", note: "megafilter, trending over 6h" },
  };
  const bodies = ["stock", "token"].map((lane) => {
    const mine = rows.filter((r) => r.lane === lane);
    if (!mine.length) return "";
    const html = mine.map((r, i) => `
      <tr class="${r.status === "pick" ? "is-pick" : ""}">
        <td class="num muted">${i + 1}</td>
        <td><span class="ts-pool">${logo(r.addr, r.sym, "sm")}<span><b>${esc(r.name)}</b><small>${esc(r.dex)}</small></span></span></td>
        <td class="num">${money(r.reserve)}</td>
        <td class="num">${money(r.vol)}</td>
        <td class="num">${changeCell(r.ch24)}</td>
        <td>${STATUS[r.status]}</td>
      </tr>`);
    const lastPick = mine.reduce((m, r, i) => (r.status === "pick" ? i : m), -1);
    const rest = mine.length - lastPick - 1;
    const restRow = rest > 0 ? `<tr class="ts-more-row"><td></td><td colspan="5"><button type="button" class="ts-linkbtn" data-more="${lane}">${rest} more pool${rest > 1 ? "s" : ""}</button></td></tr>` : "";
    return `<tbody><tr class="ts-lane-row"><th colspan="6">${LANE[lane].title} <small>${esc(LANE[lane].note)}</small></th></tr>${html.slice(0, lastPick + 1).join("")}${restRow}</tbody><tbody class="ts-hidden" id="ts-rest-${lane}">${html.slice(lastPick + 1).join("")}</tbody>`;
  });
  $("#ts-screen").innerHTML = `<thead><tr><th>#</th><th>Pool</th><th class="num">Liquidity</th><th class="num">Vol 24h</th><th class="num">24h</th><th>Result</th></tr></thead>${bodies.join("")}`;
  $("#ts-screen").addEventListener("click", (e) => {
    const b = e.target.closest("[data-more]");
    if (!b) return;
    $(`#ts-rest-${b.dataset.more}`).classList.remove("ts-hidden");
    b.closest("tr").remove();
  });
}

/** Liquidity vs 24h volume, both on log scales. Checked tokens show their logo. */
function renderScatter(rows) {
  const W = 720, H = 260, L = 54, Rm = 56, T = 18, B = 34;
  // pools under $10K on either axis (dust pools of thinly traded stocks) are left out so the chart stays readable
  const pts = rows.map((r) => ({ ...r, x: Number(r.reserve), y: Number(r.vol) })).filter((r) => r.x >= 10000 && r.y >= 10000);
  const lx = pts.map((r) => Math.log10(r.x)), ly = pts.map((r) => Math.log10(r.y));
  const x0 = Math.floor(Math.min(...lx) * 2) / 2, x1 = Math.ceil(Math.max(...lx) * 2) / 2;
  const y0 = Math.floor(Math.min(...ly) * 2) / 2, y1 = Math.ceil(Math.max(...ly) * 2) / 2;
  const sx = (v) => L + ((Math.log10(v) - x0) / (x1 - x0 || 1)) * (W - L - Rm);
  const sy = (v) => H - B - ((Math.log10(v) - y0) / (y1 - y0 || 1)) * (H - T - B);
  const ticks = (a, b) => { const out = []; for (let e = Math.ceil(a); e <= Math.floor(b); e++) out.push(10 ** e); return out; };
  const fmt = (v) => usd(v, { compact: true }).replace(".00", "");
  const grid = [
    ...ticks(x0, x1).map((v) => `<line x1="${sx(v)}" x2="${sx(v)}" y1="${T}" y2="${H - B}" class="g"/><text x="${sx(v)}" y="${H - B + 16}" text-anchor="middle">${fmt(v)}</text>`),
    ...ticks(y0, y1).map((v) => `<line x1="${L}" x2="${W - Rm}" y1="${sy(v)}" y2="${sy(v)}" class="g"/><text x="${L - 8}" y="${sy(v) + 4}" text-anchor="end">${fmt(v)}</text>`),
  ].join("");
  const others = pts.filter((r) => r.status !== "pick").map((r) => `<circle cx="${sx(r.x).toFixed(1)}" cy="${sy(r.y).toFixed(1)}" r="4" class="o${r.lane === "stock" ? " stock" : ""}"><title>${esc(r.name)}</title></circle>`).join("");
  // place labels right of each logo, nudging down any that would overlap an earlier one
  const placed = [];
  const pickPts = pts.filter((r) => r.status === "pick").sort((a, b) => sy(a.y) - sy(b.y));
  for (const r of pickPts) {
    let ly = sy(r.y) + 4;
    const lx = sx(r.x) + 14;
    while (placed.some((p) => Math.abs(p.x - lx) < 70 && Math.abs(p.y - ly) < 14)) ly += 14;
    placed.push({ x: lx, y: ly });
    r.lx = lx; r.ly = ly;
  }
  const picks = pickPts.map((r) => {
    const cx = sx(r.x).toFixed(1), cy = sy(r.y).toFixed(1), src = st.logos[r.addr];
    const id = `ts-clip-${r.ci}`;
    const mark = src
      ? `<clipPath id="${id}"><circle cx="${cx}" cy="${cy}" r="9"/></clipPath><image href="${src}" x="${cx - 9}" y="${cy - 9}" width="18" height="18" clip-path="url(#${id})"/>`
      : `<circle cx="${cx}" cy="${cy}" r="9" class="pi"/>`;
    return `<g class="pk"><circle cx="${cx}" cy="${cy}" r="11" class="ring"/>${mark}<text x="${r.lx.toFixed(1)}" y="${r.ly.toFixed(1)}" class="lbl">${esc(r.sym)}</text><title>${esc(r.name)}: ${fmt(r.x)} liquidity, ${fmt(r.y)} 24h volume</title></g>`;
  }).join("");
  $("#ts-scatter").innerHTML = `
    <svg class="ts-scatter" viewBox="0 0 ${W} ${H}" role="img" aria-label="Screened pools by liquidity and 24h volume">
      ${grid}
      <text x="${W - Rm}" y="${H - 2}" text-anchor="end" class="ax">Liquidity →</text>
      <text x="${L}" y="${T - 6}" class="ax">↑ 24h volume</text>
      ${others}${picks}
    </svg>
    <div class="ts-legend small"><span><i class="dot pick"></i>Checked</span><span><i class="dot stock"></i>Skipped stock pool</span><span><i class="dot"></i>Skipped token pool</span><span class="muted">Pools under $10K not drawn</span></div>`;
}

// ---------------------------------------------------------------------------------------------
// 2. Checks: one card per token (security, smart money, momentum)
// ---------------------------------------------------------------------------------------------

function renderChecks() {
  $("#ts-checks-copy").innerHTML = `Security from the Coingecko endpoints ${ep("info")} and ${ep("holders")}. Smart money from ${ep("traders")}, then ${ep("pnl")} for the top ${st.base.smart_money.wallets_to_profile} real traders, read as whether the profitable wallets are net buying, holding or out. Momentum from the screen's own pool rows, with no extra calls. A tokenized stock is judged by its own rules in <code>config.json</code>, because its mint and freeze authority belong to the issuer by design.`;
  $("#ts-checks-legend").innerHTML = `<span>Top 20 traders:</span><span><i class="sw hold"></i>Still holding</span><span><i class="sw exit"></i>Exited or flat</span><span><i class="sw bot"></i>Bot or market maker</span><span><i class="sw never"></i>Never bought</span>`;
  $("#ts-cards").innerHTML = st.features.map((f, ci) => {
    const s = f.security, sm = f.smart;
    const stock = f.kind === "stock";
    const g = S.rulesFor(st.base, f.kind);
    const gateLimit = g.top10_pct_ex_lp.gate;
    const top10 = s.top10_pct_ex_lp ?? s.top10_pct;
    const over = top10 !== null && top10 > gateLimit;
    const gate = S.gates(f, st.base);
    const verdict = S.smartVerdict(sm, f.symbol, f.kind);
    const auth = (label, v) => stock
      ? (v === "yes" ? `<span class="mid" title="Held by the issuer to mint on deposit, redeem and freeze for compliance. Not a gate for a stock token.">● ${label} by issuer</span>` : v === "no" ? `<span class="up">✓ ${label} off</span>` : `<span class="muted">? ${label} n/a</span>`)
      : `<span class="${v === "no" ? "up" : "down"}">${v === "no" ? "✓" : "✕"} ${label} off</span>`;
    const ch24 = f.market.price_change_h24;
    const x = (id) => (ci === 0 ? ` data-xray="${id}"` : "");

    // smart-money composition of the top traders scanned
    const exited = sm.real_traders - sm.still_holding;
    const other = Math.max(0, sm.scanned - sm.likely_bots - sm.never_bought - sm.real_traders);
    const seg = (n, cls, label) => (n > 0 ? `<i class="sw ${cls}" style="flex:${n}" title="${n} ${label}"></i>` : "");
    const comp = sm.available && sm.scanned
      ? `<div class="ts-comp">${seg(sm.still_holding, "hold", "still holding")}${seg(exited, "exit", "exited")}${seg(sm.likely_bots, "bot", "likely bots")}${seg(sm.never_bought, "never", "never bought")}${seg(other, "other", "other")}</div>
         <div class="ts-comp-n small"><span class="up">${sm.still_holding} holding</span><span class="down">${exited} ${stock ? "flat" : "exited"}</span><span class="muted">${sm.likely_bots} bots</span>${sm.never_bought ? `<span class="muted">${sm.never_bought} never bought</span>` : ""}</div>`
      : `<p class="small muted">No top-trader data</p>`;
    const wallets = sm.wallets.map((w) => {
      const wr = w.profile.win_rate === null || w.profile.win_rate === undefined ? "n/a" : Math.round(w.profile.win_rate * 100) + "%";
      return `<a class="ts-wallet ${esc(w.stance || "")}" href="https://solscan.io/account/${esc(w.address)}" target="_blank" rel="noopener" title="${esc(S.WALLET_LABELS[w.profile.label] || "")}. Lifetime realized ${money(w.profile.realized_usd)}, win rate ${wr}.">
        <span class="mono">${esc(shortAddr(w.address))}</span><b>${esc(LABEL[w.profile.label] || "n/a")}</b><em>${esc(stock && w.stance === "exited" ? "Flat" : STANCE[w.stance] || "n/a")}</em>
      </a>`;
    }).join("");

    // momentum: buyers' share of unique traders per window
    const cols = ["m5", "m15", "m30", "h1", "h6", "h24"].map((k) => {
      const fr = f.momentum.frames[k];
      const tot = (fr.buyers ?? 0) + (fr.sellers ?? 0);
      const share = tot ? fr.buyers / tot : null;
      const cls = share === null ? "" : share >= 0.55 ? "up" : share < 0.45 ? "down" : "mid";
      return `<span class="ts-col ${cls}" title="${k}: ${share === null ? "n/a" : Math.round(share * 100) + "% buyers"}, ${money(fr.volume_usd)} volume"><span class="ts-col-bar"><i style="height:${share === null ? 0 : Math.round(share * 100)}%"></i></span><small>${k}</small><b>${share === null ? "n/a" : Math.round(share * 100) + "%"}</b></span>`;
    }).join("");

    return `<div class="ts-card ts-hidden" data-ci="${ci}" data-tok="${esc(f.token)}">
      <button type="button" class="ts-card-head" data-pick="${esc(f.token)}">
        ${logo(f.token, f.symbol, "lg")}
        <span class="ts-card-name"><b>${esc(f.symbol)}<i class="ts-kind ${f.kind}">${stock ? "Stock" : "Token"}</i></b><small>${esc(f.name)}</small></span>
        <span class="ts-card-price"><b>${f.market.price_usd ? usd(f.market.price_usd) : "n/a"}</b>${changeCell(ch24)}</span>
        ${spark(pricePath(f), (ch24 ?? 0) >= 0)}
      </button>

      <div class="ts-block"${x("security")}>
        <span class="ts-block-label">Security</span>
        <div class="ts-sec">
          <span class="ts-gt">${ring(s.gt_score)}<span><b>${s.gt_score === null ? "n/a" : Math.round(s.gt_score)}</b><small>GT Score</small></span></span>
          <span class="ts-auth">${auth("Mint", s.mint_authority)}${auth("Freeze", s.freeze_authority)}</span>
          <span class="ts-meter" title="Top 10 holders without the LP. Gate at ${gateLimit}%${stock ? " for a stock token, whose large holders are often custody or protocol wallets" : ""}.">
            <span class="ts-meter-top"><small>Top 10 ex-LP</small><b class="${over ? "down" : ""}">${top10 === null ? "n/a" : top10.toFixed(0) + "%"}</b></span>
            <span class="ts-meter-bar"><i style="width:${Math.min(100, top10 ?? 0)}%" class="${over ? "bad" : ""}"></i><em style="left:${gateLimit}%"></em></span>
          </span>
          <span class="ts-mini"><b>${s.holders === null ? "n/a" : num(s.holders)}</b><small>holders</small></span>
          <span class="ts-mini"><b class="${g.max_developer_pct && s.developer_pct !== null && s.developer_pct > g.max_developer_pct ? "down" : ""}">${s.developer_pct === null ? "n/a" : s.developer_pct.toFixed(1) + "%"}</b><small>developer</small></span>
        </div>
        ${gate.length ? `<span class="ts-gate small">Gate: ${esc(gate[0])}</span>` : ""}
      </div>

      <div class="ts-block"${x("smart-money")}>
        <span class="ts-block-label">Smart money <small>${stock ? "top traders and holders of the stock token" : "top traders and holders"}</small></span>
        <p class="ts-verdict ${stock && verdict.verdict === "out" ? "flat" : verdict.verdict}"><i></i>${esc(verdict.text)}</p>
        ${comp}
        ${wallets ? `<div class="ts-wallets">${wallets}</div>` : ""}
      </div>

      <div class="ts-block"${x("momentum")}>
        <span class="ts-block-label">Momentum <small>buyers' share of unique traders</small></span>
        <div class="ts-cols">${cols}</div>
      </div>
    </div>`;
  }).join("");
}

// ---------------------------------------------------------------------------------------------
// endpoints table + prompts
// ---------------------------------------------------------------------------------------------

function renderEndpoints(spec) {
  const seen = new Map();
  for (const s of Object.values(spec)) {
    for (const c of s.calls || []) {
      const key = (c.method || "GET") + " " + c.path;
      if (!seen.has(key)) seen.set(key, { ...c, powers: [s.title] });
      else seen.get(key).powers.push(s.title);
    }
  }
  // Coingecko endpoints have a path like /onchain/...; anything with a full URL is another service
  const all = [...seen.values()];
  const row = (c) => `
    <tr><td>${c.docs ? `<a href="${esc(c.docs)}" target="_blank" rel="noopener"><code>${esc(c.method || "GET")} ${esc(c.path)}</code></a>` : `<code>${esc(c.method || "GET")} ${esc(c.path)}</code>`}</td><td class="small">${c.powers.map(esc).join("<br>")}</td></tr>`;
  const head = `<thead><tr><th>Endpoint</th><th>Used for</th></tr></thead>`;
  $("#ts-endpoints").innerHTML = `${head}<tbody>${all.filter((c) => !/^https?:/.test(c.path)).map(row).join("")}</tbody>`;
  $("#ts-other").innerHTML = `<thead><tr><th>Service</th><th>Used for</th></tr></thead><tbody>${all.filter((c) => /^https?:/.test(c.path)).map((c) => row({ ...c, powers: ["Telegram alert (optional)"] })).join("")}</tbody>`;
}

function renderPrompts() {
  $("#ts-prompts").innerHTML = PROMPTS.map((p) => `<li><span>${esc(p)}</span><button class="copy-btn" type="button" data-copy-text="${esc(p)}">Copy</button></li>`).join("");
}

// ---------------------------------------------------------------------------------------------
// 3. sliders + scoring
// ---------------------------------------------------------------------------------------------

function renderControls() {
  const w = st.cfg.weights, t = st.cfg.thresholds;
  const slider = (name, label, value, min, max, step) => `
    <label class="ts-slider"><span>${esc(label)}</span>
      <input type="range" name="${name}" min="${min}" max="${max}" step="${step}" value="${value}">
      <output>${value}</output></label>`;
  $("#ts-controls").innerHTML = `
    <fieldset><legend>Weights</legend>
      ${Object.keys(PART).map((k) => slider(`w.${k}`, PART[k], w[k], 0, 50, 5)).join("")}
    </fieldset>
    <fieldset><legend>Decision lines</legend>
      ${slider("t.buy", "Buy from", t.buy, 30, 95, 1)}
      ${slider("t.watch", "Watch from", t.watch, 10, 90, 1)}
      <label class="ts-check"><input type="checkbox" name="alertWatch"> Alert on Watch too</label>
    </fieldset>
    <div class="ts-controls-foot"><span class="small muted" id="ts-dirty">Recorded settings</span><button class="btn btn-ghost btn-sm" type="button" id="ts-reset">Reset</button></div>`;
  $("#ts-controls").addEventListener("input", (e) => {
    const el = e.target;
    if (el.name === "alertWatch") { st.alertWatch = el.checked; return rescore(); }
    const [grp, key] = el.name.split(".");
    let v = Number(el.value);
    if (grp === "w") st.cfg.weights[key] = v;
    if (grp === "t") {
      if (key === "buy" && v <= st.cfg.thresholds.watch) v = st.cfg.thresholds.watch + 1;
      if (key === "watch" && v >= st.cfg.thresholds.buy) v = st.cfg.thresholds.buy - 1;
      el.value = v;
      st.cfg.thresholds[key] = v;
    }
    el.nextElementSibling.textContent = v;
    rescore();
  });
  $("#ts-reset").addEventListener("click", () => {
    st.cfg = clone(st.base);
    st.alertWatch = false;
    renderControls();
    rescore();
  });
}

function alertSet() {
  const set = new Set(st.cfg.alerts.send_on);
  if (st.alertWatch) set.add("Watch");
  return set;
}

function rescore() {
  st.scored = S.scoreAll(st.features, st.cfg);
  if (!st.selected || !st.scored.some((c) => c.token === st.selected)) st.selected = st.scored[0]?.token;
  const dirty = JSON.stringify({ w: st.cfg.weights, t: st.cfg.thresholds }) !== JSON.stringify({ w: st.base.weights, t: st.base.thresholds }) || st.alertWatch;
  const d = $("#ts-dirty");
  if (d) d.textContent = dirty ? "Changed from the recorded settings" : "Recorded settings";
  renderScores();
  renderLog();
  renderTelegram();
  markSelected();
}

function renderScores() {
  const w = st.cfg.weights;
  const totalW = Object.keys(PART).reduce((s, k) => s + (Number(w[k]) || 0), 0) || 1;
  const t = st.cfg.thresholds;
  const counts = { Buy: 0, Watch: 0, Avoid: 0 };
  st.scored.forEach((c) => counts[c.decision]++);
  $("#ts-scores").innerHTML = `
    <div class="ts-counts"><span class="ts-dec buy">${counts.Buy} BUY</span><span class="ts-dec watch">${counts.Watch} WATCH</span><span class="ts-dec avoid">${counts.Avoid} AVOID</span></div>
    <ol class="ts-bars" style="--buy:${t.buy}%;--watch:${t.watch}%">
      ${st.scored.map((c) => `
        <li data-tok="${esc(c.token)}">
          <button type="button" class="ts-bar-row" data-pick="${esc(c.token)}" aria-label="${esc(c.symbol)}: ${c.decision}, score ${c.score}">
            <span class="ts-bar-name">${logo(c.token, c.symbol, "sm")}<b>${esc(c.symbol)}</b></span>
            <span class="ts-bar" aria-hidden="true">
              ${Object.keys(PART).map((k) => `<i class="p-${k}" style="width:${((c.parts[k].score * (Number(w[k]) || 0)) / totalW).toFixed(2)}%" title="${PART[k]} ${c.parts[k].score}"></i>`).join("")}
              <em class="ln-watch"></em><em class="ln-buy"></em>
            </span>
            ${decBadge(c)}
          </button>
        </li>`).join("")}
    </ol>
    <div class="ts-legend small">${Object.keys(PART).map((k) => `<span><i class="p-${k}"></i>${PART[k]} ×${w[k]}</span>`).join("")}<span><i class="ln"></i>Watch ${t.watch} · Buy ${t.buy}</span></div>`;
}

// ---------------------------------------------------------------------------------------------
// 4. decision log, 5. Telegram
// ---------------------------------------------------------------------------------------------

const VERDICT_SHORT = { buying: "Smart money net buying", holding: "Smart money holding", mixed: "Smart money split", none: "" };

function headline(c) {
  if (c.gates.length) return c.gates[0];
  const v = c.parts.smart_money.verdict;
  const bits = [];
  if (c.kind === "stock") bits.push("Stock");
  const short = v === "out" ? (c.kind === "stock" ? "Smart money flat" : "Smart money exited") : VERDICT_SHORT[v];
  if (short) bits.push(short);
  bits.push(`GT ${Math.round(c.security.gt_score ?? 0)}`);
  const top10 = c.security.top10_pct_ex_lp ?? c.security.top10_pct;
  if (top10 !== null) bits.push(`top 10 hold ${Math.round(top10)}%`);
  return bits.join(" · ");
}

function renderLog() {
  const at = new Date(st.run.recorded_at).toISOString().replace(/\.\d+Z$/, "Z");
  $("#ts-log").innerHTML = st.scored.map((c) => {
    const entry = S.logEntry(c, at);
    return `<li data-tok="${esc(c.token)}">
      <details>
        <summary class="ts-log-row" data-pick="${esc(c.token)}">
          ${logo(c.token, c.symbol)}
          <span class="ts-log-nm"><b>${esc(c.symbol)}</b><small>${esc(headline(c))}</small></span>
          ${decBadge(c)}
        </summary>
        <div class="ts-log-body">
          <p class="ts-rule small"><time class="mono muted">${esc(at.slice(11, 19))}Z</time> ${esc(c.rule)}</p>
          <ul class="ts-reasons small">${Object.keys(PART).map((k) => `<li><b>${PART[k]} ${c.parts[k].score}</b>: ${c.parts[k].reasons.map(esc).join("; ")}</li>`).join("")}</ul>
          <pre class="ts-json">${esc(JSON.stringify(entry))}</pre>
        </div>
      </details>
    </li>`;
  }).join("");
}

function renderTelegram() {
  const set = alertSet();
  $("#ts-pick").innerHTML = st.scored.map((c) => `<button type="button" role="tab" aria-selected="${c.token === st.selected}" data-pick="${esc(c.token)}" class="ts-chip ${c.decision.toLowerCase()}">${logo(c.token, c.symbol, "xs")}${esc(c.symbol)}</button>`).join("");
  const c = st.scored.find((x) => x.token === st.selected);
  if (!c) { $("#ts-tg").innerHTML = ""; $("#ts-send").innerHTML = ""; return; }
  const sends = set.has(c.decision);
  const anySend = st.scored.some((x) => set.has(x.decision));
  const list = [...set].join(" and ");
  $("#ts-send").innerHTML = sends
    ? `<p class="ts-send yes"><b>Sent.</b> ${esc(c.symbol)} is ${c.decision}, and the runner alerts on ${esc(list)}.</p>`
    : `<p class="ts-send no"><b>Not sent.</b> ${esc(c.symbol)} is ${c.decision}, and the runner alerts on ${esc(list)} only.${anySend ? "" : " Nothing qualified in this run."}</p>`;
  const opts = { when: `Recorded ${st.whenText}` };
  const text = S.telegramText(c, opts);
  const payload = S.telegramPayload(c, "<TELEGRAM_CHAT_ID>", opts);
  $("#ts-payload").innerHTML = `POST https://api.telegram.org/bot&lt;TELEGRAM_BOT_TOKEN&gt;/sendMessage\n${esc(JSON.stringify(payload, null, 2))}`;
  $("#ts-tg").innerHTML = `
    <div class="ts-phone${sends ? "" : " muted-card"}">
      <div class="ts-phone-head"><span class="ts-avatar" aria-hidden="true">S</span><span><b>Screener bot</b><small>bot</small></span></div>
      <div class="ts-bubble">${text.replace(/\n/g, "<br>")}<span class="ts-time">${esc(st.whenText.split(", ")[1] || "")}</span></div>
    </div>`;
  // telegramText only emits <b>, <i>, <code> and <a> around escaped values
  $("#ts-tg").querySelectorAll(".ts-bubble a").forEach((a) => { a.target = "_blank"; a.rel = "noopener"; });
}

function onPick(e) {
  const b = e.target.closest("[data-pick]");
  if (!b || document.body.classList.contains("xr-on")) return;
  st.selected = b.dataset.pick;
  renderTelegram();
  markSelected();
}

function markSelected() {
  document.querySelectorAll("[data-tok]").forEach((el) => el.classList.toggle("is-selected", el.dataset.tok === st.selected));
}
