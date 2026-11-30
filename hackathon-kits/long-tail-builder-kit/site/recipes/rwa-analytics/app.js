// Tokenized stocks on Solana: recipe app (vanilla ES module, no build step).
//
// Rebuilds the logic of an RWA analytics site with Coingecko data only:
//   1. Share tokenized        /coins/categories ÷ public benchmarks, plus tokenized gold history
//   2. Issuers of one asset   /rwas/{id} + /coins/markets + /rwas/{id}/market_chart (all history, sliced in the browser)
//   3. Where it trades        Solana pools for the chosen token + /rwas/{id}/tickers for every issuer
//   4. Holders and trades     Solana token info, plus a live trades feed (polled every few seconds, replayed from saved data in the artifact)
//   5. Closed-market moves    hourly /coins/{id}/market_chart split by NYSE session
//   6. Issuer ranking         /rwas/issuers/list fanned out to /rwas/issuers/{id} (on click)
//
// Every call goes through cgGet() (shared/cg.js) with an X-ray id. If a live call fails (for example in the
// review artifact, where the proxy isn't reachable), the matching saved response in data/sample/ is used.

import { cgGet, loadJSON, usd, pct, num, esc, shortAddr } from "../../shared/cg.js";
import { mountXray } from "../../shared/xray.js";
import {
  ASSETS, DEFAULT_ASSET, C, DOCS, SAMPLE_COMMON, callKey, BENCHMARKS, NUMERATORS, TROY_OZ_PER_TONNE,
  NYSE_HOLIDAYS, NYSE_EARLY_CLOSE, quoteIds, LIVE_PREFIX, LIVE_POLL_MS, LIVE_IDLE_MS, LIVE_KEEP,
} from "./calls.js";

const $ = (s, root = document) => root.querySelector(s);
let LOGOS = { tokens: {}, exchanges: {} };
let TLOGOS = {}; // table logos, only fetched when a saved sample is used (see embedded())
let tlogosLoad = null;
const loadTableLogos = () => (tlogosLoad ||= loadJSON("./data/logos-tables.json").then((j) => { TLOGOS = j; }).catch(() => {}));
const state = {
  asset: null, run: 0, solRun: 0, tokens: [], solTokens: [], sol: null, tickers: null, venueFilter: "all", venueAll: false, range: "90",
  coinImg: {},          // coin id -> logo URL from /coins/markets (live data only)
  mkLogo: new Map(),    // market name -> logo URL from /rwas/{id}/tickers (live data only)
  dexNames: {},         // GeckoTerminal dex id -> name, from the pools include=dex data
  pools: null,          // last pools response, so the table can redraw once venue logos arrive
};
const seen = { live: 0, sample: 0, savedAt: "" };

// ---------- data access ----------
const sampleFiles = {};
const sampled = new Set(); // call keys answered from saved samples, not the live API
function loadSample(name) {
  return (sampleFiles[name] ||= loadJSON(`./data/sample/${name}.json`).catch(() => ({ calls: {} })));
}

/** cgGet with a lazy fallback: the saved response for the same call, from the asset's file or the common one. */
function get([path, params], xray, file = SAMPLE_COMMON) {
  const key = callKey(path, params);
  return cgGet(path, params, {
    xray,
    sample: async () => {
      for (const name of file === SAMPLE_COMMON ? [file] : [file, SAMPLE_COMMON]) {
        const s = await loadSample(name);
        if (s.calls?.[key] !== undefined) { seen.savedAt ||= s.saved_at; sampled.add(key); await loadTableLogos(); updateBadge(); return s.calls[key]; }
      }
      throw new Error("no live data and no saved sample for this call");
    },
  });
}

/** Inline link to a Coingecko endpoint's docs page. */
function ep(path, label = path) {
  return DOCS[path] ? `<a class="ep" href="${esc(DOCS[path])}" target="_blank" rel="noopener">${esc(label)}</a>` : `<code>${esc(label)}</code>`;
}

// ---------- boot ----------
init();

async function init() {
  window.addEventListener("cg:call", (e) => {
    if (e.detail.source === "live" && !e.detail.error) seen.live++;
    if (e.detail.source === "sample") seen.sample++;
    updateBadge();
  });
  const [spec, logos] = await Promise.all([
    loadJSON("./xray.json").catch(() => ({})),
    loadJSON("./data/logos.json").catch(() => null),
  ]);
  if (logos) LOGOS = logos;
  mountXray({ spec, tour: ["tokenized-share", "issuers", "rwa-chart", "venues", "sol-pools", "holders", "offhours"] });

  renderPicker();
  $("#lb-load").addEventListener("click", loadLeaderboard);
  const fromUrl = new URLSearchParams(location.search).get("asset");
  loadShare();
  loadAsset(ASSETS.some((a) => a.id === fromUrl) ? fromUrl : DEFAULT_ASSET);
}

function updateBadge() {
  const badge = $("#rwa-source");
  if (!badge) return;
  if (seen.sample) {
    badge.className = "badge badge-soon";
    badge.textContent = seen.live ? "Partly saved data" : `Saved data${seen.savedAt ? ` from ${fmtDay(Date.parse(seen.savedAt))}` : ""}`;
  } else {
    badge.className = "badge badge-live";
    badge.textContent = "Live data";
  }
}

// ---------- icons ----------
const SOL_MARK = `<svg viewBox="0 0 24 24" aria-hidden="true"><path fill="url(#rwa-sol-grad)" d="M7.3 15.4h11.2l-1.4 2H5.9zM5.9 11h11.2l1.4 2H7.3zM7.3 6.6h11.2l-1.4 2H5.9z"/></svg>`;

function logo(sym = "", useLogo = true) {
  const src = useLogo && LOGOS.tokens?.[sym.toUpperCase()];
  return src ? `<img src="${src}" alt="">` : `<span class="ini" aria-hidden="true">${esc(sym.slice(0, 3).toUpperCase() || "?")}</span>`;
}

/** Token logo; overlapped by the Solana mark when the token has a Solana mint. */
function tokIcon(t, size = "") {
  return t.sol
    ? `<span class="venn ${size}">${logo(t.symbol, !t.dupSymbol)}${SOL_MARK}<span class="sr-only">on Solana</span></span>`
    : `<span class="tok-ic ${size}">${logo(t.symbol, !t.dupSymbol)}</span>`;
}

// Table logos. Live data brings image URLs (coins/markets image, pool token image_url, ticker market logo, issuer image);
// saved data has none, so the artifact uses the small embedded copies in data/logos-tables.json (TLOGOS.<kind>[key] is an index into TLOGOS.imgs).
// No source at all, or an image that fails to load: a monogram chip.
const initials = (label = "") => label.replace(/[^A-Za-z0-9$]/g, "").slice(0, 3).toUpperCase() || "?";
function embedded(kind, key) {
  const v = TLOGOS[kind]?.[key];
  if (typeof v === "number") return TLOGOS.imgs?.[v] || "";
  if (kind === "markets") return LOGOS.exchanges?.[key] || "";
  return "";
}
/** shape: "" round (tokens) or "sq" rounded square (issuers, venues, DEXs). */
function pic(kind, key, live, label, shape = "") {
  const fb = embedded(kind, key);
  const src = live || fb;
  const cls = `ic ${shape}`.trim();
  if (!src) return `<span class="ini ${cls}" aria-hidden="true">${esc(initials(label))}</span>`;
  return `<img class="${cls} lg-img" src="${esc(src)}"${live && fb ? ` data-fb="${esc(fb)}"` : ""} data-ini="${esc(initials(label))}" alt="" width="20" height="20" loading="lazy">`;
}
// a broken or blocked image falls back to the embedded copy, then to a monogram
document.addEventListener("error", (e) => {
  const i = e.target;
  if (!(i instanceof HTMLImageElement) || !i.classList.contains("lg-img")) return;
  if (i.dataset.fb && i.src !== i.dataset.fb) { i.src = i.dataset.fb; return; }
  const m = document.createElement("span");
  m.className = `ini ${i.className.replace("lg-img", "").trim()}`;
  m.setAttribute("aria-hidden", "true");
  m.textContent = i.dataset.ini || "?";
  i.replaceWith(m);
}, true);

const coinPic = (id, sym) => pic("coins", id, state.coinImg[id], sym);
const pairPic = (a, b) => `<span class="pair-ic">${a}${b}</span>`;
function firstWord(n = "") { return n.toLowerCase().split(/[\s(]/)[0]; }
/** DEX or exchange logo by market name: exact match in the live tickers, then the same brand (Raydium, Meteora), then saved copies. */
function marketLogo(name = "") {
  let live = state.mkLogo.get(name);
  if (!live) for (const [n, u] of state.mkLogo) if (firstWord(n) === firstWord(name)) { live = u; break; }
  let key = name;
  if (embedded("markets", key) === "" ) {
    const fw = firstWord(name);
    key = [...Object.keys(TLOGOS.markets || {})].find((k) => firstWord(k) === fw) || name;
  }
  return { live, key };
}
const mkPic = (name) => { const m = marketLogo(name); return pic("markets", m.key, m.live, name, "sq"); };

// ---------- 1. share tokenized ----------
async function loadShare() {
  const el = $("#m-share");
  try {
    const [cats, gold] = await Promise.all([get(C.categories(), "tokenized-share"), get(C.rwa("gold"), "tokenized-share")]);
    const byId = Object.fromEntries(cats.map((c) => [c.id, c]));
    const sum = (ids) => ids.reduce((a, id) => a + (byId[id]?.market_cap || 0), 0);
    const names = (ids) => ids.map((id) => byId[id]?.name || id).join(" + ");
    const goldPrice = gold?.tokenized_market_data?.current_price;
    const rows = [
      {
        key: "gold", title: "Gold", tok: sum(NUMERATORS.gold), from: names(NUMERATORS.gold),
        bench: goldPrice ? BENCHMARKS.gold.tonnes * TROY_OZ_PER_TONNE * goldPrice : null,
        benchNote: `${num(BENCHMARKS.gold.tonnes, { compact: false })} tonnes at ${usd(goldPrice)} per ounce, the tokenized gold price from ${ep("/rwas/{id}", "/rwas/gold")}`,
      },
      { key: "equities", title: "Equities", tok: sum(NUMERATORS.equities), from: names(NUMERATORS.equities), bench: BENCHMARKS.equities.usd },
      { key: "money", title: "Money", tok: sum(NUMERATORS.money), from: names(NUMERATORS.money), bench: BENCHMARKS.money.usd },
    ];
    const rwaTotal = byId["real-world-assets-rwa"]?.market_cap;
    el.innerHTML = `
      <div class="share-grid">
        ${rows.map((r) => {
          const b = BENCHMARKS[r.key];
          const share = r.bench ? (r.tok / r.bench) * 100 : null;
          return `
          <article class="share-card">
            <div class="share-top"><h4>${esc(r.title)}</h4><span class="small muted">of ${esc(b.label)}</span></div>
            <div class="share-big">${share == null ? "—" : fmtShare(share)}</div>
            <p class="small"><strong>${usd(r.tok, { compact: true })}</strong> tokenized of <strong>${usd(r.bench, { compact: true })}</strong>${share ? `, about 1 in every ${num(Math.round(100 / share), { compact: false })} dollars` : ""}.</p>
            ${r.key === "gold" ? `<div class="share-hist" data-gold-hist></div>` : ""}
            <dl class="share-src">
              <dt>Tokenized</dt><dd>${esc(r.from)} market cap</dd>
              <dt>Benchmark</dt><dd><a href="${esc(b.url)}" target="_blank" rel="noopener">${esc(b.source)}</a>, ${esc(b.asOf)}${r.benchNote ? `. ${r.benchNote}` : ""}</dd>
            </dl>
          </article>`;
        }).join("")}
      </div>
      ${rwaTotal ? `<p class="small muted">The whole Real World Assets (RWA) category is ${usd(rwaTotal, { compact: true })}. Categories overlap, so the three cards don't add up to it.</p>` : ""}`;
    get(C.rwaChart("gold"), "tokenized-share")
      .then((d) => {
        const pts = d.tokenized_market_caps || [];
        const host = $("[data-gold-hist]", el);
        if (!host || pts.length < 2) return;
        host.innerHTML = `<div class="hist-head small"><span class="muted">Tokenized gold market cap since ${esc(fmtMonth(pts[0][0]))}</span><b class="up">${usd(pts.at(-1)[1], { compact: true })}</b></div><div class="hist-chart"></div>`;
        lineChart($(".hist-chart", host), { points: pts, fmt: (v) => usd(v, { compact: true }), fmtX: fmtMonth, height: 64, mini: true });
      })
      .catch(() => {});
  } catch (err) {
    fail(el, err);
  }
}

function fmtShare(p) {
  if (p >= 1) return p.toFixed(2) + "%";
  return Number(p.toPrecision(2)).toString() + "%";
}

// ---------- 2. issuers of one asset ----------
function renderPicker() {
  const el = $("#asset-picker");
  el.innerHTML = ASSETS.map((a) => `<button type="button" class="pick" data-asset="${esc(a.id)}" aria-pressed="false">${esc(a.label)}</button>`).join("");
  el.addEventListener("click", (e) => {
    const b = e.target.closest("[data-asset]");
    if (b && b.dataset.asset !== state.asset) loadAsset(b.dataset.asset);
  });
}

const ASSET_MODS = ["#m-summary", "#m-issuers", "#m-chart", "#m-venues", "#sol-picker", "#m-pools", "#m-holders", "#m-trades", "#m-offhours"];

async function loadAsset(id) {
  const run = ++state.run;
  stopFeed();
  const asset = ASSETS.find((a) => a.id === id);
  state.asset = id;
  state.name = asset.name;
  state.venueFilter = "all";
  state.venueAll = false;
  document.querySelectorAll("#asset-picker [data-asset]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.asset === id)));
  try {
    const url = new URL(location.href);
    if (id === DEFAULT_ASSET) url.searchParams.delete("asset"); else url.searchParams.set("asset", id);
    history.replaceState(null, "", url);
  } catch { /* sandboxed frames can block this */ }
  ASSET_MODS.forEach((s) => loading($(s)));

  let rwa;
  try {
    rwa = await get(C.rwa(id), "issuers", id);
  } catch (err) {
    if (run === state.run) ASSET_MODS.forEach((s) => fail($(s), err));
    return;
  }
  if (run !== state.run) return;

  // per-token market data: one /coins/markets call with every issuer's token id
  const ids = (rwa.tokens || []).map((t) => t.id);
  const markets = ids.length ? await get(C.tokenMarkets(ids), "issuers", id).catch(() => []) : [];
  if (run !== state.run) return;
  const mById = Object.fromEntries(markets.map((m) => [m.id, m]));
  state.rwa = rwa;
  state.tokens = (rwa.tokens || []).map((t) => {
    const m = mById[t.id] || {};
    return {
      id: t.id,
      symbol: (t.symbol || m.symbol || "").toUpperCase(),
      issuer: t.issuer_details?.name || "Unknown issuer",
      issuerId: t.issuer_details?.id,
      chains: Object.keys(t.platforms || {}),
      sol: t.platforms?.solana || null,
      mc: m.market_cap || 0,
      price: m.current_price,
    };
  }).sort((a, b) => b.mc - a.mc);
  state.coinImg = Object.fromEntries(markets.filter((m) => m.image).map((m) => [m.id, m.image]));
  state.mkLogo = new Map();
  state.tickers = null;
  // logos are keyed by symbol, and two issuers can share one (Robinhood's and Backpack's NVIDIA are both "NVDA"),
  // so only the largest token with a given symbol gets the logo; the others show initials
  const seenSym = new Set();
  for (const t of state.tokens) { t.dupSymbol = seenSym.has(t.symbol); seenSym.add(t.symbol); }
  state.solTokens = state.tokens.filter((t) => t.sol);

  renderSummary();
  renderIssuers();

  get(C.rwaChart(id), "rwa-chart", id)
    .then((d) => run === state.run && renderRwaChart(d))
    .catch((err) => run === state.run && fail($("#m-chart"), err));

  get(C.tickers(id), "venues", id)
    .then((d) => {
      if (run !== state.run) return;
      state.tickers = d.tickers || [];
      for (const t of state.tickers) if (t.market?.logo && !state.mkLogo.has(t.market.name)) state.mkLogo.set(t.market.name, t.market.logo);
      renderVenues();
      if (state.pools) renderPools(state.pools.d, state.pools.t); // DEX logos come from the tickers
      // logos of the quote coins (USDC, SOL, ...): one more /coins/markets call, drawn when it arrives
      const qids = quoteIds(state.tickers, ids);
      if (qids.length) get(C.quoteMarkets(qids), "venues", id).then((q) => {
        if (run !== state.run) return;
        const live = q.filter((m) => m.image);
        if (!live.length) return;
        Object.assign(state.coinImg, Object.fromEntries(live.map((m) => [m.id, m.image])));
        renderVenues();
      }).catch(() => {});
    })
    .catch((err) => run === state.run && fail($("#m-venues"), err));

  renderSolPicker();
  if (state.solTokens.length) loadSol(state.solTokens[0].id);
  else {
    const msg = `<p class="small muted">None of the ${state.tokens.length} ${esc(state.name)} tokens has a Solana mint in Coingecko's data.</p>`;
    ["#m-pools", "#m-holders", "#m-trades", "#m-offhours"].forEach((s) => ($(s).innerHTML = msg));
  }
}

function renderSummary() {
  const r = state.rwa, m = r.tokenized_market_data || {};
  const issuers = new Set(state.tokens.map((t) => t.issuerId)).size;
  const lead = state.solTokens[0] || state.tokens[0] || { symbol: r.symbol };
  const ch = m.price_change_percentage_24h;
  const type = { stock: "Tokenized stock", etf: "Tokenized ETF", commodity: "Tokenized commodity" }[r.asset_type] || "Tokenized asset";
  $("#m-summary").innerHTML = `
    <div class="asset-head">
      ${tokIcon(lead, "lg")}
      <div class="asset-name"><h4>${esc(state.name)}</h4><p class="small muted">${type} · ${issuers} issuers · ${state.tokens.length} tokens</p></div>
      <div class="asset-px"><strong>${usd(m.current_price)}</strong>${ch != null ? `<span class="small ${ch >= 0 ? "up" : "down"}">${pct(ch)} 24h</span>` : ""}</div>
    </div>
    <div class="stat-row">
      ${stat("Tokenized market cap", usd(m.market_cap, { compact: true }))}
      ${stat("24h volume", usd(m.total_volume, { compact: true }))}
      ${stat("Tokens on Solana", state.solTokens.length ? `<span class="venn-row">${state.solTokens.map((t) => tokIcon(t)).join("")}</span>` : "0", state.solTokens.map((t) => esc(t.issuer)).join(", "))}
    </div>`;
}

function stat(label, value, sub = "") {
  return `<div class="stat"><span class="stat-l">${esc(label)}</span><span class="stat-v">${value}</span>${sub ? `<span class="stat-s small">${sub}</span>` : ""}</div>`;
}

function renderIssuers() {
  const agg = state.rwa.tokenized_market_data || {};
  const top = state.tokens[0]?.mc || 1;
  const rows = state.tokens.map((t) => {
    const prem = agg.current_price && t.price ? ((t.price - agg.current_price) / agg.current_price) * 100 : null;
    const premTxt = prem == null || Math.abs(prem) > 20 ? "—"
      : Math.abs(prem) < 0.005 ? `<span class="muted">0.00%</span>`
      : `<span class="${Math.abs(prem) < 0.05 ? "muted" : prem > 0 ? "up" : "down"}">${pct(prem)}</span>`;
    return `<li class="ibar">
      ${tokIcon(t)}
      <div class="ibar-name"><strong>${esc(t.issuer)}</strong><small class="mono">${esc(t.symbol)} · ${t.chains.length} chain${t.chains.length === 1 ? "" : "s"}</small></div>
      <div class="ibar-bar" aria-hidden="true"><i style="width:${Math.max((t.mc / top) * 100, 0.6)}%"></i></div>
      <div class="ibar-mc">${t.mc ? usd(t.mc, { compact: true }) : "—"}</div>
      <div class="ibar-prem">${premTxt}</div>
    </li>`;
  }).join("");
  $("#m-issuers").innerHTML = `
    <div class="mod-title"><h4>Market cap by issuer</h4><span class="small muted">Last column: token price against the aggregated price</span></div>
    <ol class="ibars">${rows || `<li class="muted small">No tokens listed.</li>`}</ol>`;
}

const RANGES = [["30", "30D"], ["90", "90D"], ["365", "1Y"], ["max", "Max"]];

function renderRwaChart(d) {
  const el = $("#m-chart");
  const series = { price: d.tokenized_prices || [], mc: d.tokenized_market_caps || [] };
  const slice = (pts) => {
    if (state.range === "max" || !pts.length) return pts;
    const from = pts.at(-1)[0] - Number(state.range) * 864e5;
    return pts.filter((p) => p[0] >= from);
  };
  const change = (pts) => (pts.length > 1 && pts[0][1] ? (pts.at(-1)[1] / pts[0][1] - 1) * 100 : null);
  const label = RANGES.find((r) => r[0] === state.range)[1];
  const head = (title, pts) => {
    const c = change(pts);
    return `<div class="hist-head small"><span class="muted">${title} · ${label}</span>${c == null ? "" : `<b class="${c >= 0 ? "up" : "down"}">${pct(c, 1)}</b>`}</div>`;
  };
  const p = slice(series.price), m = slice(series.mc);
  el.innerHTML = `
    <div class="mod-title"><h4>History, all issuers combined</h4>
      <div class="seg" role="group" aria-label="Chart range">${RANGES.map(([k, l]) => `<button type="button" data-range="${k}" aria-pressed="${state.range === k}">${l}</button>`).join("")}</div>
    </div>
    <div class="chart-pair">
      <div>${head("Price", p)}<div class="chart-host" data-c="price"></div></div>
      <div>${head("Market cap", m)}<div class="chart-host" data-c="mc"></div></div>
    </div>
    ${series.price.length ? `<p class="small muted">History from ${ep("/rwas/{id}/market_chart")} starts ${esc(fmtDay(series.price[0][0]))}, ${esc(String(new Date(series.price[0][0]).getFullYear()))}.</p>` : ""}`;
  lineChart($('[data-c="price"]', el), { points: p, fmt: (v) => usd(v), fmtX: fmtDay, height: 170 });
  lineChart($('[data-c="mc"]', el), { points: m, fmt: (v) => usd(v, { compact: true }), fmtX: fmtDay, height: 170 });
  el.onclick = (e) => {
    const b = e.target.closest("[data-range]");
    if (b) { state.range = b.dataset.range; renderRwaChart(d); }
  };
}

// ---------- 3. where it trades ----------
function renderSolPicker() {
  const el = $("#sol-picker");
  if (!state.solTokens.length) { el.innerHTML = ""; return; }
  el.innerHTML = `
    <span class="small muted">${esc(state.name)} tokens on Solana</span>
    <div class="pick-row">${state.solTokens.map((t) => `<button type="button" class="pick pick-sm pick-ic" data-sol="${esc(t.id)}" aria-pressed="false">${tokIcon(t, "sm")}${esc(state.name)} <span class="muted">· ${esc(t.issuer)}</span></button>`).join("")}</div>`;
  el.onclick = (e) => {
    const b = e.target.closest("[data-sol]");
    if (b && b.dataset.sol !== state.sol?.id) loadSol(b.dataset.sol);
  };
}

// Tickers return contract addresses upper-cased, so compare Solana mints case-insensitively.
function venueKind(t, solSet) {
  if (solSet.has(t.base.toUpperCase()) || solSet.has(t.target.toUpperCase())) return "solana";
  if (/^0x[0-9a-fA-F]{40}$/.test(t.base) || t.base.length > 30) return "dex";
  return "cex";
}

const QUOTE = { "usd-coin": "USDC", tether: "USDT", solana: "SOL", "wrapped-solana": "SOL", weth: "WETH", ethereum: "ETH", "binance-usd": "BUSD", "usd1-wlfi": "USD1" };

function renderVenues() {
  const el = $("#m-venues");
  const solSet = new Set(state.solTokens.map((t) => t.sol.toUpperCase()));
  const tokById = Object.fromEntries(state.tokens.map((t) => [t.id, t]));
  const symByMint = Object.fromEntries(state.solTokens.map((t) => [t.sol.toUpperCase(), t.symbol]));
  const addr = (a) => (a.length > 20 ? shortAddr(/^0X/.test(a) ? a.toLowerCase() : a) : a);
  const rows = state.tickers.map((t) => {
    const tok = tokById[t.coin_id];
    const baseSym = tok?.symbol || addr(t.base);
    const quoteSym = QUOTE[t.target_coin_id] || symByMint[t.target.toUpperCase()] || tokById[t.target_coin_id]?.symbol || addr(t.target);
    return {
      kind: venueKind(t, solSet), venue: t.market?.name || "?",
      pair: `${baseSym} / ${quoteSym}`,
      // base is this asset's token (coin_id); quote is a coin id when Coingecko knows it, otherwise a fiat code or a bare address
      icons: pairPic(coinPic(t.coin_id, baseSym), coinPic(t.target_coin_id, quoteSym)),
      issuer: tok?.issuer || t.coin_id, issuerIc: coinPic(t.coin_id, baseSym),
      price: t.converted_last?.usd, vol: t.converted_volume?.usd || 0, spread: t.bid_ask_spread_percentage,
    };
  });
  const counts = { all: rows.length, solana: 0, cex: 0, dex: 0 };
  rows.forEach((r) => counts[r.kind]++);
  const solVol = rows.filter((r) => r.kind === "solana").reduce((a, r) => a + r.vol, 0);
  const allVol = rows.reduce((a, r) => a + r.vol, 0) || 1;
  const f = state.venueFilter;
  let shown = f === "all" ? [...rows.filter((r) => r.kind === "solana"), ...rows.filter((r) => r.kind !== "solana")] : rows.filter((r) => r.kind === f);
  const total = shown.length;
  if (!state.venueAll) shown = shown.slice(0, 12);
  const KIND = { solana: "Solana DEX", dex: "DEX, other chain", cex: "CEX" };

  el.innerHTML = `
    <div class="mod-title"><h4>Every market for every issuer</h4><span class="small muted">${counts.solana} of the ${rows.length} busiest markets are on Solana, with ${usd(solVol, { compact: true })} (${((solVol / allVol) * 100).toFixed(1)}%) of their 24h volume</span></div>
    <div class="seg seg-wrap" role="group" aria-label="Filter markets">
      ${["all", "solana", "cex", "dex"].map((k) => `<button type="button" data-vf="${k}" aria-pressed="${f === k}">${{ all: "All, Solana first", solana: "Solana", cex: "CEX", dex: "Other DEX" }[k]} <span class="muted">${counts[k]}</span></button>`).join("")}
    </div>
    <div class="table-scroll"><table class="rwa-table">
      <thead><tr><th>Venue</th><th>Pair</th><th class="hide-sm">Issuer</th><th class="num hide-sm">Price</th><th class="num">24h volume</th><th class="num hide-sm">Spread</th></tr></thead>
      <tbody>${shown.map((r) => `<tr class="${r.kind === "solana" ? "row-sol" : ""}">
        <td><div class="venue">${mkPic(r.venue)}<div><strong>${esc(r.venue)}</strong><small class="kind kind-${r.kind}">${KIND[r.kind]}</small></div></div></td>
        <td><div class="pairc">${r.icons}<span class="mono small">${esc(r.pair)}</span></div></td>
        <td class="hide-sm small"><div class="iss">${r.issuerIc}<span>${esc(r.issuer)}</span></div></td>
        <td class="num hide-sm">${usd(r.price)}</td>
        <td class="num">${usd(r.vol, { compact: true })}</td>
        <td class="num hide-sm">${r.spread != null ? Number(r.spread).toFixed(2) + "%" : "—"}</td>
      </tr>`).join("") || `<tr><td colspan="6" class="muted">No markets in this group.</td></tr>`}</tbody>
    </table></div>
    ${total > 12 ? `<button type="button" class="btn btn-ghost btn-sm" data-vall>${state.venueAll ? "Show 12" : `Show all ${total}`}</button>` : ""}
    <p class="small muted">The 100 busiest markets from ${ep("/rwas/{id}/tickers")}. A market counts as Solana when its base or quote is one of this asset's Solana mints, and each ticker's <code>coin_id</code> names the issuer's token.</p>`;
  el.onclick = (e) => {
    const b = e.target.closest("[data-vf]");
    if (b) { state.venueFilter = b.dataset.vf; state.venueAll = false; renderVenues(); }
    if (e.target.closest("[data-vall]")) { state.venueAll = !state.venueAll; renderVenues(); }
  };
}

async function loadSol(tokenId) {
  const run = ++state.solRun;
  const t = state.solTokens.find((x) => x.id === tokenId);
  const file = state.asset;
  state.sol = t;
  state.pools = null;
  stopFeed();
  document.querySelectorAll("#sol-picker [data-sol]").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.sol === tokenId)));
  ["#m-pools", "#m-holders", "#m-trades", "#m-offhours"].forEach((s) => loading($(s)));
  const ok = () => run === state.solRun;
  get(C.solPools(t.sol), "sol-pools", file).then((d) => ok() && renderPools(d, t)).catch((err) => ok() && fail($("#m-pools"), err));
  get(C.solInfo(t.sol), "holders", file).then((d) => ok() && renderHolders(d, t)).catch((err) => ok() && fail($("#m-holders"), err));
  startFeed(t, file, run);
  get(C.hourly(t.id), "offhours", file).then((d) => ok() && renderOffHours(d, t)).catch((err) => ok() && fail($("#m-offhours"), err));
}

const tokTitle = (t) => `${tokIcon(t, "sm")}<span>${esc(state.name)} <span class="muted">· ${esc(t.issuer)} · ${esc(t.symbol)}</span></span>`;

/** GeckoTerminal page for a DEX on Solana. The API gives the DEX id and name only (no site or logo), so the link is built from the id. */
const dexUrl = (id) => `https://www.geckoterminal.com/solana/${encodeURIComponent(id)}/pools`;
const dexLabel = (id) => state.dexNames[id] || id;

function renderPools(d, t) {
  state.pools = { d, t };
  const inc = Object.fromEntries((d.included || []).map((x) => [x.id, x]));
  for (const x of d.included || []) if (x.type === "dex" && x.attributes?.name) state.dexNames[x.id] = x.attributes.name;
  const tokPic = (ref) => {
    const a = inc[ref?.data?.id]?.attributes || {};
    return pic("mints", a.address, a.image_url, a.symbol || "?");
  };
  const pools = (d.data || []).map((p) => {
    const a = p.attributes, rel = p.relationships || {};
    const tx = a.transactions?.h24 || {};
    const dexId = rel.dex?.data?.id;
    return {
      name: a.name, addr: a.address, dexId,
      dex: inc[dexId]?.attributes?.name || dexId || "?",
      icons: pairPic(tokPic(rel.base_token), tokPic(rel.quote_token)),
      liq: Number(a.reserve_in_usd) || 0, vol: Number(a.volume_usd?.h24) || 0,
      buys: tx.buys || 0, sells: tx.sells || 0, ch: a.price_change_percentage?.h24,
    };
  }).sort((a, b) => b.liq - a.liq);
  state.sol.pools = pools.slice(0, 3).map((p) => p.addr);
  refreshTradeDex();
  const liq = pools.reduce((a, p) => a + p.liq, 0), vol = pools.reduce((a, p) => a + p.vol, 0);
  const dexCell = (p) => `<a class="dex" href="${esc(dexUrl(p.dexId))}" target="_blank" rel="noopener">${mkPic(p.dex)}<span>${esc(p.dex)}</span></a>`;
  $("#m-pools").innerHTML = `
    <div class="mod-title"><h4 class="tok-title">${tokTitle(t)}</h4><span class="small muted">${pools.length} Solana pools · ${usd(liq, { compact: true })} liquidity · ${usd(vol, { compact: true })} 24h volume</span></div>
    <div class="table-scroll"><table class="rwa-table">
      <thead><tr><th>Pool</th><th class="hide-sm">DEX</th><th class="num">Liquidity</th><th class="num">24h volume</th><th class="num hide-sm">24h buys / sells</th><th class="num hide-sm">24h</th></tr></thead>
      <tbody>${pools.slice(0, 8).map((p) => `<tr>
        <td><div class="pairc">${p.icons}<div><a href="https://www.geckoterminal.com/solana/pools/${esc(p.addr)}" target="_blank" rel="noopener"><strong>${esc(p.name)}</strong></a><small class="show-sm"><a href="${esc(dexUrl(p.dexId))}" target="_blank" rel="noopener">${esc(p.dex)}</a></small></div></div></td>
        <td class="hide-sm">${dexCell(p)}</td>
        <td class="num">${usd(p.liq, { compact: true })}</td>
        <td class="num">${usd(p.vol, { compact: true })}</td>
        <td class="num hide-sm"><span class="up">${num(p.buys)}</span> / <span class="down">${num(p.sells)}</span></td>
        <td class="num hide-sm">${p.ch != null ? `<span class="${Number(p.ch) >= 0 ? "up" : "down"}">${pct(p.ch)}</span>` : "—"}</td>
      </tr>`).join("") || `<tr><td colspan="6" class="muted">No Solana pools for this token.</td></tr>`}</tbody>
    </table></div>
    <p class="small muted">From ${ep("/onchain/networks/solana/tokens/{address}/pools")}, with <code>include=base_token,quote_token,dex</code> for the token logos and DEX names. The Solana mint comes from <code>platforms.solana</code> in ${ep("/rwas/{id}")}. DEX logos come from the venue list in ${ep("/rwas/{id}/tickers")}, and DEX links go to GeckoTerminal by DEX id, because the pool data carries a DEX name and id but no logo or site.</p>`;
}

// ---------- 4. holders and trades on Solana ----------
function renderHolders(d, t) {
  const a = d.data?.attributes || {};
  const h = a.holders || {};
  const dist = h.distribution_percentage || {};
  const parts = [["top_10", "Top 10"], ["11_20", "11 to 20"], ["21_40", "21 to 40"], ["rest", "Everyone else"]]
    .map(([k, label], i) => ({ label, v: Number(dist[k]) || 0, i }));
  const yesNo = (v) => (v === "yes" ? "Yes" : v === "no" ? "No" : "Unknown");
  $("#m-holders").innerHTML = `
    <div class="mod-title"><h4 class="tok-title">${tokTitle(t)}</h4><span class="small muted mono">${esc(shortAddr(t.sol))}</span></div>
    <div class="stat-row">
      ${stat("Holders", h.count != null ? num(h.count, { compact: false }) : "—")}
      ${stat("Top-10 share", dist.top_10 != null ? Number(dist.top_10).toFixed(1) + "%" : "—")}
      ${stat("GT Score", a.gt_score != null ? Math.round(a.gt_score) + "/100" : "—")}
    </div>
    <div class="dist" role="img" aria-label="Holder distribution: ${parts.map((p) => `${p.label} ${p.v.toFixed(1)}%`).join(", ")}">
      ${parts.map((p) => `<i class="d${p.i}" style="width:${p.v}%"></i>`).join("")}
    </div>
    <ul class="dist-legend small">${parts.map((p) => `<li><span class="sw d${p.i}"></span>${esc(p.label)} <strong>${p.v.toFixed(1)}%</strong></li>`).join("")}</ul>
    <p class="small muted">Mint authority: <strong class="fg">${yesNo(a.mint_authority)}</strong> · Freeze authority: <strong class="fg">${yesNo(a.freeze_authority)}</strong>. Many tokenized stock issuers keep both to mint against deposits and meet compliance rules. Exchange and custody wallets raise the top-10 share.</p>
    <p class="small muted">From ${ep("/onchain/networks/solana/tokens/{address}/info")}${h.last_updated ? `, updated ${esc(fmtAgo(Date.parse(h.last_updated)))}` : ""}.</p>`;
}

// ---------- live trades feed ----------
// Closest honest version of a stream on a static host: poll the trades endpoint every few seconds through a dedicated
// proxy route (/api/cg-live/..., its own rate limit), only while the section is on screen and the tab is visible, and
// stop after a few minutes without a click, key press or scroll. The hosted proxy forwards HTTP only, and Coingecko's
// WebSocket needs the API key in the connection, so a real stream has to run on your own server (see the panel next to the feed).
// Without the live route (the review artifact, or a host that hasn't added it) the feed replays saved trades, labelled as a replay.
const LIVE_BASE = new URL("../../" + LIVE_PREFIX.replace(/^\//, ""), import.meta.url).pathname.replace(/\/$/, "");
const SHOWN = 10;
const feed = {
  run: 0, t: null, file: "", mode: "", trades: new Map(), cap: 0,
  timer: 0, tick: 0, inflight: false, errors: 0, polls: 0,
  onScreen: false, stopped: false, lastOk: 0, lastInteract: Date.now(), replay: null, sampleAt: "",
};
let feedObserver = null;

function normTrade(x, t) {
  // A trade's "kind" is relative to its pool's base token, and this token can be the quote side,
  // so read the side and amount from whichever leg of the swap is this token.
  const a = x.attributes;
  const buy = a.to_token_address === t.sol ? true : a.from_token_address === t.sol ? false : a.kind === "buy";
  return {
    id: x.id || `${a.tx_hash}:${a.from_token_amount}:${a.to_token_amount}`, buy, at: Date.parse(a.block_timestamp),
    usd: Number(a.volume_in_usd) || 0, amount: Number(buy ? a.to_token_amount : a.from_token_amount), dex: a.pool_dex, tx: a.tx_hash,
  };
}

function stopFeed() {
  feed.run++;
  clearTimeout(feed.timer); clearInterval(feed.tick);
  feed.timer = feed.tick = 0;
  feed.inflight = false;
  feedObserver?.disconnect();
  feedObserver = null;
}

async function startFeed(t, file, run) {
  stopFeed();
  const me = feed.run;
  Object.assign(feed, { t, file, mode: "", trades: new Map(), cap: 0, errors: 0, polls: 0, stopped: false, lastOk: 0, lastInteract: Date.now(), replay: null, onScreen: false });
  const host = $("#m-trades");
  host.innerHTML = `
    <div class="mod-title"><h4>Latest trades</h4><span id="lv-pill" role="status"></span></div>
    <p id="lv-meta" class="small muted lv-meta"></p>
    <div id="lv-flow" class="flow"></div>
    <div class="table-scroll"><table class="rwa-table trades-t">
      <thead><tr><th>When</th><th>Side</th><th class="num hide-sm">Amount</th><th class="num">Value</th><th class="hide-sm">DEX</th><th class="num">Tx</th></tr></thead>
      <tbody id="lv-rows"></tbody>
    </table></div>
    <div class="lv-foot"><span id="lv-note" class="small muted"></span><button id="lv-btn" type="button" class="btn btn-ghost btn-sm" hidden></button></div>
    <p class="small muted lv-ways">Two ways to get trades: poll ${ep("/onchain/networks/solana/tokens/{address}/trades", "the trades endpoint")}, as this demo does every ${LIVE_POLL_MS / 1000} s, or stream each trade as it happens with the <a class="ep" href="${esc(DOCS.OnchainTrade)}" target="_blank" rel="noopener">OnchainTrade WebSocket</a> from your own server. Not financial advice.</p>`;
  $("#lv-btn").onclick = onFeedButton;
  paintStatus();

  // 1. first request through the live route; any failure falls back to the normal route, then to saved trades
  let first;
  try { first = await livePoll(me, 8000, true); } catch { first = null; }
  if (me !== feed.run) return;
  if (first) {
    feed.mode = "live";
  } else {
    let d;
    try { d = await get(C.solTrades(t.sol), "trades", file); } catch (err) { if (me === feed.run) fail($("#m-trades"), err); return; }
    if (me !== feed.run) return;
    const isSample = sampled.has(callKey(...C.solTrades(t.sol)));
    feed.mode = isSample ? "replay" : "snapshot";
    if (isSample) feed.sampleAt = seen.savedAt;
    if (isSample && setupReplay(d.data || [])) { /* replay paints itself */ } else { if (isSample) feed.mode = "saved"; ingest(d.data || [], false); }
  }
  feed.tick = setInterval(() => { refreshAges(); paintStatus(); }, 1000);
  watchFeed(me);
  paintStatus();
  schedule(me, feed.mode === "live" ? LIVE_POLL_MS : 0);
}

/** One request to the live route. Returns the raw rows, or throws. */
async function livePoll(me, timeout = 8000, announce = false) {
  const [path, params] = C.solTradesLive(feed.t.sol);
  const url = LIVE_BASE + path + "?" + new URLSearchParams(params);
  const ctl = new AbortController();
  const to = setTimeout(() => ctl.abort(), timeout);
  const t0 = performance.now();
  try {
    const res = await fetch(url, { headers: { accept: "application/json" }, cache: "no-store", signal: ctl.signal });
    const ms = Math.round(performance.now() - t0);
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { status: res.status });
    const d = await res.json();
    if (!Array.isArray(d?.data)) throw new Error("unexpected response");
    // the X-ray call log gets the first poll of each token; the rest would flood it
    if (announce) window.dispatchEvent(new CustomEvent("cg:call", { detail: { method: "GET", path: path + "?" + new URLSearchParams(params), status: res.status, ms, source: "live", xray: "trades" } }));
    if (me !== feed.run) return null;
    feed.polls++; feed.errors = 0; feed.lastOk = Date.now();
    ingest(d.data, feed.polls > 1);
    return d.data;
  } finally { clearTimeout(to); }
}

function schedule(me, ms) {
  clearTimeout(feed.timer);
  if (me !== feed.run) return;
  feed.timer = setTimeout(() => step(me), ms);
}

const feedActive = () => feed.onScreen && document.visibilityState === "visible" && !feed.stopped;

async function step(me) {
  if (me !== feed.run) return;
  if (!feedActive()) { paintStatus(); return; } // resumed by the observer, the visibility event or the button
  if (feed.mode === "live") {
    if (Date.now() - feed.lastInteract > LIVE_IDLE_MS) { feed.stopped = true; paintStatus(); return; }
    if (!feed.inflight) {
      feed.inflight = true;
      let wait = LIVE_POLL_MS;
      try { await livePoll(me); }
      catch (err) {
        if (me !== feed.run) return;
        feed.errors++;
        wait = err?.status === 429 ? 60000 : Math.min(60000, LIVE_POLL_MS * 2 ** Math.min(feed.errors, 4));
        feed.retryIn = wait;
      } finally { if (me === feed.run) feed.inflight = false; }
      if (me !== feed.run) return;
      paintStatus();
      schedule(me, wait);
    }
  } else if (feed.mode === "replay") {
    const r = feed.replay;
    if (r) { emitReplay(); schedule(me, r.next); }
  }
}

function watchFeed(me) {
  const host = $("#m-trades");
  feedObserver = new IntersectionObserver(([e]) => {
    const was = feedActive();
    feed.onScreen = e.isIntersecting;
    if (!was && feedActive()) schedule(me, 0); // back on screen: catch up straight away
    paintStatus();
  }, { threshold: 0.1 });
  feedObserver.observe(host);
}

document.addEventListener("visibilitychange", () => {
  if (feed.mode && feedActive()) schedule(feed.run, 0);
  paintStatus();
});
// any of these counts as "someone is here"; after LIVE_IDLE_MS without one, live polling stops
for (const ev of ["pointerdown", "keydown", "wheel", "touchstart", "scroll"]) {
  window.addEventListener(ev, () => { feed.lastInteract = Date.now(); }, { passive: true, capture: true });
}

function onFeedButton() {
  if (feed.mode === "snapshot") { startFeed(feed.t, feed.file, state.solRun); return; }
  feed.stopped = false; feed.lastInteract = Date.now(); feed.errors = 0;
  paintStatus();
  schedule(feed.run, 0);
}

// ---- replay of saved trades (artifact preview) ----
function setupReplay(rows) {
  const list = rows.map((x) => normTrade(x, feed.t)).sort((a, b) => a.at - b.at);
  if (list.length < 10) return false; // too few saved trades to replay
  // the oldest trades are "already there"; the rest arrive one by one at a pace based on the real gaps, 0.7 to 4 s apart
  const K = Math.min(24, list.length - 6);
  feed.trades.clear();
  const now = Date.now(), ref = list[K - 1].at;
  list.slice(0, K).forEach((x) => addTrade({ ...x, origAt: x.at, at: now - (ref - x.at), id: x.id + "#0" }, false));
  feed.cap = list.length; // one pass of the saved trades, so a second pass doesn't double-count them in the flow
  feed.replay = { list, i: K, loop: 0, next: 1200 };
  paintFeed([]);
  return true;
}

function emitReplay() {
  const r = feed.replay;
  if (r.i >= r.list.length) { r.i = 0; r.loop++; }
  const x = r.list[r.i++];
  const prev = r.list[r.i - 2];
  addTrade({ ...x, origAt: x.at, at: Date.now(), id: `${x.id}#${r.loop}` }, true);
  const gap = prev ? (x.at - prev.at) / 6 : 1500;
  r.next = Math.min(4000, Math.max(700, gap));
  feed.lastOk = Date.now();
}

// ---- state and drawing ----
function ingest(rows, animate) {
  const fresh = [];
  for (const x of rows) {
    const tr = normTrade(x, feed.t);
    if (feed.trades.has(tr.id)) continue;
    addTrade(tr, false);
    fresh.push(tr);
  }
  fresh.sort((a, b) => b.at - a.at);
  // the first poll paints the table without the highlight; later polls animate what is new
  paintFeed(animate ? fresh : []);
}

function addTrade(tr, paint) {
  feed.trades.set(tr.id, tr);
  if (feed.trades.size > (feed.cap || LIVE_KEEP)) {
    const oldest = [...feed.trades.values()].sort((a, b) => a.at - b.at)[0];
    feed.trades.delete(oldest.id);
  }
  if (paint) paintFeed([tr]);
}

function tradeRow(x, isNew) {
  const t = feed.t;
  const dn = dexLabel(x.dex);
  return `<tr data-id="${esc(x.id)}" class="${isNew ? `tr-new ${x.buy ? "n-buy" : "n-sell"}` : ""}">
    <td class="small nw" data-at="${x.at}" title="${esc(new Date(x.origAt || x.at).toLocaleTimeString("en-US"))}">${esc(fmtAgo(x.at))}</td>
    <td><span class="${x.buy ? "up" : "down"}">${x.buy ? "Buy" : "Sell"}</span></td>
    <td class="num hide-sm">${fmtAmt(x.amount)} ${esc(t.symbol)}</td>
    <td class="num">${usd(x.usd)}</td>
    <td class="hide-sm small nw" data-dex="${esc(x.dex || "")}"><span class="dex-s">${x.dex ? mkPic(dn) : ""}<span>${esc(dn)}</span></span></td>
    <td class="num"><a class="mono small" href="https://solscan.io/tx/${esc(x.tx)}" target="_blank" rel="noopener">${esc(shortAddr(x.tx))}</a></td>
  </tr>`;
}

function paintFeed(fresh) {
  const body = $("#lv-rows");
  if (!body) return;
  const all = [...feed.trades.values()].sort((a, b) => b.at - a.at);
  const top = all.slice(0, SHOWN);
  const have = new Set([...body.children].map((r) => r.dataset.id));
  if (!body.children.length) {
    body.innerHTML = top.map((x) => tradeRow(x, false)).join("") || `<tr><td colspan="6" class="muted">No recent trades.</td></tr>`;
  } else {
    // new trades go in at the top (with the highlight), rows pushed past the list length leave at the bottom
    const add = top.filter((x) => !have.has(x.id));
    const newIds = new Set(fresh.map((x) => x.id));
    for (const x of add.reverse()) body.insertAdjacentHTML("afterbegin", tradeRow(x, newIds.has(x.id)));
    const keep = new Set(top.map((x) => x.id));
    for (const r of [...body.children]) if (!keep.has(r.dataset.id)) r.remove();
  }
  // buy and sell flow over every trade kept in memory
  const buyUsd = all.filter((x) => x.buy).reduce((a, x) => a + x.usd, 0);
  const sellUsd = all.filter((x) => !x.buy).reduce((a, x) => a + x.usd, 0);
  const span = all.length > 1 ? all[0].at - all.at(-1).at : 0;
  const buyShare = buyUsd + sellUsd ? (buyUsd / (buyUsd + sellUsd)) * 100 : 50;
  $("#lv-flow").innerHTML = `
    <div class="flow-bar" role="img" aria-label="Buy volume ${usd(buyUsd, { compact: true })}, sell volume ${usd(sellUsd, { compact: true })}"><i style="width:${buyShare}%"></i></div>
    <div class="flow-l small"><span class="up">Buys ${usd(buyUsd, { compact: true })}</span><span class="muted">last ${all.length} trades${span ? `, ${fmtSpan(span)}` : ""}</span><span class="down">Sells ${usd(sellUsd, { compact: true })}</span></div>`;
}

function refreshAges() {
  document.querySelectorAll("#lv-rows [data-at]").forEach((td) => { td.textContent = fmtAgo(Number(td.dataset.at)); });
}

function paintStatus() {
  const pill = $("#lv-pill"), meta = $("#lv-meta"), btn = $("#lv-btn"), note = $("#lv-note");
  if (!pill) return;
  const newest = [...feed.trades.values()].reduce((m, x) => Math.max(m, x.at), 0);
  const set = (cls, label, metaTxt, noteTxt = "", button = "") => {
    pill.innerHTML = `<span class="badge ${cls}">${label}</span>`;
    meta.textContent = metaTxt;
    note.textContent = noteTxt;
    btn.hidden = !button;
    btn.textContent = button;
  };
  const secs = Math.max(0, Math.round((Date.now() - feed.lastOk) / 1000));
  if (!feed.mode) return set("badge-plan", "Connecting", "Asking the API for the latest trades.");
  if (feed.mode === "replay") {
    const day = feed.sampleAt ? fmtDay(Date.parse(feed.sampleAt)) : "";
    return set("badge-recorded", "Replay", `Saved trades${day ? ` from ${day}` : ""}, replayed at a similar pace. The live feed polls the API every ${LIVE_POLL_MS / 1000} s on the hosted kit.`, feedActive() ? "" : "Paused while off screen.");
  }
  if (feed.mode === "saved") return set("badge-recorded", "Saved data", `Saved trades${feed.sampleAt ? ` from ${fmtDay(Date.parse(feed.sampleAt))}` : ""}. This token traded too rarely to replay.`);
  if (feed.mode === "snapshot") return set("badge-soon", "Snapshot", "Not live here: this host has no live proxy route, so this is the latest trades fetched once.", "", "Refresh");
  if (feed.stopped) return set("badge-soon", "Paused", `Stopped after ${LIVE_IDLE_MS / 60000} minutes without activity, to protect the API rate limit.`, "", "Resume live trades");
  if (!feed.onScreen || document.visibilityState !== "visible") return set("badge-soon", "Paused", "Paused while this section is off screen or the tab is hidden. It catches up when you come back.");
  const age = newest ? `newest trade ${fmtAgo(newest)}` : "no trades yet";
  const upd = feed.lastOk ? `updated ${secs}s ago` : "waiting for the first update";
  if (feed.errors >= 2) return set("badge-soon", "Reconnecting", `Can't reach the API (${feed.errors} failed polls), trying again in ${Math.round((feed.retryIn || LIVE_POLL_MS) / 1000)} s.`);
  set("badge-live live-badge", "Live", `${upd} · polling every ${LIVE_POLL_MS / 1000} s · ${age}`);
}

/** Dex names arrive with the pools; refill the trades table's DEX cells then. */
function refreshTradeDex() {
  document.querySelectorAll("#lv-rows [data-dex]").forEach((td) => {
    const id = td.dataset.dex;
    if (id) td.innerHTML = `<span class="dex-s">${mkPic(dexLabel(id))}<span>${esc(dexLabel(id))}</span></span>`;
  });
}

// ---------- 5. moves while the US market is closed ----------
const etFmt = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
});

function etParts(ms) {
  const p = Object.fromEntries(etFmt.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, wd: p.weekday, mins: Number(p.hour) * 60 + Number(p.minute) };
}

/** "open" (NYSE regular session), "overnight" (weekday outside it) or "closed" (weekend or holiday). */
function session(ms) {
  const { date, wd, mins } = etParts(ms);
  if (wd === "Sat" || wd === "Sun" || NYSE_HOLIDAYS.includes(date)) return "closed";
  const close = NYSE_EARLY_CLOSE.includes(date) ? 13 * 60 : 16 * 60;
  return mins >= 9 * 60 + 30 && mins < close ? "open" : "overnight";
}

function renderOffHours(d, t) {
  const el = $("#m-offhours");
  const pts = (d.prices || []).filter((p) => p[1] > 0);
  if (pts.length < 24) { el.innerHTML = `<p class="small muted">Not enough hourly history for ${esc(t.symbol)} yet.</p>`; return; }

  // split every hour-to-hour move by the NYSE session it happened in
  const B = { open: { h: 0, abs: 0 }, overnight: { h: 0, abs: 0 }, closed: { h: 0, abs: 0 } };
  const segs = [];
  for (let i = 1; i < pts.length; i++) {
    const [t0, p0] = pts[i - 1], [t1, p1] = pts[i];
    const s = session((t0 + t1) / 2);
    B[s].h += (t1 - t0) / 3.6e6;
    B[s].abs += Math.abs(Math.log(p1 / p0));
    segs.push({ t0, t1, s, p0, p1 });
  }
  const totalAbs = B.open.abs + B.overnight.abs + B.closed.abs || 1;
  const totalH = B.open.h + B.overnight.h + B.closed.h || 1;
  const offMove = ((B.overnight.abs + B.closed.abs) / totalAbs) * 100;
  const offHours = ((B.overnight.h + B.closed.h) / totalH) * 100;
  const perHour = (b) => (b.h ? (b.abs / b.h) * 100 : 0);

  // stretches with the market closed that include a weekend or holiday
  const breaks = [];
  let cur = null;
  for (const s of segs) {
    if (s.s !== "open") {
      if (!cur) cur = { t0: s.t0, p0: s.p0, weekend: false };
      cur.t1 = s.t1; cur.p1 = s.p1; if (s.s === "closed") cur.weekend = true;
    } else if (cur) { cur.done = true; breaks.push(cur); cur = null; }
  }
  if (cur) { cur.done = false; breaks.push(cur); }
  const weekends = breaks.filter((b) => b.weekend).slice(-4).reverse();
  const latest = weekends[0];

  const bands = [];
  for (const s of segs) {
    if (s.s === "open") continue;
    const last = bands.at(-1);
    if (last && last.cls === s.s && last.x1 === s.t0) last.x1 = s.t1;
    else bands.push({ x0: s.t0, x1: s.t1, cls: s.s });
  }

  const moveOf = (b) => ((b.p1 - b.p0) / b.p0) * 100;
  el.innerHTML = `
    <div class="mod-title"><h4 class="tok-title">${tokTitle(t)}</h4><span class="small muted">last 30 days, hourly</span></div>
    <p class="off-head">The US market was closed for <strong>${offHours.toFixed(0)}%</strong> of these hours. <strong>${offMove.toFixed(0)}%</strong> of the token's hourly price movement happened in them.</p>
    <div class="stat-row">
      ${stat("Market hours", perHour(B.open).toFixed(3) + "%", "average move per hour")}
      ${stat("Weeknights", perHour(B.overnight).toFixed(3) + "%", "average move per hour")}
      ${stat("Weekends and holidays", perHour(B.closed).toFixed(3) + "%", "average move per hour")}
      ${latest ? stat(latest.done ? "Last weekend" : "Since the last close", `<span class="${moveOf(latest) >= 0 ? "up" : "down"}">${pct(moveOf(latest))}</span>`, `${esc(fmtET(latest.t0))} to ${latest.done ? esc(fmtET(latest.t1)) : "now"}`) : ""}
    </div>
    <div class="chart-host"></div>
    <div class="off-legend small"><span><i class="sw band-open"></i>NYSE open</span><span><i class="sw band-overnight"></i>Weeknight</span><span><i class="sw band-closed"></i>Weekend or holiday</span></div>
    ${weekends.length ? `<div class="table-scroll"><table class="rwa-table">
      <thead><tr><th>Market closed</th><th class="num hide-sm">From</th><th class="num hide-sm">To</th><th class="num">Move</th></tr></thead>
      <tbody>${weekends.map((b) => `<tr><td class="small">${esc(fmtET(b.t0))} to ${b.done ? esc(fmtET(b.t1)) : "now"}</td><td class="num hide-sm">${usd(b.p0)}</td><td class="num hide-sm">${usd(b.p1)}</td><td class="num"><span class="${moveOf(b) >= 0 ? "up" : "down"}">${pct(moveOf(b))}</span></td></tr>`).join("")}</tbody>
    </table></div>` : ""}
    ${state.rwa?.asset_type === "commodity" ? `<p class="note small">Gold's own reference markets trade nearly around the clock on weekdays, so the NYSE split matters less here than for a stock. The weekend rows still show how the token trades while traditional venues are closed.</p>` : ""}
    <p class="small muted">Hourly prices from ${ep("/coins/{id}/market_chart", `/coins/${t.id}/market_chart`)}. Sessions use NYSE hours (9:30 to 16:00 ET) with 2026 holidays and early closes. Extended-hours trading counts as weeknight.</p>`;
  lineChart($(".chart-host", el), { points: pts, bands, fmt: (v) => usd(v), fmtX: fmtET, height: 200 });
}

// ---------- 6. issuer ranking ----------
async function loadLeaderboard() {
  const el = $("#m-leaderboard");
  const btn = $("#lb-load");
  btn.disabled = true;
  const prog = $("#lb-progress");
  try {
    const list = await get(C.issuers(), "leaderboard");
    let done = 0;
    const rows = [];
    prog.textContent = `0 of ${list.length}`;
    await mapLimit(list, 4, async (it) => {
      try {
        const d = await get(C.issuer(it.id), "leaderboard");
        const mc = d.market_cap || 0, ch = d.market_cap_change_24h || 0;
        const tokens = d.tokens || [];
        rows.push({ id: it.id, img: d.image?.small || d.image?.thumb, name: d.name || it.name, mc, chg: mc - ch ? (ch / (mc - ch)) * 100 : null, vol: d.volume_24h, n: tokens.length, sol: tokens.filter((x) => x.platforms?.solana).length });
      } catch { rows.push({ id: it.id, name: it.name, mc: 0, failed: true }); }
      prog.textContent = `${++done} of ${list.length}`;
    });
    rows.sort((a, b) => b.mc - a.mc);
    const total = rows.reduce((a, r) => a + r.mc, 0) || 1;
    const top = rows[0]?.mc || 1;
    const solTotal = rows.reduce((a, r) => a + (r.sol || 0), 0), tokTotal = rows.reduce((a, r) => a + (r.n || 0), 0);
    let all = false;
    const draw = () => {
      const shown = all ? rows : rows.slice(0, 12);
      el.innerHTML = `
        <div class="mod-title"><h4>${rows.length} issuers by tokenized market cap</h4><span class="small muted">${usd(total, { compact: true })} across ${num(tokTotal, { compact: false })} tokens, ${num(solTotal, { compact: false })} with a Solana mint</span></div>
        <div class="table-scroll"><table class="rwa-table">
          <thead><tr><th class="hide-sm">#</th><th>Issuer</th><th class="num">Market cap</th><th class="num hide-sm">24h</th><th class="num hide-sm">24h volume</th><th class="num hide-sm">Tokens</th><th class="num">On Solana</th></tr></thead>
          <tbody>${shown.map((r, i) => `<tr>
            <td class="muted hide-sm">${i + 1}</td>
            <td><div class="iss">${pic("issuers", r.id, r.img, r.name, "sq")}<div><strong>${esc(r.name)}</strong><small class="show-sm">${r.n ?? 0} token${r.n === 1 ? "" : "s"}</small></div></div></td>
            <td class="num"><div>${r.failed ? "—" : usd(r.mc, { compact: true })}</div><div class="mini-bar" aria-hidden="true"><i style="width:${Math.max((r.mc / top) * 100, 0.5)}%"></i></div></td>
            <td class="num hide-sm">${r.chg != null ? `<span class="${r.chg >= 0 ? "up" : "down"}">${pct(r.chg)}</span>` : "—"}</td>
            <td class="num hide-sm">${usd(r.vol, { compact: true })}</td>
            <td class="num hide-sm">${r.n ?? "—"}</td>
            <td class="num">${r.sol ? `<span class="chip chip-sol">${r.sol}</span>` : `<span class="muted">0</span>`}</td>
          </tr>`).join("")}</tbody>
        </table></div>
        ${rows.length > 12 ? `<button type="button" class="btn btn-ghost btn-sm" data-lball>${all ? "Show top 12" : `Show all ${rows.length}`}</button>` : ""}
        <p class="small muted">One call to ${ep("/rwas/issuers/list")}, then one ${ep("/rwas/issuers/{id}")} call per issuer. Issuer logos are the <code>image</code> field of each issuer.</p>`;
    };
    el.onclick = (e) => { if (e.target.closest("[data-lball]")) { all = !all; draw(); } };
    draw();
  } catch (err) {
    btn.disabled = false;
    fail(prog, err);
  }
}

async function mapLimit(items, limit, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) await fn(items[i++]);
  }));
}

// ---------- chart ----------
let chartId = 0;
/** Responsive SVG area chart with a hover readout. points = [[ms, value], ...] */
function lineChart(host, { points, bands = [], fmt = String, fmtX = fmtDay, height = 180, mini = false }) {
  if (!host) return;
  if (!points?.length) { host.innerHTML = `<p class="small muted">No chart data.</p>`; return; }
  const W = 1000, H = 300, gid = `rwa-g${++chartId}`;
  const x0 = points[0][0], x1 = points.at(-1)[0] || x0 + 1;
  const ys = points.map((p) => p[1]);
  let lo = Math.min(...ys), hi = Math.max(...ys);
  const padY = (hi - lo) * 0.08 || hi * 0.01 || 1; lo -= padY; hi += padY;
  const X = (t) => ((t - x0) / (x1 - x0 || 1)) * W;
  const Y = (v) => H - ((v - lo) / (hi - lo)) * H;
  const line = points.map((p, i) => `${i ? "L" : "M"}${X(p[0]).toFixed(1)},${Y(p[1]).toFixed(1)}`).join("");
  const color = points.at(-1)[1] < points[0][1] ? "var(--red)" : "var(--green-face)";
  host.innerHTML = `
    <div class="ch" style="height:${height}px">
      <svg viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".3"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
        ${bands.map((b) => `<rect class="band-${b.cls}" x="${X(b.x0).toFixed(1)}" y="0" width="${Math.max(0.5, X(b.x1) - X(b.x0)).toFixed(1)}" height="${H}"/>`).join("")}
        <path d="${line}L${W},${H}L0,${H}Z" fill="url(#${gid})"/>
        <path class="ch-line" style="stroke:${color}" d="${line}" vector-effect="non-scaling-stroke"/>
      </svg>
      ${mini ? "" : `<span class="ch-y ch-hi">${esc(fmt(hi - padY))}</span><span class="ch-y ch-lo">${esc(fmt(lo + padY))}</span>`}
      <div class="ch-cross" hidden></div><div class="ch-tip" hidden></div>
    </div>
    ${mini ? "" : `<div class="ch-x small muted"><span>${esc(fmtX(x0))}</span><span>${esc(fmtX(x1))}</span></div>`}`;
  const box = $(".ch", host), cross = $(".ch-cross", host), tip = $(".ch-tip", host);
  const move = (e) => {
    const r = box.getBoundingClientRect();
    const t = x0 + Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * (x1 - x0);
    let a = 0, b = points.length - 1;
    while (b - a > 1) { const m = (a + b) >> 1; if (points[m][0] < t) a = m; else b = m; }
    const p = Math.abs(points[a][0] - t) < Math.abs(points[b][0] - t) ? points[a] : points[b];
    const px = (X(p[0]) / W) * r.width;
    cross.hidden = tip.hidden = false;
    cross.style.left = `${px}px`;
    tip.innerHTML = `<strong>${esc(fmt(p[1]))}</strong><span>${esc(fmtX(p[0]))}</span>`;
    tip.style.left = `${Math.min(Math.max(px, 60), r.width - 60)}px`;
  };
  box.addEventListener("pointermove", move);
  box.addEventListener("pointerdown", move);
  box.addEventListener("pointerleave", () => { cross.hidden = tip.hidden = true; });
}

// ---------- small helpers ----------
function loading(el) {
  if (el) el.innerHTML = `<div class="rwa-loading" aria-busy="true"><span></span><span></span><span></span></div>`;
}

function fail(el, err) {
  if (!el) return;
  const msg = err?.status === 429
    ? "The kit's API proxy is rate limiting this browser. Wait a minute and reload."
    : `Couldn't load this part (${esc(err?.message || "unknown error")}).`;
  el.innerHTML = `<div class="note warn small">${msg}</div>`;
}

function fmtAmt(n) {
  if (!n) return "0";
  return n < 0.01 ? Number(n.toPrecision(2)).toString() : num(n);
}

function fmtDay(ms) {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

function fmtMonth(ms) {
  return new Date(ms).toLocaleDateString("en-US", { month: "short", year: "numeric" });
}

function fmtET(ms) {
  return new Date(ms).toLocaleString("en-US", { timeZone: "America/New_York", weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }) + " ET";
}

function fmtAgo(ms) {
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 60) return `${Math.round(s)}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} days ago`;
}

function fmtSpan(ms) {
  const m = ms / 60000;
  if (m < 90) return `${Math.max(1, Math.round(m))} min`;
  if (m < 60 * 48) return `${Math.round(m / 60)} hours`;
  return `${Math.round(m / 1440)} days`;
}
