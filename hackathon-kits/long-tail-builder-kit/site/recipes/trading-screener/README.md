# Screener with a decision log

Trading & Financial Markets track · Long Tail Builder Kit

Screens tokenized stocks on Solana and regular tokens in the same run, runs security and smart-money checks on each one, scores it from 0 to 100, logs a Buy, Watch or Avoid call with its reasons, and writes the Telegram alert it would send. It never places a trade.

**The new part: smart money on tokenized stocks.** Solana now carries a lot of tokenized stocks (xStocks like NVDAx and TSLAx), and a company's token has top traders and top holders like any other. The recipe reads them in plain words: "Smart money is net buying TSLAx", "is holding it", "is split" or "is flat". It is a way to see whether the wallets that have profited on a company's tokenized stock are adding to it, which is new data to build on.

> **Reference build, not financial advice.** Scores, wallet labels and decisions are computed by this recipe from Coingecko API data. They aren't Coingecko API fields, official Coingecko classifications or financial advice. Read the code and change the rules before you rely on any of it.

## How it works

| Step | What happens | Calls |
|---|---|---|
| 1a. Screen: tokenized stocks | `/rwas/issuers/xstocks-ecosystem` lists the issuer's tokens with their Solana mints. `/coins/markets?category=xstocks-ecosystem&order=volume_desc` ranks them by 24h volume. One `/onchain/networks/solana/tokens/multi/{addresses}?include=top_pools` call takes the 30 busiest and returns each token's top pool, with the same buyers, sellers and volume fields megafilter has. The recipe applies the stock floors in `config.json` and keeps the 4 busiest pools. | 3 |
| 1b. Screen: tokens | Megafilter returns Solana pools above liquidity, volume, age and activity floors, with a GT Score of 75 or more (`checks=good_gt_score`; `no_honeypot` isn't supported on Solana). The recipe keeps the first 4 distinct tokens, skipping SOL, stablecoins and listed stocks. | 1 |
| 2. Security | Token Info: GT Score, mint and freeze authority, holders, top 10 share, developer holding. Top Holders: the top 10 share with the liquidity pool taken out. | 2 per token |
| 3. Smart money | Top Traders (top 20 by realized PnL), minus likely bots or market makers (over 1,500 trades in a token, 5,000 in a stock) and wallets that never bought. The top 3 left get a Wallet PnL lookup on Solana and a label: proven trader, profitable, unprofitable or high churn. Then: are they adding, holding, or out? The card says it as one sentence, for example "Smart money is net buying TSLAx". | 1 + up to 3 per token |
| 4. Momentum | Unique buyers vs sellers, volume and price change from m5 to h24, read from the screen's own pool rows. | 0 |
| 5. Score and decide | Four parts from 0 to 100 (safety, smart money, momentum, liquidity), weighted in `config.json`. Hard gates force Avoid. 70 and up is Buy, 40 to 69 Watch, under 40 Avoid. | 0 |
| 6. Alert | A Telegram message (HTML) for each decision listed in `alerts.send_on` (Buy by default), with a cooldown per token. | Telegram only |

About 50 Coingecko calls per run (4 stocks and 4 tokens, wallet lookups deduplicated). The recorded run made 48.

## Coingecko endpoints

Matches `xray.json` (the page builds its own table from that file).

| Endpoint | Used for |
|---|---|
| [`GET /rwas/issuers/{id}`](https://docs.coingecko.com/reference/rwas-issuers-id) | Stock lane: the issuer's tokens and their Solana mints (`xstocks-ecosystem`) |
| [`GET /coins/markets`](https://docs.coingecko.com/reference/coins-markets) | Stock lane: ranks the issuer's tokens by 24h volume (`category=xstocks-ecosystem`) |
| [`GET /onchain/networks/solana/tokens/multi/{addresses}`](https://docs.coingecko.com/reference/tokens-data-contract-addresses) | Stock lane: each token's top pool (`include=top_pools`); momentum for stocks |
| [`GET /onchain/pools/megafilter`](https://docs.coingecko.com/reference/pools-megafilter) | Token lane screen; momentum (pool `transactions` and `volume_usd`, m5 to h24) |
| [`GET /onchain/networks/solana/tokens/{address}/info`](https://docs.coingecko.com/reference/token-info-contract-address) | Security |
| [`GET /onchain/networks/solana/tokens/{address}/top_holders`](https://docs.coingecko.com/reference/top-token-holders-token-address) | Security (top 10 share without the LP) |
| [`GET /onchain/networks/solana/tokens/{address}/top_traders`](https://docs.coingecko.com/reference/top-token-traders-token-address) | Smart money (tokens created after 1 Sep 2023, no stablecoins or wrapped SOL) |
| [`GET /onchain/wallets/{address}/pnl`](https://docs.coingecko.com/reference/wallet-pnl) | Smart money (each wallet's lifetime record on Solana, and whether it has a position open) |

The free hackathon key from the Long Tail access form covers all of them.

## Other services

Optional, for alerts. Not part of the Coingecko API.

| Service | Used for |
|---|---|
| [Telegram Bot API `POST https://api.telegram.org/bot<TOKEN>/sendMessage`](https://core.telegram.org/bots/api#sendmessage) | The alert, live runner only. Needs your own bot token. |

Why not megafilter for stocks: it can filter by network, DEX, quote token and checks, but not by base token, so it can't be asked for "the tokenized stocks". GeckoTerminal's own Tokenized Stocks category would be the direct route (`/onchain/categories/{category_id}/pools`), and the kit's proxy doesn't expose that route yet, so the recipe builds the shortlist from the RWA endpoints instead.

## The score

All of it is in `score.js`, and the numbers you'd tune are in `config.json`. Every score, weight, limit and rule is this recipe's own, not a Coingecko field. A tokenized stock is judged by `rules.stock` and a regular token by `rules.token`; both have the same shape, so you can read them side by side.

- **Safety**: GT Score, authorities, top 10 holders' share without the LP, holder count. Token weights: 35 / 25 / 25 / 15. Stock weights: GT Score 30, issuer trust 40, concentration 30 (holder count is often missing for these tokens).
- **Smart money**: each profiled wallet counts by its stance (accumulating 1, holding 0.5, out -1 for a token, -0.25 for a stock), weighted by its label (proven trader 1, profitable 0.6, high churn 0.3, unprofitable 0.2). That's 70%. The other 30% is the share of real top traders still in (full marks at 50% for a token, 25% for a stock).
- **Momentum**: unique buyers' share over 1h and 6h (40%), last hour's volume against the 24h hourly average (30%), 6h price change (30%; 1.5 points per percent for a token, 6 for a stock, since stocks move a few percent a day).
- **Liquidity**: pool depth on a log scale (60%) and 24h volume against liquidity (40%; very high turnover is marked down as possible wash trading).
- **Gates** (force Avoid). Token: mint or freeze authority still active, flagged honeypot, top 10 holders over 60% without the LP, developer holding over 20% (from the grokbot scanner's "never alert" list). Stock: flagged honeypot, or top 10 holders over 95%.

### Why a stock is judged differently

- **Mint and freeze authority.** A stock token is issued by a company that mints on deposit, redeems and can freeze for compliance, so active authorities are expected, not a red flag. The recipe scores issuer trust instead (listed under an RWA issuer on Coingecko, 70 points; GT Verified, 30 points) and says in the reasons that the controls are the issuer's. That is also issuer risk: the token is only as good as the issuer.
- **Concentration.** Large holders of a stock token are often custody, protocol or issuer-linked wallets, so the full-marks and zero points move from 15% and 60% to 30% and 90%, and the gate from 60% to 95%. Developer holding is not a gate.
- **Momentum.** The price follows the underlying stock, so the trend term is scaled for moves of a few percent, not tens.
- **Smart money.** The top profit-makers of a liquid stock token are mostly market makers that trade thousands of times and finish flat, so the bot cutoff is 5,000 trades, not 1,500, and being out of the token costs less.
- **Floors.** Stocks need $100K liquidity, $100K 24h volume and 100 transactions. They have no pool age floor.

Wallet labels and the outlier rule for broken PnL are ported from Smart Money Radar (`core/wallets.py`). Two changes: the wallet sample is the 50 largest positions by buy size (`sort=total_buy_usd_desc`), so the win rate isn't skewed toward the wallet's best trades, and the PnL sanity ceiling is $500M instead of $25M, because the top traders of big Solana tokens such as TRUMP really do show $40M or more.

### The smart-money read

`smartVerdict()` in `score.js` turns the profiled wallets into one sentence. Only wallets labelled proven or profitable count:

| Reading | When | Example |
|---|---|---|
| net buying | at least one is accumulating and none is out | "Smart money is net buying TSLAx: 2 of 3 profitable top traders are adding" |
| holding | all still in, none adding | "Smart money is holding TSLAx" |
| split | some in, some out | "Smart money is split on TRUMP: 1 of 3 still in, 2 out" |
| out (flat for a stock) | none holds it now | "Smart money is flat on NVDAx" |
| none | no profitable top trader to follow | "No profitable top traders to follow in X" |

"In" means a position is open. Top Traders returns a balance for most tokens, but for the xStocks checked on 30 Nov 2026 it returned none, so the recipe also looks at the top holders list and at each wallet's own PnL row for the token (an unrealized PnL appears only while a position is open). In the recorded run all four stocks read "flat": the profitable top traders had closed their positions. Treat that as a snapshot of that run, not a rule about stocks.

## The hosted demo

The page replays a recorded run (`data/run.json`): each call goes into the X-ray call log as it plays, then the scores, the decision log and the Telegram card. The sliders re-score the recorded candidates in the browser with the same `score.js`. The recording bundles each token's logo as a data URI and the page makes no network calls of its own, so it also runs inside a Claude artifact.

To record a fresh run (calls the kit's hosted proxy, so no key is needed on your machine):

```bash
node record/trading-screener.mjs
```

In a sandboxed shell where Node's `fetch` ignores the proxy settings, run `NODE_USE_ENV_PROXY=1 node record/trading-screener.mjs`.

## Run it live, on a schedule

`live/run.js` runs the same pipeline with your own key, appends every decision to `decisions.jsonl` and posts alerts with your own Telegram bot. Node 20.6 or newer, no dependencies.

1. Get a Coingecko API key (Analyst or above) and a Telegram bot token from @BotFather. Send your bot a message, then find your chat id (for example with `https://api.telegram.org/bot<TOKEN>/getUpdates`).
2. Set them up:
   ```bash
   cd site/recipes/trading-screener/live
   cp env.example .env      # COINGECKO_API_KEY, TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID
   node --env-file=.env run.js
   ```
   Without the Telegram values it's a dry run that prints the messages instead.

### Every 15 minutes with cron

```cron
*/15 * * * * cd /path/to/long-tail-builder-kit/site/recipes/trading-screener/live && node --env-file=.env run.js >> screener.log 2>&1
```

At about 50 calls a run, every 15 minutes is roughly 4,800 calls a day. Check that against your plan's monthly credits, and lower `max_candidates` or run less often if you need to.

### Every 15 minutes with GitHub Actions

Save this as `.github/workflows/trading-screener.yml` in your own repo and add three repository secrets: `COINGECKO_API_KEY`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`. Scheduled workflows can start a few minutes late.

```yaml
name: trading-screener
on:
  schedule:
    - cron: "*/15 * * * *"
  workflow_dispatch: {}
concurrency:
  group: trading-screener
jobs:
  screen:
    runs-on: ubuntu-latest
    timeout-minutes: 10
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: 22
      # keep the decision log between runs, so the alert cooldown works
      - uses: actions/cache/restore@v4
        with:
          path: site/recipes/trading-screener/live/decisions.jsonl
          key: screener-log-${{ github.run_id }}
          restore-keys: screener-log-
      - run: node site/recipes/trading-screener/live/run.js
        env:
          COINGECKO_API_KEY: ${{ secrets.COINGECKO_API_KEY }}
          TELEGRAM_BOT_TOKEN: ${{ secrets.TELEGRAM_BOT_TOKEN }}
          TELEGRAM_CHAT_ID: ${{ secrets.TELEGRAM_CHAT_ID }}
      - uses: actions/cache/save@v4
        if: always()
        with:
          path: site/recipes/trading-screener/live/decisions.jsonl
          key: screener-log-${{ github.run_id }}
```

Keep the key and bot token in env or secrets only. Never put them in client code, commit them, or paste them into a chat.

## Files

```
config.json      screen filters (tokens and stocks), weights, thresholds, per-kind rules and gates, alert rules
score.js         both screen lanes, wallet labels, smart-money read, features, score, gates, Telegram text (runs in browser and Node)
pipeline.js      the calls, in order (shared by the record script and the live runner)
live/run.js      scheduled runner: logs decisions, posts to Telegram
live/env.example the env vars the runner reads
data/run.json    the recorded run the demo replays (responses trimmed, logos bundled)
index.html, app.js, recipe.css, xray.json   the demo page and its X-ray
```

## Make it yours

Paste one of these into your coding agent:

- "Add the Ondo and Backpack stock issuers to the stock lane in `config.json`, and tag each pick with its issuer so the same company's tokens can be compared."
- "Compare each stock token's pool price with the underlying stock's last close and flag a gap above 1% when the US market is open."
- "Add a Solana RPC check that the LP tokens are burned or locked, and make it a hard gate in score.js."
- "Track each Buy as a paper position: record the entry price from the pool, mark it every run, and post the paper PnL to Telegram once a day."
- "Swap the smart-money step for my own wallet list: score a token higher when wallets I follow hold it."
- "Backtest the weights: re-run the screen on pools from the last 7 days with /onchain/networks/solana/pools/{pool}/ohlcv and report which weights would have picked the best tokens."

Reskinned recipes won't be considered for prizes, so take the concept somewhere new.

## Caveats

- There's no code path to real funds: the runner only screens, logs and posts messages.
- Top Holders and Top Traders are Beta endpoints. Coverage and update frequency are still improving, and Top Traders only covers tokens created after 1 Sep 2023. For the xStocks checked, Top Traders returned no current balances and Top Holders returned no PnL details, so "is smart money buying" rests on each wallet's PnL row.
- The stock lane covers one issuer (xStocks). Other issuers' Solana stock tokens (Ondo, Backpack) aren't screened.
- Stock pools on Solana trade 24/7 while the underlying stock doesn't, so momentum outside US market hours reflects the token, not the company.
- Token metadata is unvetted unless the token is GT Verified.
- Wallet labels are heuristics. A "proven trader" can still be a bot, an insider or lucky.
- A recorded run is a snapshot. Markets move, so the demo's tokens and decisions will be stale by the time you read this.

## Credits

Built on the Coingecko API. Logic adapted from Smart Money Radar (wallet scoring and labels) and the [grokbot memecoin scanner](https://github.com/cg-growth/content/tree/main/coingecko-grokbot-memecoin-scanner) (Telegram card format, "never alert" rules, paper-trading framing).
