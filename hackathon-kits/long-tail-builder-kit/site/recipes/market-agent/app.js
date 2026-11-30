// 24/7 market agent: recipe app (vanilla ES module, no build step).
//
// Two modes on one page:
//   1. Replay (default): plays a recorded run from ./data (tool calls into the X-ray call log, then the brief).
//   2. Live: the visitor's own AI model API key (Anthropic, OpenAI, OpenRouter or Google Gemini), held in memory
//      only. ./providers.js runs the tool-use loop from the browser; the tools (./tools.js) call Coingecko through
//      cgGet() and the kit's proxy, and read Solana balances through the kit's /api/solana-rpc route.

import { cgGet, replayCall, loadJSON, esc, shortAddr } from "../../shared/cg.js";
import { mountXray } from "../../shared/xray.js";
import { TOOL_DEFS, createTools, systemPrompt } from "./tools.js";
import { loadLogos, blockHTML, toolVisual, portfolioCard } from "./viz.js";
import { PROVIDERS, ANTHROPIC_MODELS, ANTHROPIC_DEFAULT, ProviderError, keyMismatch, listModels, pickDefault, runAgent } from "./providers.js";

// Solana RPC for the live mode: the kit's own route (POST, JSON-RPC body), with Solana's public mainnet RPC
// behind it on the hosted kit and in dev/server.mjs. Same route as the wallet recipe.
const KIT_RPC = new URL("../../api/solana-rpc", import.meta.url).href;
const MAX_TURNS = 10;
const DEFAULT_RUN = "news";

const TOOL_LABEL = {
  get_wallet_holdings: "Wallet holdings", get_news: "News", get_insights: "Insights", get_trending: "Trending",
  get_top_movers: "Top movers", get_global: "Global market", get_price_since: "Price since headline",
  get_coin_prices: "Coin prices", get_wallet_pnl: "Wallet PnL",
};
const TOOL_XRAY = {
  get_wallet_holdings: "holdings", get_news: "news", get_insights: "news", get_trending: "trending", get_top_movers: "movers",
  get_global: "market", get_price_since: "price-since", get_price_history: "chart", get_coin_prices: "market", get_wallet_pnl: "pnl",
};
const DOCS = "https://docs.coingecko.com/reference/";
const TOOL_ENDPOINTS = {
  get_wallet_holdings: [["/onchain/networks/solana/tokens/multi/{addresses}", "tokens-data-contract-addresses"], ["/simple/price", "simple-price"]],
  get_news: [["/news", "news"]],
  get_insights: [["/insights", "insights"]],
  get_trending: [["/search/trending", "trending-search"]],
  get_top_movers: [["/coins/top_gainers_losers", "coins-top-gainers-losers"]],
  get_global: [["/global", "crypto-global"]],
  get_price_since: [["/coins/{id}/market_chart/range", "coins-id-market-chart-range"]],
  get_price_history: [["/coins/{id}/market_chart", "coins-id-market-chart"]],
  get_coin_prices: [["/simple/price", "simple-price"]],
  get_wallet_pnl: [["/onchain/wallets/{address}/pnl", "wallet-pnl"]],
};
// Inside the Claude artifact preview, network calls are blocked, so live mode can't run there.
const IN_PREVIEW = !/^https?:$/.test(location.protocol) || /claude|anthropic/i.test(location.hostname);

const $ = (s, el = document) => el.querySelector(s);
const qs = (p = {}) => {
  const e = Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return e.length ? "?" + new URLSearchParams(e).toString() : "";
};
const fmtDate = (iso) => new Date(iso).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";

// ---------------------------------------------------------------------------------------------
// Transcript rendering (shared by replay and live)
// ---------------------------------------------------------------------------------------------

// position of el inside the feed's scrollable content
const topIn = (feed, el) => el.getBoundingClientRect().top - feed.getBoundingClientRect().top + feed.scrollTop;

function scrollFeed(feed, el) {
  // keep the newest step in view inside the feed only (never scroll the page)
  feed.scrollTop = Math.max(0, topIn(feed, el) + el.offsetHeight - feed.clientHeight + 12);
}

function addUser(feed, text) {
  const el = document.createElement("div");
  el.className = "ma-user";
  el.textContent = text;
  feed.append(el);
  return el;
}

function addThink(feed, text, { pending = false } = {}) {
  const el = document.createElement("div");
  el.className = "ma-think" + (pending ? " pending" : "");
  el.innerHTML = pending ? `<span class="ma-dots">Thinking</span>` : esc(text);
  feed.append(el);
  scrollFeed(feed, el);
  return {
    el,
    done(t) { el.classList.remove("pending"); el.textContent = t; scrollFeed(feed, el); },
  };
}

function inputSummary(tool, input = {}) {
  const parts = Object.entries(input)
    .filter(([, v]) => v !== "" && v !== undefined)
    .map(([k, v]) => `${k}: ${Array.isArray(v) ? v.join(",") : k === "address" ? shortAddr(String(v)) : String(v)}`);
  return parts.join(" · ");
}

function addTool(feed, tool, input) {
  const el = document.createElement("div");
  el.className = "ma-tool pending";
  el.dataset.xray = TOOL_XRAY[tool] || "market";
  const eps = (TOOL_ENDPOINTS[tool] || []).map(([path, doc]) => `<a class="ma-ep" href="${DOCS}${doc}" target="_blank" rel="noopener">${esc(path)}</a>`).join("");
  el.innerHTML = `
    <div class="ma-tool-head">
      <span class="ma-tname">${esc(tool)}</span>
      <span class="ma-tinput">${esc(inputSummary(tool, input))}</span>
      <span class="spacer"></span>
      <span class="ma-tstate">running</span>
    </div>
    ${eps ? `<div class="ma-eps">Coingecko endpoint${(TOOL_ENDPOINTS[tool] || []).length > 1 ? "s" : ""}: ${eps}</div>` : ""}
    <div class="ma-tv-wrap"></div>
    <div class="ma-calls"></div>`;
  feed.append(el);
  scrollFeed(feed, el);
  return {
    el,
    addCall(c) {
      const d = document.createElement("details");
      d.className = "ma-call" + (c.status >= 400 || c.status === 0 ? " err" : "");
      d.dataset.call = c.id;
      const rpc = c.api === "solana-rpc";
      d.innerHTML = `
        <summary><span class="ma-cid">${esc(c.id)}</span><span class="ma-m ${rpc ? "rpc" : ""}">${esc(c.method)}</span><span class="ma-path">${esc(c.path)}</span><span class="ma-cmeta">${esc(String(c.status))}${c.ms ? ` · ${c.ms} ms` : ""}</span></summary>
        <pre></pre>`;
      d.addEventListener("toggle", () => {
        const pre = d.querySelector("pre");
        if (d.open && !pre.textContent) pre.textContent = JSON.stringify(c.response, null, 1).slice(0, 6000);
      });
      el.querySelector(".ma-calls").append(d);
      scrollFeed(feed, el);
    },
    finish(ok = true, label, visual = "") {
      el.classList.remove("pending");
      el.classList.toggle("failed", !ok);
      el.querySelector(".ma-tstate").textContent = label || (ok ? "done" : "failed");
      if (visual) el.querySelector(".ma-tv-wrap").innerHTML = visual;
      scrollFeed(feed, el);
    },
  };
}

function addBrief(feed, blocks) {
  const el = document.createElement("article");
  el.className = "ma-brief";
  el.dataset.xray = "brief";
  el.innerHTML = blocks.map(blockHTML).join("");
  feed.append(el);
  feed.scrollTop = topIn(feed, el) - 12;
  return el;
}

// model text -> brief blocks
function textToBlocks(text) {
  const blocks = [];
  let ul = null;
  for (const raw of text.split("\n")) {
    const line = raw.trim();
    if (!line) { ul = null; continue; }
    const li = line.match(/^[-*•]\s+(.*)/);
    if (li) { if (!ul) { ul = { ul: [] }; blocks.push(ul); } ul.ul.push(li[1]); continue; }
    ul = null;
    const h = line.match(/^#{1,4}\s+(.*)/);
    blocks.push(h ? { h: h[1] } : { p: line });
  }
  return blocks;
}

// citation click: open and flash the call(s) in the same transcript
document.addEventListener("click", (e) => {
  const ref = e.target.closest(".ma-ref");
  if (!ref) return;
  const feed = ref.closest(".ma-feed");
  const ids = ref.dataset.refs.split(",");
  let first = null;
  for (const id of ids) {
    const d = feed?.querySelector(`.ma-call[data-call="${CSS.escape(id)}"]`);
    if (!d) continue;
    d.classList.remove("flash"); void d.offsetWidth; d.classList.add("flash");
    if (!first) { first = d; d.open = true; }
  }
  if (first) feed.scrollTop = topIn(feed, first) - 40;
});

// ---------------------------------------------------------------------------------------------
// Replay
// ---------------------------------------------------------------------------------------------

const feed = $("#ma-feed");
const statusEl = $("#ma-status");
const runCache = new Map();
let index = null;
let currentId = DEFAULT_RUN;
let token = 0;
let fast = false;
let wake = null;

const wait = (ms) => (fast ? Promise.resolve() : new Promise((r) => { wake = r; setTimeout(r, ms); }));

async function getRun(id) {
  if (!runCache.has(id)) runCache.set(id, await loadJSON(`./data/run-${id}.json`));
  return runCache.get(id);
}

function renderPortfolio(holdings, history) {
  const body = $("#ma-port-body"), note = $("#ma-port-note");
  if (!holdings) {
    body.className = "small muted";
    body.textContent = "This question doesn't use the wallet.";
    note.textContent = "";
    return;
  }
  body.className = "";
  note.textContent = `${holdings.listed_tokens} listed tokens`;
  body.innerHTML = portfolioCard(holdings, history);
}

function renderRunInfo(run) {
  const calls = Object.values(run.calls);
  const cgN = calls.filter((c) => c.api === "coingecko").length;
  $("#ma-run-dl").innerHTML = `
    <dt>Recorded</dt><dd>${esc(fmtDate(run.recorded_at))}</dd>
    <dt>Wallet</dt><dd>${esc(shortAddr(run.wallet))}</dd>
    <dt>Coingecko calls</dt><dd>${cgN}</dd>
    <dt>Solana RPC calls</dt><dd>${calls.length - cgN}</dd>
    <dt>Run time</dt><dd>${(run.duration_ms / 1000).toFixed(1)} s</dd>`;
}

async function play(id) {
  const my = ++token;
  fast = false;
  currentId = id;
  document.querySelectorAll(".ma-q").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.run === id)));
  statusEl.textContent = "Loading the recorded run…";
  let run;
  try { run = await getRun(id); } catch (e) {
    statusEl.textContent = "Couldn't load the recording.";
    feed.innerHTML = `<p class="ma-warn">Couldn't load data/run-${esc(id)}.json (${esc(e.message)}).</p>`;
    return;
  }
  if (my !== token) return;
  feed.innerHTML = "";
  $("#ma-recorded").textContent = `Recorded ${fmtDate(run.recorded_at)}`;
  $("#ma-wallet").textContent = `Solana · ${shortAddr(run.wallet)}`;
  $("#ma-wallet").title = run.wallet;
  renderRunInfo(run);
  const usesWallet = run.steps.some((s) => s.tool === "get_wallet_holdings");
  if (usesWallet) {
    $("#ma-port-body").className = "small muted";
    $("#ma-port-body").textContent = "Waiting for the agent to load the wallet.";
    $("#ma-port-note").textContent = "";
  } else renderPortfolio(null);
  const ctx = { holdings: null, history: null };

  statusEl.textContent = "Replaying a recorded run";
  addUser(feed, run.question);
  await wait(500);
  for (const step of run.steps) {
    if (my !== token) return;
    if (step.type === "think") {
      const t = addThink(feed, "", { pending: true });
      await wait(650);
      if (my !== token) return;
      t.done(step.text);
      await wait(200);
    } else if (step.type === "tool") {
      const card = addTool(feed, step.tool, step.input);
      for (const cid of step.calls) {
        const c = run.calls[cid];
        await wait(Math.min(Math.max(c.ms || 200, 180), 520));
        if (my !== token) return;
        card.addCall(c);
        replayCall({ method: c.method, path: c.path, status: c.status, ms: c.ms, xray: c.xray || TOOL_XRAY[step.tool] });
      }
      const failed = step.calls.some((cid) => run.calls[cid].status >= 400);
      if (step.tool === "get_wallet_holdings") ctx.holdings = step.result;
      if (step.tool === "get_price_history") ctx.history = step.result;
      card.finish(!failed, failed && step.tool === "get_insights" ? "not on this plan" : undefined, toolVisual(step.tool, step.result, ctx));
      if (ctx.holdings && (step.tool === "get_wallet_holdings" || step.tool === "get_price_history")) renderPortfolio(ctx.holdings, ctx.history);
      await wait(200);
    }
  }
  if (my !== token) return;
  await wait(400);
  addBrief(feed, run.brief);
  statusEl.textContent = "Done. Replayed a recorded run.";
}

function skip() {
  fast = true;
  wake?.();
}

async function initReplay() {
  try {
    index = await loadJSON("./data/runs.json");
  } catch (e) {
    statusEl.textContent = "Couldn't load the recordings.";
    return;
  }
  const qsEl = $("#ma-qs");
  qsEl.innerHTML = index.runs.map((r) => `<button type="button" class="ma-q" data-run="${esc(r.id)}" aria-pressed="false">${esc(r.question)}</button>`).join("");
  qsEl.addEventListener("click", (e) => {
    const b = e.target.closest(".ma-q");
    if (b) play(b.dataset.run);
  });
  $("#ma-replay").addEventListener("click", () => play(currentId));
  $("#ma-skip").addEventListener("click", skip);
  const first = index.runs.find((r) => r.id === DEFAULT_RUN) ? DEFAULT_RUN : index.runs[0]?.id;
  if (first) play(first);
  // suggestions for the live mode reuse the preset questions
  $("#byok-suggest").innerHTML = index.runs.map((r) => `<button type="button" class="chip" data-q="${esc(r.question)}">${esc(r.question)}</button>`).join("");
  $("#byok-wallet").value = index.wallet;
}

// ---------------------------------------------------------------------------------------------
// Live mode: the visitor's own AI model API key (Anthropic, OpenAI, OpenRouter or Google Gemini)
// ---------------------------------------------------------------------------------------------

let apiKey = ""; // memory only, never written to storage
let liveAbort = null;
let rpcNoticeShown = false;
const liveFeed = $("#byok-feed");
const liveStatus = $("#byok-status");
const errEl = $("#byok-error");
const CUSTOM = "__custom";
// the model list for the provider and key in the form
const modelState = { provider: "anthropic", key: "", models: null, error: "", loading: false, seq: 0, customChosen: false };
const RPC_RATE_LIMITED = "The Solana RPC is rate limiting requests right now.";
const RPC_UNREACHABLE = "Live wallet data can't load here (the kit's Solana route isn't reachable).";

function showError(msg) {
  errEl.textContent = msg;
  errEl.hidden = !msg;
}

function liveNotice(text) {
  const p = document.createElement("p");
  p.className = "ma-warn";
  p.textContent = text;
  liveFeed.append(p);
  scrollFeed(liveFeed, p);
}

function liveAdapters(onCall) {
  let n = 0;
  async function cg(path, params = {}, { xray, trim } = {}) {
    const id = `c${++n}`;
    const shown = path + qs(params);
    const t0 = performance.now();
    try {
      const data = await cgGet(path, params, { xray });
      onCall({ id, api: "coingecko", method: "GET", path: shown, status: 200, ms: Math.round(performance.now() - t0), response: trim ? trim(data) : data });
      return { id, data };
    } catch (e) {
      onCall({ id, api: "coingecko", method: "GET", path: shown, status: e.status || 0, ms: Math.round(performance.now() - t0), response: { error: e.message } });
      const err = new Error(e.message);
      err.status = e.status || 0; err.id = id;
      throw err;
    }
  }
  // Solana balances go through the kit's own route only, with Solana's public mainnet RPC behind it.
  // Rate limiting or a missing route is "soft": the holdings tool then returns no balances and the run goes on.
  async function rpc(method, params, { xray, trim } = {}) {
    const id = `c${++n}`;
    const t0 = performance.now();
    let status = 0, result = null, error = null, soft = false;
    try {
      const res = await fetch(KIT_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
      status = res.status;
      const j = await res.json().catch(() => null);
      if (status === 429) { error = RPC_RATE_LIMITED; soft = true; }
      else if (status === 404 || status === 405 || !j) { error = RPC_UNREACHABLE; soft = true; }
      else if (j.error) error = j.error.message || "RPC error";
      else if (!res.ok) error = `HTTP ${status}`;
      else result = j.result;
    } catch {
      error = RPC_UNREACHABLE; soft = true;
    }
    const ms = Math.round(performance.now() - t0);
    const path = `Solana RPC · ${method}`;
    window.dispatchEvent(new CustomEvent("cg:call", { detail: { method: "POST", path, status: status || "err", ms, source: "live", xray, error: !!error } }));
    onCall({ id, api: "solana-rpc", method: "POST", path, status: error ? (status >= 400 ? status : 0) : status, ms, response: error ? { error } : trim ? trim(result) : result });
    if (soft && !rpcNoticeShown) {
      rpcNoticeShown = true;
      liveNotice(error === RPC_RATE_LIMITED
        ? "The Solana RPC is rate limiting requests right now, so the agent carries on without wallet balances."
        : "Live wallet data can't load here: the kit's Solana route isn't reachable from this page, so the agent carries on without wallet balances.");
    }
    if (error) { const err = new Error(soft ? error : `Solana RPC ${method}: ${error}`); err.status = status; err.id = id; err.soft = soft; throw err; }
    return { id, data: result };
  }
  return { cg, rpc };
}

function explain(e, provider, model) {
  const P = PROVIDERS[provider];
  if (e?.name === "AbortError") return "Stopped.";
  if (!(e instanceof ProviderError)) return e?.message || String(e);
  const m = (e.message || "").slice(0, 300);
  switch (e.status) {
    case 0: return `Couldn't reach ${P.host} from this browser. Check your connection or any blocker, then try again.`;
    case 401: return `${P.label} rejected that key (401). Check it and try again.`;
    case 402: return `${P.label} says this key has no credit left (402): ${m}`;
    case 403: return `${P.label} refused the request (403): ${m}`;
    case 404: return `${P.label} couldn't find the model "${model}" (404). Pick another model.`;
    case 429: return `${P.label} rate limited this key (429): ${m}`;
    case 400: return /api key not valid|invalid api key/i.test(m) ? `${P.label} rejected that key. Check it and try again.` : `${P.label} rejected the request (400): ${m}`;
    default: return `${P.label} API error ${e.status}: ${m}`;
  }
}

// ---------- provider, key and model fields ----------

function chosenModel() {
  const sel = $("#byok-model");
  return sel.value === CUSTOM || !sel.value ? $("#byok-model-custom").value.trim() : sel.value;
}

function renderModels() {
  const { provider, models, error, loading, key } = modelState;
  const P = PROVIDERS[provider];
  const sel = $("#byok-model"), custom = $("#byok-model-custom"), note = $("#byok-model-note");
  const prev = sel.value;
  // Anthropic offers its current models even before (or without) a list; the others need the list or a typed ID
  const list = models || (provider === "anthropic" ? ANTHROPIC_MODELS.map((id) => ({ id, label: id })) : []);
  sel.innerHTML = list.map((m) => `<option value="${esc(m.id)}">${esc(m.label)}</option>`).join("") + `<option value="${CUSTOM}">Custom model ID…</option>`;
  if (prev === CUSTOM && modelState.customChosen) sel.value = CUSTOM;
  else if (prev && list.some((m) => m.id === prev)) sel.value = prev;
  else if (list.length) sel.value = models ? pickDefault(provider, list) : ANTHROPIC_DEFAULT;
  else sel.value = CUSTOM;
  custom.hidden = sel.value !== CUSTOM;
  custom.placeholder = { anthropic: "claude-…", openai: "gpt-…", openrouter: "vendor/model", gemini: "gemini-…" }[provider];

  if (loading) note.textContent = `Loading your models from ${P.host}…`;
  else if (error) note.textContent = `Couldn't load the model list (${error}). ${provider === "anthropic" ? "Pick one of these or type" : "Type"} a model ID.`;
  else if (models) note.textContent = `${models.length} models with tool use, from ${P.host}.`;
  else note.textContent = key ? "" : "Paste a key to load the models it can use.";
}

function applyProvider() {
  const provider = $("#byok-provider").value;
  const P = PROVIDERS[provider];
  $("#byok-key-label").textContent = P.keyLabel;
  $("#byok-key").placeholder = P.placeholder;
  $("#byok-keynote").textContent = `Held in this tab's memory only. It's never saved, and it goes only to ${P.host}. Use a key with a low spend limit: each question makes several model calls with tool use.`;
  if (provider !== modelState.provider) {
    // a key belongs to one provider: clear it when the provider changes, so it's never sent to another host
    apiKey = "";
    $("#byok-key").value = "";
    $("#byok-model-custom").value = "";
    $("#byok-model").value = "";
    Object.assign(modelState, { provider, key: "", models: null, error: "", loading: false, seq: modelState.seq + 1, customChosen: false });
  }
  renderModels();
}

async function loadModels() {
  const provider = $("#byok-provider").value;
  const key = $("#byok-key").value.trim();
  if (IN_PREVIEW || key === modelState.key) return;
  const seq = ++modelState.seq;
  Object.assign(modelState, { key, models: null, error: "", loading: false });
  if (!key) return renderModels();
  const other = keyMismatch(provider, key);
  if (other) {
    modelState.error = `that key looks like it's for ${PROVIDERS[other].label}`;
    return renderModels();
  }
  modelState.loading = true;
  renderModels();
  try {
    const models = await listModels(provider, key);
    if (seq !== modelState.seq) return;
    Object.assign(modelState, { loading: false, models: models.length ? models : null, error: models.length ? "" : "no chat models with tool use came back" });
  } catch (e) {
    if (seq !== modelState.seq) return;
    const why = e instanceof ProviderError ? (e.status ? `${e.status}: ${e.message.slice(0, 120)}` : `couldn't reach ${PROVIDERS[provider].host}`) : e.message;
    Object.assign(modelState, { loading: false, error: why });
  }
  renderModels();
}

// ---------- the run ----------

async function runLive({ provider, key, model, wallet, question }) {
  liveAbort = new AbortController();
  rpcNoticeShown = false;
  liveFeed.innerHTML = "";
  addUser(liveFeed, question);
  const label = `${PROVIDERS[provider].label} · ${model}`;
  liveStatus.textContent = `Running ${label}`;

  let card = null;
  let pending = null;
  const ctx = { holdings: null };
  const handlers = createTools(liveAdapters((c) => card?.addCall(c)));

  try {
    const res = await runAgent({
      provider, key, model, question, maxTurns: MAX_TURNS,
      modelInfo: modelState.models?.find((m) => m.id === model),
      system: systemPrompt({ wallet }),
      toolDefs: TOOL_DEFS,
      handlers,
      signal: liveAbort.signal,
      hooks: {
        onRequest: () => { pending = addThink(liveFeed, "", { pending: true }); },
        onResponse: () => { pending?.el.remove(); pending = null; },
        onRetry: (e, ms) => { liveStatus.textContent = `${PROVIDERS[provider].label} answered ${e.status || "with no connection"}, retrying in ${Math.round(ms / 1000)} s`; },
        onThink: (t) => addThink(liveFeed, t),
        onToolStart: (c) => { card = addTool(liveFeed, c.name, c.input); },
        onToolDone: (c, out, ok) => {
          if (c.name === "get_wallet_holdings" && ok && !out?.balances_unavailable) ctx.holdings = out;
          card.finish(ok && !out?.error && !out?.unavailable, out?.unavailable ? "not on this plan" : out?.balances_unavailable ? "no balances" : undefined, ok ? toolVisual(c.name, out, ctx) : "");
          card = null;
          liveStatus.textContent = `Running ${label}`;
        },
      },
    });
    if (res.status === "refusal") {
      addBrief(liveFeed, [{ p: `The model declined this one${res.refusal ? ` (${res.refusal})` : ""}. Try rephrasing the question or pick another model.` }]);
      liveStatus.textContent = `Declined · ${label}`;
      return;
    }
    if (res.status === "turn_limit") {
      addThink(liveFeed, `Stopped after ${MAX_TURNS} rounds of tool calls.`);
      liveStatus.textContent = "Stopped at the round limit";
      return;
    }
    if (res.text) addBrief(liveFeed, textToBlocks(res.text));
    else addThink(liveFeed, "The model finished without writing a brief.");
    if (res.status === "max_tokens") addThink(liveFeed, "The answer hit the length limit and was cut short.");
    liveStatus.textContent = `Done · ${label}${res.model && res.model !== model ? ` (answered by ${res.model})` : ""}`;
  } finally {
    pending?.el.remove();
    card?.finish(false, "stopped");
  }
}

function initLive() {
  const form = $("#byok-form");
  if (IN_PREVIEW) {
    $("#byok-preview-note").hidden = false;
    $("#byok-run").disabled = true;
  }
  const keyEl = $("#byok-key"), walletEl = $("#byok-wallet"), qEl = $("#byok-q");
  const runBtn = $("#byok-run"), stopBtn = $("#byok-stop");

  applyProvider();
  $("#byok-provider").addEventListener("change", () => { showError(""); applyProvider(); });
  let t = null;
  keyEl.addEventListener("input", () => { clearTimeout(t); t = setTimeout(loadModels, 700); });
  keyEl.addEventListener("change", () => { clearTimeout(t); loadModels(); });
  $("#byok-model").addEventListener("change", () => {
    const custom = $("#byok-model-custom");
    custom.hidden = $("#byok-model").value !== CUSTOM;
    modelState.customChosen = !custom.hidden;
    if (!custom.hidden) custom.focus();
  });

  $("#byok-suggest").addEventListener("click", (e) => {
    const c = e.target.closest("[data-q]");
    if (c) { qEl.value = c.dataset.q; qEl.focus(); }
  });
  $("#byok-forget").addEventListener("click", () => {
    apiKey = "";
    keyEl.value = "";
    Object.assign(modelState, { key: "", models: null, error: "", loading: false, seq: modelState.seq + 1 });
    renderModels();
    showError("");
    liveStatus.textContent = "Key cleared from this tab";
  });
  stopBtn.addEventListener("click", () => liveAbort?.abort());

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    showError("");
    const provider = $("#byok-provider").value;
    const P = PROVIDERS[provider];
    apiKey = keyEl.value.trim();
    const model = chosenModel();
    const wallet = walletEl.value.trim();
    const question = qEl.value.trim();
    if (IN_PREVIEW) return showError("Live mode can't run in this preview: network calls are blocked here.");
    if (!apiKey) return showError(`Paste your ${P.keyLabel} first.`);
    const other = keyMismatch(provider, apiKey);
    if (other) return showError(`That key looks like it's for ${PROVIDERS[other].label}. Pick ${PROVIDERS[other].label} as the provider, or paste your ${P.keyLabel}.`);
    if (!model) return showError("Pick a model, or type a model ID.");
    if (wallet && !/^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(wallet)) return showError("That doesn't look like a Solana address.");
    if (!question) return showError("Type a question.");
    runBtn.disabled = true; stopBtn.hidden = false;
    try {
      await runLive({ provider, key: apiKey, model, wallet, question });
    } catch (err) {
      const msg = explain(err, provider, model);
      showError(msg);
      liveStatus.textContent = msg === "Stopped." ? "Stopped" : "Failed";
    } finally {
      runBtn.disabled = false; stopBtn.hidden = true;
    }
  });
}

// ---------------------------------------------------------------------------------------------
// Boot
// ---------------------------------------------------------------------------------------------

(async function boot() {
  initLive();
  let spec = {};
  try { spec = await loadJSON("./xray.json"); } catch { /* X-ray stays off if the spec can't load */ }
  mountXray({
    spec,
    tour: [
      { id: "presets", headline: "Recorded runs, one per question", body: "Each question is a saved run of the agent's tools against the live Coingecko API, with every response kept." },
      { id: "holdings", headline: "Every holding, priced", body: "Solana balances come from the RPC. A Coingecko endpoint prices them, 50 tokens per call, and returns each token's Coingecko coin ID. The chart is the largest holdings at current balances over 24 hours." },
      { id: "news", headline: "Headlines linked to holdings", body: "News and insights carry related_coin_ids, which the agent matches to the wallet's coin IDs." },
      { id: "price-since", headline: "How it moved since the headline", body: "One market_chart/range call from the headline's timestamp to now. The dashed line marks when it was posted." },
      { id: "brief", headline: "Every number cites its call", body: "Each number in the brief opens the exact call and response it came from." },
      { id: "byok", headline: "The same agent, live", body: "With your own AI model API key, the model you pick chooses the tools, and the Coingecko calls go through the kit's proxy." },
    ],
  });
  // starting the tour finishes the replay first, so every step has something to point at
  document.addEventListener("click", (e) => { if (e.target.closest('[data-xr="tour"]')) skip(); }, true);
  await loadLogos();
  await initReplay();
})();
