// Renders the standard header and "run it yourself" sections of a recipe page from shared/recipes.js.
// A recipe page provides: <div data-recipe-shell="<slug>"></div> for the header,
// its own demo inside <section id="demo">, and <div data-recipe-footer="<slug>"></div>.
import { RECIPES } from "./recipes.js";
import { esc } from "./cg.js";
import { LINKS } from "./layout.js";

// One line under the recipe title saying how the demo gets its data. A recipe can override it with `demoNote`.
const DEMO_NOTE = {
  live: "Live: this demo calls the Coingecko API as you use it.",
  recorded: "Recorded: this demo replays a saved run, so everyone sees the same flow. The source runs it live with your own Coingecko API key.",
};

document.querySelectorAll("[data-recipe-shell]").forEach((el) => {
  const r = RECIPES.find((x) => x.slug === el.dataset.recipeShell);
  if (!r) return;
  document.title = `${r.title} · ${r.track} · Long Tail Builder Kit`;
  el.innerHTML = `
    <div class="recipe-hero">
      <div class="meta"><span class="tag">${esc(r.track)}</span></div>
      <h1 style="font-size:clamp(32px,5vw,52px)">${esc(r.title)}</h1>
      <p class="lead" style="max-width:760px">${esc(r.pitch)}</p>
      <p class="small muted">${esc(r.demoNote || DEMO_NOTE[r.demo] || "")}</p>
    </div>`;
});

document.querySelectorAll("[data-recipe-footer]").forEach((el) => {
  const r = RECIPES.find((x) => x.slug === el.dataset.recipeFooter);
  if (!r) return;
  el.innerHTML = `
    <section class="section" style="border-top:0;padding-top:56px">
      <div class="grid grid-2" style="gap:40px;align-items:start">
        <div class="stack">
          <h2 style="font-size:26px">Run it yourself</h2>
          <p class="muted">The source is in <code>cg-growth/content</code>. It runs locally with your own hackathon key.</p>
          <div class="code">
            <div class="code-head"><span>Terminal</span><span class="spacer"></span><button class="copy-btn" type="button" data-copy="#run-${r.slug}">Copy</button></div>
            <pre id="run-${r.slug}"><span class="k">git</span> clone https://github.com/cg-growth/content.git
<span class="k">cd</span> content/hackathon-kits/long-tail-builder-kit
<span class="k">cp</span> env.example .env    <span class="c"># add your COINGECKO_API_KEY</span>
<span class="k">node</span> dev/server.mjs    <span class="c"># open http://localhost:5173/recipes/${r.slug}/</span></pre>
          </div>
          <a class="btn btn-ghost" href="https://github.com/cg-growth/content/tree/main/hackathon-kits/long-tail-builder-kit/site/recipes/${r.slug}" target="_blank" rel="noopener" style="justify-self:start">View the source ↗</a>
        </div>
        <div class="stack">
          <h2 style="font-size:26px">Build your own</h2>
          <p class="muted">This recipe is a starting point to learn from. Reskinned recipes won't be considered for prizes, so take the concept somewhere new.</p>
          <div class="note"><strong>Ready to enter?</strong> Join on <a href="${LINKS.hackathon}" target="_blank" rel="noopener">Superteam Earn</a>, claim your key with the <a href="${LINKS.accessForm}" target="_blank" rel="noopener">access form</a>, and submit your build on Earn by 15 Dec, 23:59 UTC.</div>
          <a class="btn btn-primary" href="${LINKS.submit}" target="_blank" rel="noopener" style="justify-self:start">Submit your build on Superteam Earn ↗</a>
          <div class="note"><strong>Reference build, not advice.</strong> Scores, labels and decisions in the recipes are computed by the recipe code, not Coingecko API fields. They aren't financial advice.</div>
        </div>
      </div>
    </section>`;
});
