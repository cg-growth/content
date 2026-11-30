// 24/7 market agent: charts, logos and the visual parts of the brief (SVG, no libraries).
import { esc, usd, pct, loadJSON } from "../../shared/cg.js";
import { portfolioSeries } from "./tools.js";

const UP = "#80e038", DOWN = "#f0616d";

// ---------- logos (site/assets/wall.json, data URIs keyed by symbol) ----------
const LOGOS = {};
export async function loadLogos() {
  try {
    const wall = await loadJSON(new URL("../../assets/wall.json", import.meta.url).href);
    for (const g of wall.groups) for (const i of g.items) if (i.s && !LOGOS[i.s]) LOGOS[i.s] = i.img;
  } catch { /* initials instead */ }
}
const key = (s) => String(s || "").replace(/^\$/, "").toUpperCase();
export function logo(sym, cls = "") {
  const k = key(sym);
  return LOGOS[k] && /^data:image\//.test(LOGOS[k])
    ? `<img class="ma-logo ${cls}" src="${LOGOS[k]}" alt="">`
    : `<span class="ma-logo ma-logo-f ${cls}" aria-hidden="true">${esc(k.slice(0, 3))}</span>`;
}

// ---------- citations: {{c1,c2|text}} -> button that opens the call ----------
export function cite(text) {
  return String(text ?? "").replace(/\{\{([c0-9,\s]+)\|(.+?)\}\}/g, (_, ids, t) => `<button type="button" class="ma-ref" data-refs="${ids.replace(/\s/g, "")}" title="Calls ${ids.replace(/\s/g, "")}">${t}</button>`);
}
export function inline(s) {
  return cite(esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>"));
}

// ---------- charts ----------
let gid = 0;
const tone = (v) => (v > 0 ? "up" : v < 0 ? "down" : "");
const hm = (t) => new Date(t).toISOString().slice(11, 16);

/** Area chart over time. series [[ms, value]]; marker: ms timestamp for a dashed line (a headline). */
export function areaChart(series, { h = 84, marker, color } = {}) {
  if (!series || series.length < 2) return "";
  const w = 320;
  const t0 = series[0][0], t1 = series.at(-1)[0];
  const vs = series.map((p) => p[1]);
  const min = Math.min(...vs), max = Math.max(...vs);
  const x = (t) => ((t - t0) / (t1 - t0 || 1)) * w;
  const y = (v) => h - 6 - ((v - min) / (max - min || 1)) * (h - 14);
  const line = series.map(([t, v], i) => `${i ? "L" : "M"}${x(t).toFixed(1)},${y(v).toFixed(1)}`).join("");
  const c = color || (vs.at(-1) >= vs[0] ? UP : DOWN);
  const id = `ma-g${++gid}`;
  let mk = "";
  if (marker && marker >= t0 && marker <= t1) {
    const mx = x(marker).toFixed(1);
    mk = `<line x1="${mx}" x2="${mx}" y1="0" y2="${h}" stroke="#becbda" stroke-opacity=".55" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>`;
  }
  return `<svg class="ma-chart" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="height:${h}px" aria-hidden="true">
    <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c}" stop-opacity=".32"/><stop offset="1" stop-color="${c}" stop-opacity="0"/></linearGradient></defs>
    <path d="${line}L${w},${h}L0,${h}Z" fill="url(#${id})"/>${mk}
    <path d="${line}" fill="none" stroke="${c}" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}

function portfolioFig(p, { label, change, end } = {}) {
  return `<figure class="ma-fig" data-xray="chart">
    <div class="ma-fig-head"><span>${esc(label || `Top ${p.coins.length} holdings, 24h`)}</span><b class="${tone(p.change_pct)}">${change ? cite(change) : esc(pct(p.change_pct))}</b></div>
    ${areaChart(p.series)}
    <div class="ma-fig-foot"><span>${hm(p.series[0][0])} UTC</span><span>${esc(p.coins.join(" · "))}</span><span>${end ? cite(end) : esc(usd(p.end, { compact: true }))}</span></div>
  </figure>`;
}

// ---------- brief blocks ----------
export function blockHTML(b) {
  if (b.ul) return `<ul>${b.ul.map((li) => `<li>${inline(li)}</li>`).join("")}</ul>`;
  if (b.note) return `<p class="ma-note">${inline(b.note)}</p>`;
  if (b.h) return `<p><strong>${inline(b.h)}</strong></p>`;
  if (b.portfolio) return portfolioFig(b.portfolio, { label: b.portfolio.label, change: b.portfolio.change, end: b.portfolio.end_label });
  if (b.headlines) {
    return `<div class="ma-heads">${b.headlines.map((x) => `
      <div class="ma-head-card" data-xray="price-since">
        <div class="ma-hc-top">${logo(x.symbol)}<strong>${esc(x.symbol)}</strong><span class="muted">${cite(x.held)} held</span>${x.move ? `<span class="ma-chg ${tone(x.move.change_pct)}">${cite(x.move.change)}</span>` : ""}</div>
        <p class="ma-hc-title">${x.url ? `<a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.title)}</a>` : esc(x.title)}</p>
        <p class="ma-hc-src">${esc(x.source)} · ${cite(x.time)}</p>
        ${x.move?.series ? areaChart(x.move.series, { h: 56, marker: Date.parse(x.posted_at) }) + `<p class="ma-hc-src">Since the headline: ${cite(x.move.from)} to ${cite(x.move.to)}</p>` : ""}
      </div>`).join("")}</div>`;
  }
  if (b.bars) {
    const max = Math.max(...b.bars.map((r) => Math.abs(r.value)), 1);
    return `<figure class="ma-fig"><div class="ma-fig-head"><span>${esc(b.label || "")}</span></div>
      <div class="ma-bars">${b.bars.map((r) => {
        const w = (Math.abs(r.value) / max) * 50;
        return `<div class="ma-bar">${logo(r.symbol)}<span class="sym">${esc(r.symbol)}</span>
          <span class="track"><i class="${r.value < 0 ? "neg" : "pos"}" style="width:${w.toFixed(1)}%;${r.value < 0 ? `right:50%` : `left:50%`}"></i></span>
          <span class="val ${tone(r.value)}">${cite(r.label)}<small>${cite(r.sub || "")}</small></span></div>`;
      }).join("")}</div></figure>`;
  }
  if (b.coins) {
    const mag = (v) => Math.sqrt(Math.abs(v || 0));
    const max = Math.max(...b.coins.map((c) => mag(c.change_pct)), 1);
    return `<figure class="ma-fig"><div class="ma-fig-head"><span>${esc(b.label || "")}</span></div>
      <div class="ma-coins">${b.coins.map((c) => `
        <div class="ma-coin">${logo(c.symbol)}<span class="nm"><strong>${esc(c.symbol)}</strong><small>${esc(c.name || "")}${c.rank ? ` · rank ${cite(c.rank)}` : ""}</small></span>
          <span class="track"><i class="${(c.change_pct || 0) < 0 ? "neg" : "pos"}" style="width:${((mag(c.change_pct) / max) * 100).toFixed(1)}%"></i></span>
          <span class="val ${tone(c.change_pct)}">${c.change ? cite(c.change) : ""}</span></div>`).join("")}</div></figure>`;
  }
  if (b.stats) {
    return `<div class="ma-stats">${b.stats.map((s) => `<div class="ma-stat"><span>${esc(s.label)}</span><b class="${s.tone || ""}">${cite(s.value)}</b></div>`).join("")}</div>`;
  }
  return `<p>${inline(b.p || "")}</p>`;
}

// ---------- tool result visuals (replay and live) ----------
const chip = (sym, text, cls = "") => `<span class="ma-tchip ${cls}">${logo(sym, "sm")}<b>${esc(key(sym))}</b>${text ? ` <span>${esc(text)}</span>` : ""}</span>`;
const short = (s, n = 70) => (s.length > n ? s.slice(0, n - 1) + "…" : s);

/** ctx.holdings: the run's get_wallet_holdings result, if any */
export function toolVisual(tool, r, ctx = {}) {
  if (!r || r.error) return "";
  switch (tool) {
    case "get_wallet_holdings":
      if (r.warning) return `<p class="ma-tv-note">${esc(r.warning)}</p>`;
      return `<div class="ma-tv"><span class="ma-tv-big">${esc(usd(r.total_value_usd, { compact: true }))}</span><span class="muted">${r.listed_tokens} listed tokens</span></div>
        <div class="ma-tchips">${r.holdings.slice(0, 6).map((h) => chip(h.symbol, usd(h.value_usd, { compact: true }))).join("")}</div>`;
    case "get_price_history": {
      const p = portfolioSeries(ctx.holdings, r);
      if (p) return portfolioFig(p);
      const [id, s] = Object.entries(r.series || {})[0] || [];
      return s ? `<div class="ma-tv"><span class="muted">${esc(id)}</span><b class="${tone(r.change_pct[id])}">${esc(pct(r.change_pct[id]))}</b></div>${areaChart(s, { h: 56 })}` : "";
    }
    case "get_price_since":
      if (!r.series) return "";
      return `<div class="ma-tv"><span class="muted">${esc(r.coin_id)} since ${hm(Date.parse(r.since))} UTC</span><b class="${tone(r.change_pct)}">${esc(pct(r.change_pct))}</b></div>${areaChart(r.series, { h: 48, marker: Date.parse(r.since) })}`;
    case "get_top_movers":
      return `<div class="ma-tchips">${[...(r.top_gainers || []).slice(0, 3), ...(r.top_losers || []).slice(0, 3)].map((c) => chip(c.symbol, pct(c.change_pct), tone(c.change_pct))).join("")}</div>`;
    case "get_trending":
      return `<div class="ma-tchips">${(r.coins || []).slice(0, 7).map((c) => chip(c.symbol, pct(c.change_24h_pct), tone(c.change_24h_pct))).join("")}</div>`;
    case "get_global":
      return `<div class="ma-tchips"><span class="ma-tchip"><span>Market cap</span> <b>${esc(usd(r.total_market_cap_usd, { compact: true }))}</b></span><span class="ma-tchip ${tone(r.market_cap_change_24h_pct)}"><span>24h</span> <b>${esc(pct(r.market_cap_change_24h_pct))}</b></span>${(r.dominance || []).slice(0, 2).map((d) => `<span class="ma-tchip"><span>${esc(d.symbol)}</span> <b>${d.pct.toFixed(1)}%</b></span>`).join("")}</div>`;
    case "get_news":
    case "get_insights": {
      if (r.unavailable) return `<p class="ma-tv-note">${esc(r.note)}</p>`;
      const items = r.items || [];
      const heldMap = new Map((ctx.holdings?.holdings || []).map((h) => [h.coin_id, h.symbol]));
      const hits = [...new Set(items.flatMap((x) => (x.related_coin_ids || []).filter((id) => heldMap.has(id))))].map((id) => heldMap.get(id));
      return `<p class="ma-tv-note">${items.length} ${tool === "get_news" ? "headlines" : "insights"}${hits.length ? `, mentioning ${hits.length} of the wallet's holdings` : ""}. Latest: “${esc(short(items[0]?.title || ""))}”</p>${hits.length ? `<div class="ma-tchips">${hits.map((s) => chip(s, "", "hit")).join("")}</div>` : ""}`;
    }
    case "get_wallet_pnl":
      return `<div class="ma-tchips"><span class="ma-tchip ${tone(r.total_realized_pnl_usd)}"><span>Realized</span> <b>${esc(usd(r.total_realized_pnl_usd, { compact: true }))}</b></span><span class="ma-tchip ${tone(r.total_unrealized_pnl_usd)}"><span>Unrealized</span> <b>${esc(usd(r.total_unrealized_pnl_usd, { compact: true }))}</b></span><span class="ma-tchip"><span>Tokens traded</span> <b>${esc(String(r.tokens_traded ?? 0))}</b></span></div>`;
    case "get_coin_prices":
      return `<div class="ma-tchips">${Object.entries(r.prices || {}).slice(0, 8).map(([id, p]) => `<span class="ma-tchip ${tone(p.change_24h_pct)}"><span>${esc(id)}</span> <b>${esc(usd(p.usd))}</b> <span>${esc(pct(p.change_24h_pct))}</span></span>`).join("")}</div>`;
    default:
      return "";
  }
}

/** Side card: total, 24h chart (when the run has price history) and holdings with logos */
export function portfolioCard(holdings, history) {
  const p = portfolioSeries(holdings, history);
  const rows = holdings.holdings.slice(0, 7).map((h) => `
    <li>${logo(h.symbol)}<span class="sym">${esc(h.symbol)}</span><span class="val">${usd(h.value_usd, { compact: true })}</span><span class="chg ${tone(h.change_24h_pct)}">${pct(h.change_24h_pct)}</span></li>`).join("");
  return `
    <div class="ma-total">${usd(holdings.total_value_usd, { compact: true })}</div>
    <p class="small muted ma-sub">Tokens listed on Coingecko, valued at current prices</p>
    ${p ? `<div class="ma-fig-head"><span>Top ${p.coins.length}, 24h</span><b class="${tone(p.change_pct)}">${pct(p.change_pct)}</b></div>${areaChart(p.series, { h: 70 })}` : ""}
    <ul class="ma-rows">${rows}</ul>
    ${holdings.holdings.length > 7 ? `<p class="small muted ma-sub">${holdings.holdings.length - 7} more listed holdings${holdings.unlisted_or_unpriced_tokens ? `, ${holdings.unlisted_or_unpriced_tokens} unlisted tokens not valued` : ""}</p>` : ""}`;
}
