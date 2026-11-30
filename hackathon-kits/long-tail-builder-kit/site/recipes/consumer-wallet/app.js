// Wallet interface: recipe app (vanilla ES module, no build step).
// The data pipeline lives in ./wallet.js; this file wires it to the page, the Solana RPC and the X-ray.

import { cgGet, loadJSON, usd, pct, num, shortAddr, esc } from "../../shared/cg.js";
import { mountXray } from "../../shared/xray.js";
import * as W from "./wallet.js";

const $ = (sel, root = document) => root.querySelector(sel);
const form = $("#cw-form");
const input = $("#cw-address");
const statusEl = $("#cw-status");
const body = $("#cw-body");

// The public Solana RPC answers server-side calls but refuses browsers, so the hosted kit (and dev/server.mjs)
// reads Solana through its own /api/solana-rpc route first. If that fails (a preview with no route, or rate
// limiting), preset wallets fall back to the recorded sample and the page says why.
const RPC_ENDPOINTS = [new URL("../../api/solana-rpc", import.meta.url).href, "https://api.mainnet-beta.solana.com"];
const deadRpc = new Set();

const state = {
  view: null, stage: null, runId: 0, showMore: false, expanded: new Set(), charts: new Map(),
  presets: [], sample: null, sampleCalls: {}, sampleRpc: {}, nativeLogos: {}, wall: new Map(), usedSample: false, startedAt: 0, error: null, autoOpened: false,
};
let xray = null;

// ---------- data access ----------

function storage() {
  try { return window.localStorage; } catch { return null; }
}

const deps = {
  get(path, params, xrayId) {
    const key = W.callKey(path, params);
    const sample = state.sampleCalls[key];
    return cgGet(path, params, {
      xray: xrayId,
      sample: sample === undefined ? undefined : () => { state.usedSample = true; return sample; },
    });
  },
  rpc: rpcCall,
  get storage() { return storage(); },
  get rwaFallback() { return state.sample?.rwaIndex; },
};

function emitCall(detail) {
  window.dispatchEvent(new CustomEvent("cg:call", { detail: { method: "POST", xray: "lookup", ...detail } }));
}

async function rpcCall(method, params) {
  const label = `Solana RPC · ${method}${params?.[1]?.programId === W.TOKEN_2022_PROGRAM ? " (Token-2022)" : params?.[1]?.programId ? " (Token)" : ""}`;
  for (const url of RPC_ENDPOINTS) {
    if (deadRpc.has(url)) continue;
    const t0 = performance.now();
    try {
      const res = await fetch(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      const ms = Math.round(performance.now() - t0);
      const j = await res.json().catch(() => null);
      if (res.ok && j && j.result !== undefined) {
        emitCall({ path: label, status: res.status, ms, source: "live" });
        return j.result;
      }
      if (res.status === 429) state.rpcRateLimited = true;                               // the Solana RPC is throttling
      if (res.status === 403 || res.status === 404 || res.status === 405) deadRpc.add(url); // blocked or no route here
      emitCall({ path: label, status: res.status, ms, source: "live", error: true });
    } catch {
      deadRpc.add(url);
    }
  }
  const sample = state.sampleRpc[`${method}:${JSON.stringify(params)}`];
  if (sample !== undefined) {
    state.usedSample = true;
    emitCall({ path: label, status: 200, ms: 0, source: "sample" });
    return sample;
  }
  const err = new Error("The Solana RPC didn't answer from this browser.");
  err.rpc = true;
  err.rateLimited = !!state.rpcRateLimited;
  throw err;
}

async function loadSample() {
  try {
    const s = await loadJSON(new URL("./data/sample.json", import.meta.url).href);
    state.sample = s;
    for (const w of Object.values(s.wallets || {})) {
      Object.assign(state.sampleCalls, w.calls || {});
      Object.assign(state.sampleRpc, w.rpc || {});
    }
  } catch { /* no sample: live only */ }
}

// ---------- formatting ----------

const signedUsd = (v, compact = false) => (v == null ? "—" : (v > 0 ? "+" : v < 0 ? "-" : "") + usd(Math.abs(v), { compact }));
const tone = (v) => (v == null || v === 0 ? "" : v > 0 ? "up" : "down");
const compactUsd = (v) => usd(v, { compact: Math.abs(v ?? 0) >= 100000 });
// tiny memecoin prices keep 4 significant digits instead of rounding to $0.00
const price = (v) => (v != null && v > 0 && v < 0.01 ? "$" + v.toLocaleString("en-US", { maximumSignificantDigits: 4 }) : usd(v));

// Logos: bundled data URIs first (they work inside the artifact too), then the API's image URL.
const norm = (x = "") => x.toLowerCase().replace(/[^a-z0-9]/g, "");
function wallLogo(h) {
  const hit = state.wall.get((h.symbol || "").replace(/^\$/, "").toUpperCase());
  if (!hit) return null;
  // match the name too, so a lookalike token with a famous ticker doesn't get the real logo
  const a = norm(hit.n), b = norm(h.name);
  return a && b && (a === b || a.includes(b) || b.includes(a)) ? hit.img : null;
}
function logoSrc(h) {
  if (h.native && h.network !== "solana") return state.nativeLogos[nativeSymbol(h)] || null;
  if (h.native && h.network === "solana") return state.nativeLogos.SOL || state.sample?.logos?.[h.logo] || h.logo || null;
  return state.sample?.logos?.[h.logo] || wallLogo(h) || h.logo || null;
}
function nativeSymbol(h) {
  return { bsc: "BNB", avax: "AVAX", hyperevm: "HYPE", polygon_pos: "POL", monad: "MON" }[h.network] || "ETH";
}

function avatar(h, size = 32) {
  const src = logoSrc(h);
  const letter = esc((h.symbol || "?").replace(/^\$/, "").slice(0, 1).toUpperCase());
  const hue = [...(h.symbol || h.address || "x")].reduce((a, c) => a + c.charCodeAt(0), 0) % 360;
  const fallback = `<span class="cw-avatar-fallback" style="--h:${hue}">${letter}</span>`;
  const face = `<span class="cw-avatar" style="--s:${size}px">${src ? `<img src="${esc(src)}" alt="" loading="lazy" width="${size}" height="${size}">` : ""}${fallback}</span>`;
  // the same asset, issued on Solana: token logo overlapped by the Solana mark
  return h.rwa && h.network === "solana" ? `<span class="cw-venn" title="${esc(h.rwa.name)} on Solana">${face}${SOL_MARK}</span>` : face;
}
const SOL_MARK = `<svg class="cw-solmark" viewBox="0 0 24 24" aria-hidden="true"><defs><linearGradient id="cw-sv" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#9945FF"/><stop offset="1" stop-color="#14F195"/></linearGradient></defs><path fill="url(#cw-sv)" d="M7.3 15.4h11.2l-1.4 2H5.9zM5.9 11h11.2l1.4 2H7.3zM7.3 6.6h11.2l-1.4 2H5.9z"/></svg>`;

function displayName(h) {
  return { symbol: h.symbol || shortAddr(h.address), name: h.name || (h.native ? "Native token" : "Unknown token") };
}

function explorerUrl(view) {
  return view.chain === "solana" ? `https://solscan.io/account/${view.address}` : `https://blockscan.com/address/${view.address}`;
}

// ---------- rendering ----------

function render() {
  const v = state.view;
  if (!v) return;
  const shown = v.holdings.filter(W.isShown);
  const more = v.holdings.filter((h) => !W.isShown(h));
  const t = v.totals || {};
  const pending = (s) => !reached(s);

  body.innerHTML = `
    ${sampleNote()}
    <div class="cw-summary">
      <div class="cw-total" data-xray="total">
        <div class="cw-who">
          <span class="cw-chain">${v.chain === "solana" ? "Solana" : "EVM"}</span>
          <code title="${esc(v.address)}">${esc(shortAddr(v.address))}</code>
          <button class="copy-btn" type="button" data-copy-addr="${esc(v.address)}">Copy</button>
          <a class="small" href="${esc(explorerUrl(v))}" target="_blank" rel="noopener">Explorer ↗</a>
        </div>
        <span class="cw-label">Total value</span>
        <div class="cw-big">${pending("prices") ? `<span class="cw-skel" style="width:220px"></span>` : esc(usd(t.valueUsd ?? 0))}</div>
        ${t.change24hUsd != null && reached("prices") ? `<div class="cw-delta ${tone(t.change24hUsd)}">${esc(signedUsd(t.change24hUsd))} (${esc(pct(t.change24hPct))}) <span class="muted">24h</span></div>` : ""}
        ${allocation(shown, t.valueUsd)}
        ${t.excludedUsd >= 1 ? `<p class="cw-excluded small muted">Not counted: ${t.excludedCount} low-liquidity token${t.excludedCount > 1 ? "s" : ""} quoted at ${esc(compactUsd(t.excludedUsd))}, each with under $10K in pools.</p>` : ""}
        ${v.chain === "evm" && v.networks.length ? `<div class="cw-nets" data-xray="networks">${v.networks.map((n) => `<span class="chip">${esc(W.NETWORK_LABEL[n.network] || n.network)} ${esc(compactUsd(n.valueUsd))}</span>`).join("")}</div>` : ""}
      </div>
      <div class="cw-stats">
        ${pnlStat(v)}
        ${rwaStat(v)}
        ${safetyStat(v, shown)}
      </div>
    </div>

    <div class="cw-list" role="table" aria-label="Holdings">
      <div class="cw-head" role="row">
        <span role="columnheader">Token</span><span role="columnheader">Price</span><span role="columnheader">24h</span>
        <span role="columnheader" class="r">Value</span><span role="columnheader" class="r">PnL</span><span role="columnheader">Safety</span><span></span>
      </div>
      ${pending("prices") && !shown.length ? skeletonRows(4) : ""}
      ${shown.map((h, i) => row(h, i === 0)).join("")}
      ${reached("prices") && !shown.length ? `<div class="cw-empty">No priced holdings worth $1 or more in this wallet.</div>` : ""}
      ${more.length ? `<button class="cw-more" type="button" data-toggle-more aria-expanded="${state.showMore}">${state.showMore ? "Hide" : "Show"} ${more.length} more <span class="muted">(${esc(moreReason(more, v))})</span></button>` : ""}
      ${state.showMore ? more.map((h) => row(h, false)).join("") : ""}
    </div>

    <p class="cw-foot small muted">
      Data: ${v.chain === "solana" ? "holdings from the Solana RPC, prices from the" : "holdings and prices from the"} ${v.chain === "solana" ? doc("onchain-simple-price", "token price") : doc("wallet-token-balances", "wallet balances")} Coingecko endpoint,
      logos from ${doc("tokens-data-contract-addresses", "tokens/multi")}, safety from ${doc("token-info-contract-address", "token info")},
      PnL from ${doc("wallet-pnl", "wallet PnL")}, issuers from ${doc("rwas-issuers-id", "RWA issuers")} and charts from ${doc("token-ohlcv-token-address", "token OHLCV")}.
      Custom rules we've applied to this build: safety colours from the GT Score (70+ green, 40 to 69 amber, under 40 red), holdings under $1 and tokens with under $10K of liquidity are left out of the total.
    </p>`;
  if (xray) xray.refresh();
}

const doc = (slug, label) => `<a href="https://docs.coingecko.com/reference/${slug}" target="_blank" rel="noopener">${label}</a>`;

const STAGES = ["holdings", "prices", "meta", "details", "rwa"];
function reached(stage) {
  if (!state.stage) return false;
  return STAGES.indexOf(state.stage) >= STAGES.indexOf(stage);
}

function sampleNote() {
  if (!state.usedSample) return "";
  const when = state.sample?.recorded ? new Date(state.sample.recorded).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "earlier";
  const why = state.rpcRateLimited
    ? "The Solana RPC is rate limiting requests right now, so this shows saved data. Try again in a minute for live holdings."
    : "Live Solana data couldn't load just now, so this shows saved data. Try again in a minute for live holdings.";
  return `<div class="note warn cw-sample"><strong>Sample data from ${esc(when)}.</strong> ${why}</div>`;
}

function allocation(shown, total) {
  if (!shown.length || !total) return "";
  const top = shown.slice(0, 6);
  const rest = total - top.reduce((a, h) => a + h.valueUsd, 0);
  const colors = ["#5cce14", "#a855f7", "#58a6ff", "#f5b13d", "#f0616d", "#3dd6c6"];
  const segs = top.map((h, i) => ({ label: displayName(h).symbol, v: h.valueUsd, c: colors[i] }));
  if (rest > total * 0.001) segs.push({ label: "Other", v: rest, c: "#5b6876" });
  return `
    <div class="cw-alloc" aria-hidden="true">${segs.map((s) => `<i style="flex:${s.v / total};background:${s.c}"></i>`).join("")}</div>
    <div class="cw-legend">${segs.map((s) => `<span><i style="background:${s.c}"></i>${esc(s.label)} <b>${((s.v / total) * 100).toFixed(1)}%</b></span>`).join("")}</div>`;
}

function pnlStat(v) {
  let main = `<span class="cw-skel"></span>`, sub = "Loading trade history…";
  if (reached("details")) {
    if (!v.pnl) { main = "—"; sub = v.errors.pnl ? "PnL didn't load. Try again in a minute." : "No PnL data."; }
    else if (!v.pnl.tokens || (v.pnl.realized === 0 && v.pnl.unrealized === 0)) { main = "—"; sub = "No trades on record for this wallet."; }
    else {
      main = `<span class="${tone(v.pnl.unrealized)}">${esc(signedUsd(v.pnl.unrealized, true))}</span>`;
      sub = `Unrealized · realized <span class="${tone(v.pnl.realized)}">${esc(signedUsd(v.pnl.realized, true))}</span> on ${esc(String(v.pnl.tokens))} tokens`;
    }
  }
  return `<div class="cw-stat" data-xray="pnl-summary"><span class="cw-label">Profit and loss</span><b>${main}</b><small>${sub}</small></div>`;
}

function rwaStat(v) {
  let main = `<span class="cw-skel"></span>`, sub = "Matching contract addresses against RWA issuers…";
  if (reached("rwa")) {
    const t = v.totals;
    const rwa = v.holdings.filter((h) => h.rwa && W.isShown(h));
    const issuers = [...new Set(rwa.map((h) => h.rwa.issuer))];
    if (v.errors.rwa) { main = "—"; sub = "The issuer lists didn't load."; }
    else if (!t.rwaCount) { main = "None"; sub = "No tokenized stocks, ETFs or gold."; }
    else {
      main = esc(compactUsd(t.rwaValueUsd));
      const share = t.valueUsd ? ` · ${((t.rwaValueUsd / t.valueUsd) * 100).toFixed(0)}% of wallet` : "";
      sub = `${t.rwaCount} token${t.rwaCount > 1 ? "s" : ""} · ${esc(issuers.join(", "))}${share}`;
    }
  }
  return `<div class="cw-stat" data-xray="rwa"><span class="cw-label">Tokenized stocks and gold</span><b>${main}</b><small>${sub}</small></div>`;
}

function safetyStat(v, shown) {
  let main = `<span class="cw-skel"></span>`, sub = "Checking the top holdings…";
  if (reached("details")) {
    const checked = shown.filter((h) => h.info);
    const flagged = checked.filter((h) => W.safetyView(h.info).flags.length);
    const low = checked.filter((h) => (h.info.gtScore ?? 100) < 40);
    main = `${checked.length} checked`;
    sub = checked.length
      ? `${flagged.length} with flags${low.length ? ` · ${low.length} with GT Score under 40` : ""}`
      : "No token info for these holdings.";
  }
  return `<div class="cw-stat" data-xray="safety-summary"><span class="cw-label">Safety checks</span><b>${main}</b><small>${sub}</small></div>`;
}

function moreReason(more, v) {
  const parts = [];
  const low = more.filter((h) => W.isLowLiquidity(h)).length;
  const dust = more.filter((h) => h.valueUsd != null && !W.isLowLiquidity(h)).length;
  const unpriced = more.filter((h) => h.valueUsd == null).length;
  if (dust) parts.push(`${dust} under $1`);
  if (low) parts.push(`${low} low liquidity`);
  if (unpriced) parts.push(`${unpriced} without a price`);
  if (v.hidden.nfts) parts.push(`${v.hidden.nfts} NFTs not listed`);
  return parts.join(", ");
}

function skeletonRows(k) {
  return Array.from({ length: k }, () => `<div class="cw-row cw-row-skel"><span class="cw-skel" style="width:60%"></span></div>`).join("");
}

function row(h, first) {
  const d = displayName(h);
  const s = W.safetyView(h.info);
  const open = state.expanded.has(h.key);
  const x = (id) => (first ? ` data-xray="${id}"` : "");
  const low = W.isLowLiquidity(h);
  const tags = [];
  if (h.rwa) tags.push(`<span class="cw-tag rwa" title="${esc(h.rwa.name)}, issued by ${esc(h.rwa.issuer)}">${esc(h.rwa.kind)} · ${esc(h.rwa.issuer)}</span>`);
  if (low) tags.push(`<span class="cw-tag low" title="Under $10K of liquidity in pools, so this value isn't counted in the total">Low liquidity</span>`);
  if (h.network !== "solana") tags.push(`<span class="cw-tag net">${esc(W.NETWORK_LABEL[h.network] || h.network)}</span>`);

  const pnl = h.pnl;
  const pnlMain = pnl ? (pnl.unrealized != null ? pnl.unrealized : null) : null;
  const pnlCell = !reached("details") ? `<span class="cw-skel" style="width:56px"></span>`
    : !pnl ? `<span class="muted" title="No trades for this token in the PnL data">—</span>`
    : `${pnlMain != null ? `<b class="${tone(pnlMain)}">${esc(signedUsd(pnlMain, true))}</b>` : `<b class="muted">—</b>`}
       ${pnl.realized ? `<small>realized <span class="${tone(pnl.realized)}">${esc(signedUsd(pnl.realized, true))}</span></small>` : ""}`;

  const safeCell = s
    ? `<span class="cw-safe ${s.level}" title="${esc(s.flags.join(". ") || "No flags")}">GT ${s.score != null ? Math.round(s.score) : "?"}${s.flags.length ? `<em>${s.flags.length} flag${s.flags.length > 1 ? "s" : ""}</em>` : ""}</span>`
    : h.infoLoading ? `<span class="cw-skel" style="width:44px"></span>`
    : h.native && h.network !== "solana" ? `<span class="muted small">Native</span>`
    : !reached("details") && W.isShown(h) ? `<span class="cw-skel" style="width:44px"></span>`
    : `<button class="cw-check" type="button" data-check="${esc(h.key)}">Check</button>`;

  return `
    <div class="cw-row${open ? " open" : ""}${low ? " dim" : ""}" role="row" data-key="${esc(h.key)}" tabindex="0" aria-expanded="${open}">
      <div class="cw-tok" role="cell"${x("holdings")}>
        ${avatar(h)}
        <div class="cw-tok-text">
          <div class="cw-sym"><b>${esc(d.symbol)}</b>${tags.join("")}</div>
          <div class="cw-name">${esc(d.name)}</div>
        </div>
      </div>
      <div class="cw-price" role="cell"${x("price")}><span class="cw-ml">Price</span>${h.priceUsd != null ? esc(price(h.priceUsd)) : `<span class="muted">—</span>`}</div>
      <div class="cw-chg ${tone(h.change24h)}" role="cell"><span class="cw-ml">24h</span>${esc(pct(h.change24h))}</div>
      <div class="cw-val r" role="cell"><b>${h.valueUsd != null ? esc(usd(h.valueUsd)) : "—"}</b><small>${esc(num(h.balance))} ${esc(d.symbol)}</small></div>
      <div class="cw-pnl r" role="cell"${x("pnl")}><span class="cw-ml">PnL</span>${pnlCell}</div>
      <div class="cw-safety" role="cell"${x("safety")}><span class="cw-ml">Safety</span>${safeCell}</div>
      <span class="cw-chev" aria-hidden="true">›</span>
    </div>
    ${open ? detail(h) : ""}`;
}

function detail(h) {
  const d = displayName(h);
  const s = W.safetyView(h.info);
  const i = h.info;
  const p = h.pnl;
  const chart = state.charts.get(h.key);
  const gtUrl = h.native && h.network !== "solana" ? null : `https://www.geckoterminal.com/${h.network}/tokens/${h.address}`;
  const yesNo = (v) => (v === "yes" ? `<span class="down">On</span>` : v === "no" ? `<span class="up">Off</span>` : `<span class="muted">n/a</span>`);
  return `
    <div class="cw-detail" role="row">
      <div class="cw-d-block cw-d-chart" data-xray="chart">
        <h5>Price, last 7 days</h5>
        ${chart === undefined || chart === "loading" ? `<div class="cw-chart-skel"></div>` : chart === null ? `<p class="small muted">No price history for this token.</p>` : sparkline(chart)}
      </div>
      <div class="cw-d-block">
        <h5>Safety checks</h5>
        ${i ? `<ul class="cw-checks">
          <li><span>GT Score</span><b class="cw-safe ${s.level}">${s.score != null ? s.score.toFixed(0) + " / 100" : "n/a"}</b></li>
          <li><span>Mint authority</span><b>${yesNo(i.mint)}</b></li>
          <li><span>Freeze authority</span><b>${yesNo(i.freeze)}</b></li>
          <li><span>Top 10 holders</span><b class="${i.top10 > 50 ? "down" : ""}">${i.top10 != null ? esc(i.top10.toFixed(1)) + "%" : "n/a"}</b></li>
          <li><span>Holders</span><b>${i.holders != null ? esc(num(i.holders)) : "n/a"}</b></li>
          <li><span>Honeypot</span><b>${i.honeypot === "yes" ? `<span class="down">Yes</span>` : i.honeypot === "no" ? `<span class="up">No</span>` : `<span class="muted">Unknown</span>`}</b></li>
        </ul>`
        : h.native && h.network !== "solana" ? `<p class="small muted">Native gas token, no contract to check.</p>`
        : `<button class="btn btn-ghost btn-sm" type="button" data-check="${esc(h.key)}">Run safety check</button>`}
      </div>
      <div class="cw-d-block">
        <h5>Your trades</h5>
        ${p ? `<ul class="cw-checks">
          <li><span>Unrealized PnL</span><b class="${tone(p.unrealized)}">${esc(signedUsd(p.unrealized, true))}</b></li>
          <li><span>Realized PnL</span><b class="${tone(p.realized)}">${esc(signedUsd(p.realized, true))}</b></li>
          <li><span>Average buy price</span><b>${p.avgBuy ? esc(usd(p.avgBuy)) : "—"}</b></li>
          <li><span>Average sell price</span><b>${p.avgSell ? esc(usd(p.avgSell)) : "—"}</b></li>
          <li><span>Buys / sells</span><b>${esc(String(p.buys ?? 0))} / ${esc(String(p.sells ?? 0))}</b></li>
        </ul>${!p.buys ? `<p class="small muted">No buys on record, so PnL counts it at zero cost.</p>` : ""}`
        : `<p class="small muted">${reached("details") ? "No trades for this token in the PnL data." : "Loading…"}</p>`}
      </div>
      <div class="cw-d-block" data-xray="liquidity">
        <h5>Market</h5>
        <ul class="cw-checks">
          <li><span>Liquidity in pools</span><b>${h.reserveUsd != null ? esc(usd(h.reserveUsd, { compact: true })) : "—"}</b></li>
          ${h.mcapUsd != null ? `<li><span>Market cap</span><b>${esc(usd(h.mcapUsd, { compact: true }))}</b></li>` : ""}
          <li><span>Balance</span><b>${esc(num(h.balance, { compact: false }))}</b></li>
        </ul>
        ${h.rwa ? `<p class="small cw-rwa-note"><b>${esc(h.rwa.name)}</b>, issued by ${esc(h.rwa.issuer)}. Matched by contract address.</p>` : ""}
        <p class="small cw-links">
          <code title="${esc(h.address)}">${esc(shortAddr(h.native && h.network !== "solana" ? "native" : h.address))}</code>
          ${gtUrl ? `<a href="${esc(gtUrl)}" target="_blank" rel="noopener">GeckoTerminal ↗</a>` : ""}
          ${h.coinId ? `<a href="https://www.coingecko.com/en/coins/${esc(h.coinId)}" target="_blank" rel="noopener">Coingecko ↗</a>` : ""}
        </p>
      </div>
    </div>`;
}

function sparkline(points) {
  if (!points.length) return `<p class="small muted">No price history for this token.</p>`;
  const w = 320, h = 96, pad = 4;
  const ys = points.map((p) => p.close);
  const min = Math.min(...ys), max = Math.max(...ys);
  const span = max - min || max || 1;
  const xy = points.map((p, i) => [pad + (i / Math.max(1, points.length - 1)) * (w - pad * 2), pad + (1 - (p.close - min) / span) * (h - pad * 2)]);
  const line = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join("");
  const area = `${line}L${xy[xy.length - 1][0].toFixed(1)},${h}L${xy[0][0].toFixed(1)},${h}Z`;
  const first = ys[0], last = ys[ys.length - 1];
  const up = last >= first;
  const color = up ? "var(--green-hi)" : "var(--red)";
  return `
    <svg class="cw-spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" role="img" aria-label="7 day price chart">
      <path d="${area}" fill="${color}" opacity=".12"/><path d="${line}" fill="none" stroke="${color}" stroke-width="1.8" vector-effect="non-scaling-stroke"/>
    </svg>
    <div class="cw-spark-meta small"><span class="muted">Low ${esc(price(min))}</span><span class="${up ? "up" : "down"}">${esc(pct(((last - first) / first) * 100))} over 7 days</span><span class="muted">High ${esc(price(max))}</span></div>`;
}

function setStatus(html, kind = "") {
  statusEl.className = `cw-status ${kind}`;
  statusEl.innerHTML = html;
}

const STAGE_TEXT = {
  holdings: (v) => `Found ${v.holdings.length} token${v.holdings.length === 1 ? "" : "s"}. Pricing them…`,
  prices: () => "Loading names and logos…",
  meta: () => "Checking safety and trade history…",
  details: () => "Matching tokenized stocks and gold…",
};

// ---------- lookup ----------

async function lookup(address) {
  const addr = (address || "").trim();
  const chain = W.detectChain(addr);
  if (!chain) {
    setStatus("That doesn't look like a Solana or EVM wallet address.", "err");
    return;
  }
  const id = ++state.runId;
  input.value = addr;
  try { history.replaceState(null, "", `#${addr}`); } catch { /* sandboxed */ }
  Object.assign(state, { view: null, stage: null, showMore: false, usedSample: false, rpcRateLimited: false, error: null, autoOpened: false, startedAt: performance.now() });
  state.expanded.clear();
  markPreset(addr);
  setStatus(`<span class="cw-spin"></span>${chain === "solana" ? "Reading holdings from the Solana RPC…" : "Loading balances across 13 EVM networks…"}`);
  body.innerHTML = `<div class="cw-loading">${skeletonRows(5)}</div>`;

  try {
    await W.loadWallet(addr, deps, (view, stage) => {
      if (id !== state.runId) return;
      state.view = view; state.stage = stage;
      render();
      const first = view.holdings.find(W.isShown);
      if (stage === "details" && first && !state.autoOpened) { state.autoOpened = true; toggleRow(first.key); }
      if (STAGE_TEXT[stage]) setStatus(`<span class="cw-spin"></span>${esc(STAGE_TEXT[stage](view))}`);
    });
    if (id !== state.runId) return;
    const secs = ((performance.now() - state.startedAt) / 1000).toFixed(1);
    const v = state.view;
    setStatus(`${v.holdings.filter(W.isShown).length} holdings loaded in ${secs}s.`, "ok");
  } catch (e) {
    if (id !== state.runId) return;
    const msg = e.rpc
      ? `${e.rateLimited ? "The Solana RPC is rate limiting requests right now. Wait a minute and try again, or try one of the example wallets." : "Couldn't reach the Solana RPC just now. Wait a minute and try again, or try one of the example wallets."} <a href="https://solscan.io/account/${esc(addr)}" target="_blank" rel="noopener">Open on Solscan ↗</a>`
      : `Couldn't load this wallet: ${esc(e.message || "unknown error")}. Wait a minute and try again.`;
    setStatus(msg, "err");
    if (!state.view) body.innerHTML = "";
  }
}

async function checkSafety(key) {
  const h = state.view?.holdings.find((x) => x.key === key);
  if (!h || h.info || h.infoLoading) return;
  h.infoLoading = true; render();
  try { h.info = await W.loadInfo(h, deps); } catch { h.infoError = true; }
  h.infoLoading = false;
  if (h.info?.logo && !h.logo) h.logo = h.info.logo;
  if (h.rwa) h.rwa.kind = W.rwaKind(h.rwa.name, h.info?.categories || []);
  render();
}

async function toggleRow(key) {
  if (state.expanded.has(key)) { state.expanded.delete(key); render(); return; }
  state.expanded.add(key);
  const h = state.view?.holdings.find((x) => x.key === key);
  render();
  if (!h) return;
  if (!state.charts.has(key)) {
    state.charts.set(key, "loading");
    let pts = null;
    try { pts = await W.loadChart(h, deps); } catch { pts = null; }
    state.charts.set(key, pts && pts.length ? pts : null);
    render();
  }
  if (!h.info && !(h.native && h.network !== "solana")) checkSafety(key);
}

// ---------- presets and wiring ----------

function markPreset(addr) {
  document.querySelectorAll("[data-preset]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.preset === addr)));
}

function renderPresets() {
  const wrap = $("#cw-presets");
  wrap.insertAdjacentHTML("beforeend", state.presets.map((p) =>
    `<button type="button" class="cw-preset" data-preset="${esc(p.address)}" aria-pressed="false" title="${esc(p.blurb)}"><b>${esc(p.label)}</b><span>${esc(shortAddr(p.address))}</span></button>`).join(""));
}

async function connectPhantom() {
  const provider = window.phantom?.solana || (window.solana?.isPhantom ? window.solana : null);
  if (!provider) {
    setStatus(`Phantom isn't installed in this browser. Paste your address instead, or <a href="https://phantom.com/download" target="_blank" rel="noopener">get Phantom ↗</a>.`, "err");
    return;
  }
  try {
    const res = await provider.connect();
    const addr = res?.publicKey?.toString?.() || provider.publicKey?.toString?.();
    if (addr) lookup(addr);
  } catch {
    setStatus("Phantom didn't share an address. You can paste one instead.", "err");
  }
}

form.addEventListener("submit", (e) => { e.preventDefault(); lookup(input.value); });
$("#cw-phantom").addEventListener("click", connectPhantom);
$("#cw-presets").addEventListener("click", (e) => {
  const b = e.target.closest("[data-preset]");
  if (b) lookup(b.dataset.preset);
});
body.addEventListener("click", (e) => {
  if (document.body.classList.contains("xr-on") && e.target.closest("[data-xray]")) return; // X-ray owns clicks
  const copy = e.target.closest("[data-copy-addr]");
  if (copy) {
    navigator.clipboard?.writeText(copy.dataset.copyAddr).then(() => { copy.textContent = "Copied"; copy.classList.add("copied"); setTimeout(() => { copy.textContent = "Copy"; copy.classList.remove("copied"); }, 1400); }).catch(() => {});
    return;
  }
  const chk = e.target.closest("[data-check]");
  if (chk) { e.stopPropagation(); checkSafety(chk.dataset.check); return; }
  if (e.target.closest("[data-toggle-more]")) { state.showMore = !state.showMore; render(); return; }
  if (e.target.closest("a, button")) return;
  const r = e.target.closest(".cw-row[data-key]");
  if (r) toggleRow(r.dataset.key);
});
body.addEventListener("keydown", (e) => {
  const r = e.target.closest?.(".cw-row[data-key]");
  if (r && (e.key === "Enter" || e.key === " ")) { e.preventDefault(); toggleRow(r.dataset.key); }
});
// broken or blocked logo: show the letter avatar instead
document.addEventListener("error", (e) => {
  if (e.target instanceof HTMLImageElement && e.target.closest(".cw-avatar")) e.target.remove();
}, true);

async function init() {
  const [spec, presets, natives] = await Promise.all([
    loadJSON(new URL("./xray.json", import.meta.url).href),
    loadJSON(new URL("./data/presets.json", import.meta.url).href).catch(() => ({ presets: [] })),
    loadJSON(new URL("./data/native-logos.json", import.meta.url).href).catch(() => ({ logos: {} })),
    loadSample(),
  ]);
  state.presets = presets.presets || [];
  loadJSON(new URL("../../assets/wall.json", import.meta.url).href).then((w) => {
    for (const g of w.groups || []) for (const i of g.items || []) if (i.s && i.img && !state.wall.has(i.s.toUpperCase())) state.wall.set(i.s.toUpperCase(), i);
    if (state.view) render();
  }).catch(() => {});
  state.nativeLogos = natives.logos || {};
  renderPresets();
  xray = mountXray({
    spec,
    tour: [
      { id: "lookup", headline: "Holdings: Solana RPC, or one Coingecko endpoint for EVM", body: "Solana holdings come from the Solana RPC (getBalance and getTokenAccountsByOwner). An EVM address uses the wallet balances Coingecko endpoint, which returns priced holdings across 13 networks in one call." },
      { id: "total", headline: "Prices for 30 tokens per call", body: "The token price Coingecko endpoint takes up to 30 addresses and returns price, 24h change and pool liquidity. The total leaves out tokens with under $10K of liquidity." },
      { id: "holdings", headline: "Names and logos from tokens/multi", body: "The RPC returns mint addresses only. The tokens/multi Coingecko endpoint returns name, symbol, logo and coin ID for 30 of them per call." },
      { id: "pnl", headline: "PnL per token from wallet PnL", body: "One call returns realized and unrealized PnL, average buy and sell price, and trade counts for each token the wallet traded on Solana." },
      { id: "safety", headline: "Safety badge from token info", body: "Token info returns the GT Score, mint and freeze authority and the top 10 holders' share. It's one call per token, so the top 8 holdings load first and the rest on demand." },
      { id: "rwa", headline: "Tokenized stocks matched by contract address", body: "Each RWA issuer's token list includes its contract address on every chain. A holding is flagged when its address is in that list." },
    ],
  });
  const fromHash = decodeURIComponent(location.hash.slice(1));
  lookup(W.detectChain(fromHash) ? fromHash : state.presets[0]?.address);
}

init();
