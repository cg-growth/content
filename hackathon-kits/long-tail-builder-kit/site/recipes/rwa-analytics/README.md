# Tokenized stocks on Solana

**Track:** Analytics, Data & Media · **Demo:** live

A compact analytics app for tokenized stocks, ETFs and gold, with Solana onchain data at its centre. It rebuilds the *logic* of [RWAStats](https://rwastats.xyz) (not its design) using Coingecko data only. RWAStats publishes the call behind each of its metrics on its [API playground](https://rwastats.xyz/api-playground), and this recipe follows those calls.

## What it does

1. **Share of gold, equities and money that is tokenized.** Coingecko category market caps divided by public benchmarks: tokenized gold vs. all above-ground gold, tokenized stocks vs. global listed equity, and stablecoins plus tokenized treasuries vs. M2. The benchmarks are constants in `calls.js`, shown with their source and as-of date. Gold's benchmark is valued at the live tokenized gold price, and the gold card charts tokenized gold's market cap since 2019.
2. **Every issuer of the same asset.** Pick NVIDIA, Tesla, Circle, SPY, QQQ or gold. `/rwas/{id}` groups every issuer's token for that asset (xStocks, Ondo, Robinhood, Coinbase, bStocks and more) with one aggregated price and market cap. One `/coins/markets` call adds each token's own market cap and price, shown as issuer bars with each token's gap to the aggregated price. One `/rwas/{id}/market_chart` call with `days=max` drives the price and market cap charts for every range (30D, 90D, 1Y, Max). Tokens with a Solana mint show their logo overlapped by the Solana mark.
3. **Where it trades, Solana first.** Choose one of the asset's Solana tokens (the mint comes from `platforms.solana` in `/rwas/{id}`). You get its Solana pools, plus every CEX and DEX market for every issuer from `/rwas/{id}/tickers`, with Solana markets pinned to the top.
4. **Holders and trades on Solana.** Holder count, top-10 share and the full distribution from token info, plus a live trades feed: it polls the trades endpoint every 5 seconds through its own proxy route while the section is on screen and the tab is visible, highlights new trades as they arrive, and stops after 3 minutes without a click, key press or scroll (a button resumes it). A note under the feed names the two ways to get trades (poll the trades endpoint, as the demo does, or stream them over the `OnchainTrade` WebSocket from your own server) and links the docs.
5. **Price moves while the US market is closed.** 30 days of hourly prices for the Solana token, with every hour tagged as NYSE open, weeknight, or weekend/holiday. It shows how much of the token's movement happens while the market is closed, and the move over each recent weekend.
6. **Issuers by tokenized market cap.** `/rwas/issuers/list`, then one `/rwas/issuers/{id}` call per issuer (about 35) for market cap, 24h change, volume, token count and how many tokens have a Solana mint. It loads on click to save calls.

Page load makes 11 calls. Switching asset adds up to 9, the live feed adds one call every 5 seconds while it is running, and the issuer ranking adds about 35.

Tables show logos from the API: issuer images (`/rwas/issuers/{id}` `image`), pool token images (`image_url` with `include=base_token,quote_token`), coin images (`/coins/markets`) and venue and DEX logos (`/rwas/{id}/tickers` `market.logo`). Anything without a logo gets a monogram chip.

## Endpoints used

From `xray.json`.

| Element | Coingecko endpoint | Key params |
|---|---|---|
| Share tokenized | [`/coins/categories`](https://docs.coingecko.com/reference/coins-categories) | category ids `tokenized-gold`, `tokenized-stock`, `stablecoins`, `tokenized-treasuries` |
| Share tokenized | [`/rwas/{id}`](https://docs.coingecko.com/reference/rwas-id) | `/rwas/gold?tokenized_market_data=true` for the gold price |
| Share tokenized | [`/rwas/{id}/market_chart`](https://docs.coingecko.com/reference/rwas-id-market-chart) | `/rwas/gold/market_chart?days=max` for gold history |
| Asset summary | [`/rwas/{id}`](https://docs.coingecko.com/reference/rwas-id) | `tokens=true&tokenized_market_data=true` |
| Issuer bars | [`/rwas/{id}`](https://docs.coingecko.com/reference/rwas-id) | `tokens=true&tokenized_market_data=true` |
| Issuer bars | [`/coins/markets`](https://docs.coingecko.com/reference/coins-markets) | `vs_currency=usd&ids=<every token id>` |
| Price and market cap history | [`/rwas/{id}/market_chart`](https://docs.coingecko.com/reference/rwas-id-market-chart) | `days=max&interval=daily`, sliced in the browser |
| Solana pools | [`/onchain/networks/solana/tokens/{address}/pools`](https://docs.coingecko.com/reference/top-pools-contract-address) | `include=base_token,quote_token,dex` |
| Every market for every issuer | [`/rwas/{id}/tickers`](https://docs.coingecko.com/reference/rwas-id-tickers) | `order=volume_desc` |
| Quote coin logos | [`/coins/markets`](https://docs.coingecko.com/reference/coins-markets) | `ids=<quote coin ids>` |
| Holders | [`/onchain/networks/solana/tokens/{address}/info`](https://docs.coingecko.com/reference/token-info-contract-address) | |
| Latest trades | [`/onchain/networks/solana/tokens/{address}/trades`](https://docs.coingecko.com/reference/token-trades-contract-address) | `per_page=50`, polled every 5 s through `/api/cg-live/onchain/networks/*` |
| Stream trades (in your build) | [`OnchainTrade` WebSocket channel](https://docs.coingecko.com/websocket/onchaintrade) | `wss://stream.coingecko.com/v1`, server side only |
| Moves while the market is closed | [`/coins/{id}/market_chart`](https://docs.coingecko.com/reference/coins-id-market-chart) | `vs_currency=usd&days=30` (2 to 90 days returns hourly points) |
| Issuer ranking | [`/rwas/issuers/list`](https://docs.coingecko.com/reference/rwas-issuers-list) | |
| Issuer ranking | [`/rwas/issuers/{id}`](https://docs.coingecko.com/reference/rwas-issuers-id) | one call per issuer, 4 at a time |

## Run it locally

```bash
git clone https://github.com/cg-growth/content.git
cd content/hackathon-kits/long-tail-builder-kit
cp env.example .env    # add your COINGECKO_API_KEY
node dev/server.mjs    # open http://localhost:5173/recipes/rwa-analytics/
```

Without a key, `dev/server.mjs` forwards `/api/cg/*` to the kit's hosted proxy, which is fine for UI work.

## Files

| File | What it holds |
|---|---|
| `calls.js` | Every API call as a `[path, params]` builder, the asset list, docs links, the benchmark constants with sources, and the NYSE calendar. Start here to change what the page asks for. |
| `app.js` | The six modules, a small SVG chart with hover, and the session logic for closed-market moves. |
| `xray.json` | What powers each element, for the "Show the API" overlay, the tour and the table above. |
| `data/sample/*.json` | Trimmed real responses: `common.json` plus one file per asset, covering every call the page can make, including every Solana token. The page only fetches a file when a live call fails, for example in the review artifact where the API proxy isn't reachable. |
| `data/logos.json` | Logos as data URIs for the review artifact: tokens by symbol and exchanges by name (from `site/assets/wall.json`), plus coins, Solana mints, markets and issuers downloaded from Coingecko's image CDN and shrunk to 44px. Live pages use the image URLs the API returns. |
| `data/build-sample.mjs` | Rebuilds the sample files and `logos.json` from the same `calls.js` builders: `node site/recipes/rwa-analytics/data/build-sample.mjs` (add `--fresh` to refetch everything). |

## Make it yours

Paste one of these into your coding agent with this folder open.

- "Add a yields module: pull DeFi lending and LP pools from DeFiLlama's `/pools`, keep the ones that use tokenized stocks or gold as collateral, and show base plus reward APY next to each Solana pool."
- "Spread onchain RWA yields against TradFi rates from FRED (SOFR, 2Y and 10Y Treasury, Fed Funds) and chart the gap over time."
- "Add Merkl reward campaigns on top of DEX LP fee APY so the pools table shows the total yield for providing NVDAx liquidity on Solana."
- "Add a discovery matrix: one row per RWA category from `/coins/markets?category=…` with price, market cap, volume and a 7-day sparkline."
- "Turn the closed-market moves into a backtest: does the token's weekend move predict Monday's opening gap on the stock? Use `/coins/{id}/market_chart/range` for a longer window."
- "Add a price-gap alert: compare each issuer's token price with the others every hour and flag when two Solana tokens for the same stock drift more than 0.5% apart."
- "Swap the asset picker for a search box over `/rwas/list`, and add a newly tokenized feed from `/rwas/markets`."

The DeFiLlama, FRED and Merkl ideas use providers outside Coingecko, which is why this recipe leaves them out.

## Caveats

- **Benchmarks are constants.** Above-ground gold (World Gold Council, end of 2025), global listed equity (SIFMA 2026 Capital Markets Fact Book, end of 2025) and M2 for the US, China, euro area and Japan (StreetStats estimate reported by Yahoo Finance, Nov 2026, approximate). Update them in `calls.js` when newer figures come out.
- **Categories overlap.** A coin can sit in more than one Coingecko category, so the three share cards don't add up.
- **Gap to the aggregated price** is hidden above 20%, because a gap that size usually means the token tracks a different unit (gold per gram instead of per ounce) rather than a real premium.
- **Logos** are keyed by symbol. When two issuers share a symbol for the same asset (Robinhood's and Backpack's NVIDIA are both `NVDA`), only the larger token gets the logo and the others show initials.
- **Venue tagging.** A ticker counts as Solana when its base or quote is one of the asset's Solana mints. Tickers return contract addresses upper-cased, so the match ignores case. Only the 100 busiest markets (page 1) are shown.
- **Live trades are polling, not a stream.** The hosted kit proxies HTTP only and never exposes the API key, so the feed asks for the 50 newest trades every 5 seconds. Coingecko's WebSocket needs the key in the connection, so use it from a server. Without the `/api/cg-live` route, or in the review artifact, the page shows a snapshot or a labelled replay of saved trades.
- **DEX logos and links.** The pool data returns a DEX id and name only. Logos come from the same name in the venue list (and the same brand, for example Raydium and Meteora variants), links go to the DEX's GeckoTerminal page by id, and a DEX with no match gets a monogram.
- **Trades.** A trade's `kind` is relative to its pool's base token, and the token can sit on the quote side of a pool, so the recipe reads side and amount from whichever leg of the swap is the token.
- **Closed-market moves** use NYSE hours (9:30 to 16:00 ET) with 2026 holidays and early closes hard-coded. Extended-hours trading counts as weeknight. Gold's reference markets trade nearly around the clock, so the split matters less for gold, and the page says so.
- **Mint and freeze authority.** Many tokenized stock issuers keep both, so check the issuer's docs before reading "Yes" as a red flag.
- Reference build, not advice. The ratios, groupings and session split are computed by this recipe, not Coingecko fields.
