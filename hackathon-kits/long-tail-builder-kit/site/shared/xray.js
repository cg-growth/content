// Endpoint X-ray — shows which Coingecko API endpoint(s) power each element of a recipe.
//
// Usage in a recipe page:
//   import { mountXray } from "../../shared/xray.js";
//   import spec from "./xray.json" with { type: "json" };   // or fetch it
//   mountXray({ spec, tour: ["holdings", "prices", "pnl"] });
//
// Mark elements with data-xray="<id>" where <id> is a key in spec.
// spec[id] = {
//   title: "Every holding, priced",
//   why:   "One call returns price, 24h change and liquidity for up to 30 tokens.",
//   calls: [{ path: "/onchain/simple/networks/solana/token_price/{addresses}",
//             params: "include_24hr_price_change=true", plan: "Analyst+" | "All plans",
//             docs: "https://docs.coingecko.com/reference/onchain-simple-price" }],
//   source: "Telegram Bot API" (optional, for non-Coingecko data, shown as a note)
// }
// tour = array of ids (or {id, headline, body}) walked in order by "Take the tour".

import { esc } from "./cg.js";

let state = null;

export function mountXray({ spec, tour = [], label = "Show the API" } = {}) {
  if (state) return state.api;
  const cssReady = ensureCSS();
  state = { spec, tour: normalizeTour(tour, spec), on: false, calls: [], pop: null, pins: [], tourIdx: -1 };

  // floating bar
  const bar = document.createElement("div");
  bar.className = "xr-bar";
  bar.setAttribute("role", "toolbar");
  bar.setAttribute("aria-label", "API X-ray");
  bar.innerHTML = `
    <button type="button" data-xr="toggle" aria-pressed="false"><span class="xr-dot"></span><span>${esc(label)}</span></button>
    ${state.tour.length ? `<button type="button" data-xr="tour">Take the tour</button>` : ""}
    <button type="button" data-xr="log"><span class="xr-label-long">API calls</span><span class="xr-label-short sr-only">Calls</span> <span class="xr-count">0</span></button>`;
  bar.hidden = true;               // shown once xray.css has loaded, so nothing flashes unstyled
  document.body.appendChild(bar);
  state.bar = bar;

  // call log drawer
  const log = document.createElement("aside");
  log.className = "xr-log";
  log.setAttribute("aria-label", "API calls made by this page");
  log.hidden = true;
  log.innerHTML = `
    <div class="xr-log-head"><h4>API calls on this page</h4><span class="spacer"></span><button class="copy-btn" type="button" data-xr="log-close">Close</button></div>
    <div class="xr-log-legend">
      <span class="xr-src live">live</span> fetched now
      <span class="xr-src recorded">recorded</span> from a saved run
      <span class="xr-src sample">sample</span> fallback data
      <span class="xr-src cache">cache</span> reused this visit
    </div>
    <ol><li class="xr-empty">No calls yet.</li></ol>`;
  document.body.appendChild(log);
  state.log = log;
  cssReady.then(() => { bar.hidden = false; requestAnimationFrame(() => { log.hidden = false; }); });

  bar.addEventListener("click", (e) => {
    const b = e.target.closest("[data-xr]");
    if (!b) return;
    if (b.dataset.xr === "toggle") setOn(!state.on);
    if (b.dataset.xr === "tour") startTour();
    if (b.dataset.xr === "log") log.classList.toggle("open");
  });
  log.addEventListener("click", (e) => {
    if (e.target.closest('[data-xr="log-close"]')) log.classList.remove("open");
    const jump = e.target.closest("[data-jump]");
    if (jump) { log.classList.remove("open"); focusElement(jump.dataset.jump); }
  });

  window.addEventListener("cg:call", (e) => addCall(e.detail));
  document.addEventListener("click", onDocClick, true);
  document.addEventListener("mouseover", onHover);
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { closePop(); endTour(); log.classList.remove("open"); }
  });
  window.addEventListener("resize", reposition);
  window.addEventListener("scroll", reposition, { passive: true });

  const api = { setOn, startTour, focus: focusElement, refresh: renderPins };
  state.api = api;
  return api;
}

function ensureCSS() {
  const existing = document.querySelector('link[data-xray-css]');
  if (existing) return Promise.resolve();
  return new Promise((resolve) => {
    const l = document.createElement("link");
    l.rel = "stylesheet"; l.href = new URL("./xray.css", import.meta.url).href; l.dataset.xrayCss = "";
    l.onload = l.onerror = () => resolve();
    document.head.appendChild(l);
  });
}

// Long multi-address paths become unreadable walls of text; keep them short in the log.
function shortPath(p = "") {
  return String(p)
    .replace(/([1-9A-HJ-NP-Za-km-z0-9x]{24,})((?:,|%2C)[^/?&]+)+/g, (m, first) => {
      const n = m.split(/,|%2C/).length;
      return `${first.slice(0, 6)}…${first.slice(-4)} +${n - 1} more`;
    })
    .replace(/[1-9A-HJ-NP-Za-km-z0-9x]{32,}/g, (a) => `${a.slice(0, 6)}…${a.slice(-4)}`);
}

function normalizeTour(tour, spec) {
  return tour
    .map((t) => (typeof t === "string" ? { id: t } : t))
    .filter((t) => spec[t.id])
    .map((t) => ({ id: t.id, headline: t.headline || spec[t.id].title, body: t.body || spec[t.id].why || "" }));
}

// ---------- on/off + pins ----------
function setOn(on) {
  state.on = on;
  document.body.classList.toggle("xr-on", on);
  state.bar.querySelector('[data-xr="toggle"]').setAttribute("aria-pressed", String(on));
  if (!on) closePop();
  renderPins();
}

function renderPins() {
  state.pins.forEach((p) => p.remove());
  state.pins = [];
  if (!state.on) return;
  document.querySelectorAll("[data-xray]").forEach((el) => {
    const s = state.spec[el.dataset.xray];
    if (!s || !isVisible(el)) return;
    const pin = document.createElement("span");
    pin.className = "xr-pin";
    pin.textContent = s.calls?.length > 1 ? `API ×${s.calls.length}` : "API";
    document.body.appendChild(pin);
    pin._el = el;
    state.pins.push(pin);
  });
  reposition();
}

function reposition() {
  state?.pins.forEach((pin) => {
    const r = pin._el.getBoundingClientRect();
    pin.style.top = `${r.top + scrollY - 10}px`;
    pin.style.left = `${Math.max(4, r.right + scrollX - pin.offsetWidth + 6)}px`;
  });
  if (state?.pop?._el) placeNear(state.pop, state.pop._el);
  if (state?.tourIdx >= 0) placeTour();
}

function isVisible(el) {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== "hidden";
}

// ---------- popover ----------
function onHover(e) {
  if (!state.on || state.tourIdx >= 0 || matchMedia("(hover: none)").matches) return;
  const el = e.target.closest("[data-xray]");
  if (el && state.spec[el.dataset.xray] && state.pop?._el !== el) openPop(el);
}

function onDocClick(e) {
  if (!state.on || state.tourIdx >= 0) return;
  if (e.target.closest(".xr-pop, .xr-bar, .xr-log")) return;
  const el = e.target.closest("[data-xray]");
  if (el && state.spec[el.dataset.xray]) {
    e.preventDefault(); e.stopPropagation();
    openPop(el);
  } else {
    closePop();
  }
}

function openPop(el) {
  closePop();
  const s = state.spec[el.dataset.xray];
  const pop = document.createElement("div");
  pop.className = "xr-pop";
  pop.setAttribute("role", "dialog");
  pop.innerHTML = `<button class="xr-close" type="button" aria-label="Close">×</button>${specHTML(s)}`;
  pop.querySelector(".xr-close").addEventListener("click", closePop);
  document.body.appendChild(pop);
  pop._el = el;
  el.classList.add("xr-active");
  state.pop = pop;
  placeNear(pop, el);
}

function closePop() {
  if (state?.pop) {
    state.pop._el?.classList.remove("xr-active");
    state.pop.remove();
    state.pop = null;
  }
}

function specHTML(s) {
  const calls = (s.calls || []).map((c) => `
    <div class="xr-call">
      <div class="xr-call-top"><span class="xr-method">${esc(c.method || "GET")}</span><span class="xr-path">${esc(c.path)}</span></div>
      ${c.params ? `<div class="xr-params">${esc(c.params)}</div>` : ""}
      <div class="xr-call-meta">
        ${c.docs ? `<a href="${esc(c.docs)}" target="_blank" rel="noopener">Docs ↗</a>` : ""}
      </div>
    </div>`).join("");
  return `
    <h4>${esc(s.title)}</h4>
    ${s.why ? `<p>${esc(s.why)}</p>` : ""}
    ${calls}
    ${s.source ? `<p class="small muted">Also uses: ${esc(s.source)}</p>` : ""}`;
}

function placeNear(box, el) {
  const r = el.getBoundingClientRect();
  const bw = box.offsetWidth, bh = box.offsetHeight, gap = 12;
  let top = r.bottom + scrollY + gap;
  if (r.bottom + gap + bh > innerHeight && r.top - gap - bh > 0) top = r.top + scrollY - gap - bh;
  // keep it on screen even when the element is taller than the viewport
  top = Math.min(top, scrollY + innerHeight - bh - 72);
  top = Math.max(top, scrollY + 72);
  let left = r.left + scrollX;
  left = Math.min(left, scrollX + innerWidth - bw - 16);
  left = Math.max(scrollX + 16, left);
  box.style.top = `${top}px`;
  box.style.left = `${left}px`;
}

// ---------- tour ----------
function startTour() {
  if (!state.tour.length) return;
  closePop();
  if (!state.on) setOn(true);
  state.tourIdx = 0;
  if (!state.spot) {
    state.backdrop = Object.assign(document.createElement("div"), { className: "xr-tour-backdrop" });
    state.backdrop.addEventListener("click", endTour);
    state.spot = Object.assign(document.createElement("div"), { className: "xr-spot" });
    state.card = Object.assign(document.createElement("div"), { className: "xr-tour" });
    state.card.setAttribute("role", "dialog");
    state.card.setAttribute("aria-live", "polite");
    state.card.addEventListener("click", (e) => {
      const b = e.target.closest("[data-step]");
      if (!b) return;
      if (b.dataset.step === "next") stepTour(1);
      if (b.dataset.step === "back") stepTour(-1);
      if (b.dataset.step === "end") endTour();
    });
  }
  document.body.append(state.backdrop, state.spot, state.card);
  showStep();
}

function stepTour(d) {
  const n = state.tourIdx + d;
  if (n < 0) return;
  if (n >= state.tour.length) return endTour();
  state.tourIdx = n;
  showStep();
}

function showStep() {
  const step = state.tour[state.tourIdx];
  const el = document.querySelector(`[data-xray="${CSS.escape(step.id)}"]`);
  const s = state.spec[step.id];
  const last = state.tourIdx === state.tour.length - 1;
  state.card.innerHTML = `
    <span class="xr-step">Step ${state.tourIdx + 1} of ${state.tour.length}</span>
    <h4>${esc(step.headline)}</h4>
    ${step.body ? `<p>${esc(step.body)}</p>` : ""}
    ${(s.calls || []).map((c) => `<div class="xr-call"><div class="xr-call-top"><span class="xr-method">${esc(c.method || "GET")}</span><span class="xr-path">${esc(c.path)}</span></div>${c.docs ? `<div class="xr-call-meta"><a href="${esc(c.docs)}" target="_blank" rel="noopener">Docs ↗</a></div>` : ""}</div>`).join("")}
    <div class="xr-nav">
      <button class="btn btn-ghost btn-sm" type="button" data-step="end">Close</button>
      <span class="spacer"></span>
      ${state.tourIdx > 0 ? `<button class="btn btn-ghost btn-sm" type="button" data-step="back">Back</button>` : ""}
      <button class="btn btn-primary btn-sm" type="button" data-step="next">${last ? "Done" : "Next"}</button>
    </div>`;
  if (el) el.scrollIntoView({ behavior: "smooth", block: "center" });
  setTimeout(placeTour, el ? 320 : 0);
  placeTour();
}

function placeTour() {
  const step = state.tour[state.tourIdx];
  if (!step) return;
  const el = document.querySelector(`[data-xray="${CSS.escape(step.id)}"]`);
  if (!el) return;
  const r = el.getBoundingClientRect(), pad = 8;
  Object.assign(state.spot.style, {
    top: `${r.top + scrollY - pad}px`, left: `${r.left + scrollX - pad}px`,
    width: `${r.width + pad * 2}px`, height: `${r.height + pad * 2}px`,
  });
  placeNear(state.card, state.spot);
}

function endTour() {
  if (state?.tourIdx < 0) return;
  state.tourIdx = -1;
  state.backdrop?.remove(); state.spot?.remove(); state.card?.remove();
}

function focusElement(id) {
  const el = document.querySelector(`[data-xray="${CSS.escape(id)}"]`);
  if (!el) return;
  if (!state.on) setOn(true);
  el.scrollIntoView({ behavior: "smooth", block: "center" });
  setTimeout(() => openPop(el), 350);
}

// ---------- call log ----------
function addCall(c) {
  state.calls.unshift({ ...c, at: new Date() });
  state.calls = state.calls.slice(0, 200);
  state.bar.querySelector(".xr-count").textContent = String(state.calls.length);
  const ol = state.log.querySelector("ol");
  ol.innerHTML = state.calls.map((x) => `
    <li class="${x.error ? "err" : ""}">
      <div class="xr-row"><span class="xr-src ${esc(x.source)}">${esc(x.source)}</span><span>${esc(String(x.status))}</span>${x.ms ? `<span>${x.ms} ms</span>` : ""}<span class="spacer"></span>${x.xray && state.spec[x.xray] ? `<button class="xr-jump" type="button" data-jump="${esc(x.xray)}">Show on page</button>` : ""}</div>
      <div class="xr-path" title="${esc(x.path)}">${esc(x.method)} ${esc(shortPath(x.path))}</div>
    </li>`).join("");
}
