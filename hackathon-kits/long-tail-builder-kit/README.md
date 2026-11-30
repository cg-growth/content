# Long Tail Builder Kit

Setup guides, AI tooling and four reference builds for **Long Tail**, a Solana hackathon by Coingecko API and Superteam (1 to 15 Dec 2026).

- **Live kit:** https://faint-thicket-5vqq.here.now/
- **For coding agents:** [`site/KIT.md`](site/KIT.md) has the whole kit in one file.

## Get started

1. Claim your free Analyst key with the [access form](https://tally.so/r/4arjxO). It's free until 31 Dec 2026.
2. Set up your AI tools:
   ```bash
   npx skills add coingecko/skills -g -y
   claude mcp add --transport http coingecko https://mcp.pro-api.coingecko.com/mcp
   claude mcp add --transport http coingecko-docs https://docs.coingecko.com/mcp
   ```
3. Run the kit locally:
   ```bash
   git clone https://github.com/cg-growth/content.git
   cd content/hackathon-kits/long-tail-builder-kit
   cp env.example .env      # add your COINGECKO_API_KEY
   node dev/server.mjs      # http://localhost:5173
   ```
   You need Node 18 or newer, and nothing else to install.

## The recipes

| Track | Recipe | Folder |
|---|---|---|
| Consumer Apps | Wallet interface | `site/recipes/consumer-wallet/` |
| AI Agents | 24/7 market agent | `site/recipes/market-agent/` |
| Trading & Financial Markets | Screener with a decision log | `site/recipes/trading-screener/` |
| Analytics, Data & Media | Tokenized stocks on Solana | `site/recipes/rwa-analytics/` |

Each recipe has its own README, and an `xray.json` that maps every element on screen to the Coingecko API endpoints behind it.

The recipes are reference builds to learn from. Reskinned recipes won't be considered for prizes, so build your own idea. Scores, labels and decisions in the recipes are computed by the recipe code, not Coingecko API fields. They're not financial advice.

## How the API key stays private

The browser never sees a key. Pages call `/api/cg/<path>`, and that request gets the key added on the server:

- **Hosted kit:** here.now proxy routes (`site/.herenow/proxy.json`) add the key from an account variable. Only the paths listed in that file are forwarded.
- **Locally:** `dev/server.mjs` adds your key from `.env`, using the same route list.

Use the same pattern in your own project, so your key never ends up in client code.

## Layout

```
site/                  static site (no build step)
  index.html           home
  start/               Start here guide
  resources/           docs, guides, FAQ
  recipes/<slug>/      one folder per recipe: index.html, app.js, recipe.css, xray.json, data/, README.md
  shared/              kit.css, layout.js, cg.js (API client), xray.js (endpoint overlay), recipes.js
  KIT.md, llms.txt     the kit for coding agents
  .herenow/proxy.json  hosted proxy routes (the allowlist; no key inside)
dev/server.mjs         local server + proxy
record/                scripts that record the agent and trading demo runs
```

Maintained by the Coingecko API Growth team.
