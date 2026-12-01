// Long Tail Builder Kit — shared page chrome (nav, footer, copy buttons, code tabs, review widget).
// Plain ES module, no build step. Every page includes:
//   <header data-kit-nav></header> ... <footer data-kit-footer></footer>
//   <script type="module" src="/shared/layout.js"></script>

// Site root, resolved from this file, so paths work at any depth and inside a Claude artifact.
export const ROOT = new URL("../", import.meta.url).href;
const R = (p) => ROOT + p;

export const LINKS = {
  accessForm: "https://tally.so/r/4arjxO",
  hackathon: "https://superteam.fun/earn/hackathon/long-tail",
  submit: "https://superteam.fun/earn/hackathon/long-tail#tracks-section", // submissions happen on the track listings on the hackathon page
  telegram: "https://t.me/+uEoXo_kXpe84NjM9",
  docs: "https://docs.coingecko.com/",
  endpoints: "https://docs.coingecko.com/reference/endpoint-overview",
  buildWithAI: "https://docs.coingecko.com/ai-integration",
  sdk: "https://docs.coingecko.com/docs/sdk",
  caseStudies: "https://www.coingecko.com/en/api/case-studies",
  guides: "https://www.coingecko.com/learn/category/api",
  attribution: "https://brand.coingecko.com/resources/attribution-guide",
  repo: "https://github.com/cg-growth/content/tree/main/hackathon-kits/long-tail-builder-kit",
  pricing: "https://www.coingecko.com/en/api/pricing",
  prizes: "https://superteam.fun/earn/hackathon/long-tail",
  kitHosted: "https://faint-thicket-5vqq.here.now/KIT.md", // canonical KIT.md once published on here.now
  xCoingeckoApi: "https://x.com/coingecko_api",
  xSuperteam: "https://x.com/superteam",
};

const NAV = [
  { href: "start/index.html", label: "Start here", match: "/start/" },
  { href: "index.html#recipes", label: "Recipes", match: null },
  { href: "resources/index.html", label: "Resources", match: "/resources/" },
];

function navHTML() {
  const path = location.pathname;
  const links = NAV.map((l) => {
    const current = l.match && path.includes(l.match) ? ' aria-current="page"' : "";
    return `<a href="${R(l.href)}"${current}>${l.label}</a>`;
  }).join("");
  return `
  <div class="kit-bar"><div class="wrap"><span><strong>Long Tail is live on Superteam Earn.</strong> <span class="kit-bar-more">Join there, claim your key, and submit your build by 15 Dec, 23:59 UTC.</span></span><a href="${LINKS.hackathon}" target="_blank" rel="noopener">See the hackathon ↗</a></div></div>
  <nav class="nav" aria-label="Main">
    <div class="wrap">
      <a class="nav-brand" href="${R("index.html")}" aria-label="Long Tail Builder Kit home">
        <img src="${R("assets/cg-api-x-superteam-on-dark.svg")}" alt="Coingecko API × Superteam" width="290" height="25" class="lockup">
        <span class="divider" aria-hidden="true"></span>
        <span class="event">Builder Kit</span>
      </a>
      <div class="nav-links">${links}<a href="${LINKS.hackathon}" target="_blank" rel="noopener">Hackathon ↗</a></div>
      <a class="btn btn-primary btn-sm nav-cta" href="${LINKS.accessForm}" target="_blank" rel="noopener">Claim your API key</a>
      <button class="nav-toggle" type="button" aria-expanded="false" aria-label="Open menu">Menu</button>
    </div>
  </nav>`;
}

function footerHTML() {
  return `
  <div class="wrap">
    <div class="footer-cols">
      <div class="stack" style="gap:10px">
        <img src="${R("assets/cg-api-x-superteam-on-dark.svg")}" alt="Coingecko API × Superteam" width="300" height="26" style="height:26px;width:auto">
        <p>Long Tail is a Solana hackathon by Coingecko API and Superteam, 1 to 15 Dec 2026.</p>
      </div>
      <div>
        <h4>Kit</h4>
        <ul>
          <li><a href="${R("start/index.html")}">Start here</a></li>
          <li><a href="${R("index.html#recipes")}">Recipes</a></li>
          <li><a href="${R("resources/index.html")}">Resources</a></li>
          <li><a href="${R("KIT.md")}">KIT.md for agents</a></li>
        </ul>
      </div>
      <div>
        <h4>Coingecko API</h4>
        <ul>
          <li><a href="${LINKS.docs}" target="_blank" rel="noopener">Docs</a></li>
          <li><a href="${LINKS.endpoints}" target="_blank" rel="noopener">Endpoint list</a></li>
          <li><a href="${LINKS.buildWithAI}" target="_blank" rel="noopener">Build with AI</a></li>
          <li><a href="${LINKS.attribution}" target="_blank" rel="noopener">Attribution guide</a></li>
        </ul>
      </div>
      <div>
        <h4>Hackathon</h4>
        <ul>
          <li><a href="${LINKS.accessForm}" target="_blank" rel="noopener">Claim your API key</a></li>
          <li><a href="${LINKS.hackathon}" target="_blank" rel="noopener">Hackathon page on Superteam Earn</a></li>
          <li><a href="${LINKS.submit}" target="_blank" rel="noopener">Submit your build</a></li>
          <li><a href="${LINKS.telegram}" target="_blank" rel="noopener">Builders Telegram</a></li>
          <li><a href="${LINKS.repo}" target="_blank" rel="noopener">Source on GitHub</a></li>
        </ul>
      </div>
    </div>
    <p class="small">Recipes are reference builds to learn from. They're not financial advice. Reskinned recipes won't be considered for prizes, so build your own idea.</p>
  </div>`;
}

function wireNav(root) {
  const nav = root.querySelector(".nav");
  const toggle = root.querySelector(".nav-toggle");
  toggle?.addEventListener("click", () => {
    const open = nav.classList.toggle("open");
    toggle.setAttribute("aria-expanded", String(open));
  });
}

// Copy buttons: <button class="copy-btn" data-copy="#id-of-pre">Copy</button> or data-copy-text="...".
function wireCopy(scope = document) {
  scope.addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-copy], [data-copy-text]");
    if (!btn) return;
    const text = btn.dataset.copyText ?? document.querySelector(btn.dataset.copy)?.innerText ?? "";
    try {
      await navigator.clipboard.writeText(text.trim());
      const prev = btn.textContent;
      btn.textContent = "Copied";
      btn.classList.add("copied");
      setTimeout(() => { btn.textContent = prev; btn.classList.remove("copied"); }, 1400);
    } catch { /* clipboard blocked: leave as is */ }
  });
}

// Code tabs: <div data-tabs> <div class="tabs"><button data-tab="curl">…</button>…</div> <pre data-panel="curl">…</pre> … </div>
function wireTabs(scope = document) {
  scope.querySelectorAll("[data-tabs]").forEach((box) => {
    const buttons = box.querySelectorAll("[data-tab]");
    const panels = box.querySelectorAll("[data-panel]");
    const select = (name) => {
      buttons.forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tab === name)));
      panels.forEach((p) => { p.hidden = p.dataset.panel !== name; });
    };
    buttons.forEach((b) => b.addEventListener("click", () => select(b.dataset.tab)));
    if (buttons[0]) select(buttons[0].dataset.tab);
  });
}

// Review widget (spot comments) — only with ?review=1, remembered per browser. Removed before launch.
async function maybeReview() {
  let on = false;
  try {
    const q = new URLSearchParams(location.search).get("review");
    if (q === "1") localStorage.setItem("kit-review", "1");
    if (q === "0") localStorage.removeItem("kit-review");
    on = localStorage.getItem("kit-review") === "1";
  } catch { /* storage blocked */ }
  if (!on) return;
  const [{ mountReviewWidget }, { localStorageStore }] = await Promise.all([
    import("./review/review-widget.js"),
    import("./review/review-store.js"),
  ]);
  mountReviewWidget({ store: localStorageStore("long-tail-kit-reviews") });
}

function init() {
  const header = document.querySelector("[data-kit-nav]");
  if (header) { header.innerHTML = navHTML(); wireNav(header); }
  const footer = document.querySelector("[data-kit-footer]");
  if (footer) { footer.classList.add("footer"); footer.innerHTML = footerHTML(); }
  document.querySelectorAll("a[data-link]").forEach((a) => {
    const href = LINKS[a.dataset.link];
    if (href) a.href = href;
  });
  wireCopy();
  wireTabs();
  maybeReview();
}

init();
