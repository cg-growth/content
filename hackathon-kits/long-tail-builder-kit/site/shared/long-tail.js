// "The long tail": a perspective crawl of real logos, grouped by category, drifting away into the
// distance. Data: assets/wall.json (built by tools/build_wall.py from the Coingecko API).
//
//   <div class="lt-stage" data-long-tail></div>
//   import { mountLongTail } from "./shared/long-tail.js"; mountLongTail(el);

const WALL = new URL("../assets/wall.json", import.meta.url).href;

// Labels shown on each category pill. Counts come from the API or the published coverage figures.
const META = {
  crypto: (s) => `${(s.active_cryptocurrencies || 18000).toLocaleString("en-US")} coins`,
  stablecoins: () => "USD, EUR, SGD and more",
  stocks: () => "xStocks, Ondo, Robinhood and more",
  commodities: () => "Gold, silver, uranium",
  etfs: () => "S&P 500, Nasdaq and more",
  treasuries: () => "T-bills and money market funds",
  solana: () => "52M+ onchain tokens",
  ai: () => "Onchain AI agents",
  exchanges: (s) => `${(s.markets || 1300).toLocaleString("en-US")}+ exchanges`,
  networks: () => "360+ networks",
};
const LABELS = { solana: "Onchain tokens", exchanges: "Exchanges" };

export async function mountLongTail(stage) {
  if (!stage) return;
  let data;
  try {
    data = await (await fetch(WALL)).json();
  } catch {
    stage.hidden = true;
    return;
  }
  const order = ["crypto", "stocks", "solana", "stablecoins", "commodities", "exchanges", "etfs", "ai", "networks", "treasuries"];
  const groups = order.map((id) => data.groups.find((g) => g.id === id)).filter(Boolean);

  const html = groups.map((g) => {
    const chips = g.items.map((i) => `
      <span class="lt-chip"${i.n ? ` title="${attr(i.n)}"` : ""}>
        <img src="${i.img}" alt="" width="28" height="28" loading="lazy" decoding="async">
        ${i.s ? `<b>${text(i.s)}</b>` : ""}
      </span>`).join("");
    return `
      <div class="lt-group">
        <div class="lt-head"><span class="lt-name">${text(LABELS[g.id] || g.label)}</span><span class="lt-count">${text(META[g.id]?.(data.stats || {}) || "")}</span></div>
        <div class="lt-chips">${chips}</div>
      </div>`;
  }).join("");

  stage.innerHTML = `
    <div class="lt-plane" aria-hidden="true">
      <div class="lt-track">${html}${html}</div>
    </div>
    <p class="sr-only">A scrolling wall of ${groups.reduce((n, g) => n + g.items.length, 0)} logos: cryptocurrencies, tokenized stocks, onchain tokens, stablecoins, commodities, exchanges, ETFs, AI agent tokens, networks and tokenized treasuries.</p>`;

  stage.dataset.generated = data.generated;
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  runCrawl(stage, stage.querySelector(".lt-track"));
}

// The crawl is driven from JS (not a CSS animation) so hover can ease the speed instead of
// jumping, and a mouse drag can push it along with a little momentum.
function runCrawl(stage, track) {
  const BASE_SECONDS = 72;             // time for one full loop (originally 140s)
  let offset = 0, speedFactor = 1, targetFactor = 1, fling = 0;
  let loopH = track.scrollHeight / 2;
  let running = true, last = performance.now(), raf = 0;
  let drag = null;

  new ResizeObserver(() => { loopH = track.scrollHeight / 2 || loopH; }).observe(track);

  function tick(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    speedFactor += (targetFactor - speedFactor) * Math.min(1, dt * 3);   // smooth ease, no jumps
    if (!drag) {
      offset += (loopH / BASE_SECONDS) * speedFactor * dt + fling * dt;
      fling *= Math.pow(0.04, dt);                                       // momentum fades in about a second
    }
    if (loopH > 0) offset = ((offset % loopH) + loopH) % loopH;
    track.style.transform = `translate3d(0, ${-offset}px, 0)`;
    if (running) raf = requestAnimationFrame(tick);
  }

  stage.addEventListener("mouseenter", () => { targetFactor = 0.7; });
  stage.addEventListener("mouseleave", () => { targetFactor = 1; });

  // drag up to fast-forward, down to rewind (mouse and pen; touch keeps normal page scrolling)
  stage.addEventListener("pointerdown", (e) => {
    if (e.pointerType === "touch") return;
    drag = { y: e.clientY, t: performance.now(), v: 0 };
    stage.setPointerCapture?.(e.pointerId);
    stage.classList.add("dragging");
    e.preventDefault();
  });
  stage.addEventListener("pointermove", (e) => {
    if (!drag) return;
    const now = performance.now();
    const dy = drag.y - e.clientY;                 // positive when dragging up
    const move = dy * 2.4;                         // the tilted plane moves faster than the cursor
    offset += move;
    drag.v = move / Math.max(1, now - drag.t) * 1000;
    drag.y = e.clientY; drag.t = now;
  });
  const end = () => {
    if (!drag) return;
    fling = Math.max(-4000, Math.min(4000, drag.v));
    drag = null;
    stage.classList.remove("dragging");
  };
  stage.addEventListener("pointerup", end);
  stage.addEventListener("pointercancel", end);

  // pause when off screen to save battery
  new IntersectionObserver(([e]) => {
    running = e.isIntersecting;
    cancelAnimationFrame(raf);
    if (running) { last = performance.now(); raf = requestAnimationFrame(tick); }
  }).observe(stage);
}

function text(s = "") { return String(s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c])); }
function attr(s = "") { return text(s).replace(/"/g, "&quot;"); }
