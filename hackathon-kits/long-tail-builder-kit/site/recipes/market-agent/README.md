# 24/7 market agent (AI Agents track)

An agent that reads Coingecko news, insights, trending coins, top movers and the global market, then explains what matters for a Solana wallet's holdings. For example: "This headline touches 3 of your holdings, worth $10.07M. They're up 0.42% since it was posted." Every number in its brief cites the Coingecko endpoint call it came from, and the brief comes with charts: the portfolio over 24 hours, each holding's price since its headline, and the biggest contributions to the day's move.

The kit page shows it three ways:

1. **Replay.** The page opens on a recorded run: the agent thinking, each tool call landing in the X-ray call log with a chart or summary of its result, then the brief.
2. **Preset questions.** Four questions, each with its own recording and the date it was recorded.
3. **Live mode with your own AI model API key.** Pick Anthropic, OpenAI, OpenRouter or Google Gemini, paste your key, pick a model, and ask anything about any Solana wallet. The model runs from your browser with tool use, and each tool calls a Coingecko endpoint through the kit's proxy, so on the hosted page you only need the AI model key. The key stays in the tab's memory, goes only to the provider you picked, and is never saved. Live mode can't run inside the Claude artifact preview, where network calls are blocked.

The source runs it live with your own Coingecko API key and AI model API key: locally on the kit page, or 24/7 as a script (see [Run it 24/7](#run-it-247)).

## How it works

```
question ─▶ your model (tool use) ─▶ get_wallet_holdings ─▶ Coingecko wallet balances (amounts, prices, coin IDs)
                              ├▶ get_price_history ─▶ 24h price of the largest holdings ─▶ portfolio chart
                              ├▶ get_news / get_insights ─▶ match related_coin_ids to the wallet's coin IDs
                              ├▶ get_price_since ─▶ price from the headline's posted_at to now
                              └▶ get_trending, get_top_movers, get_global, get_coin_prices, get_wallet_pnl
                        ◀── brief, each number cited as {{c4|$1.2M}}
```

- **Holdings.** One call to Coingecko's [wallet balances endpoint](https://docs.coingecko.com/reference/wallet-token-balances) (`networks=solana`) returns every token in the wallet, largest first, with its balance, USD price and value, 24h price change and `coingecko_coin_id`. Native SOL comes back with the address `11111111111111111111111111111111`. The tool asks for holdings worth $1 or more (`value_usd_min=1`, up to 100 per call) and values only tokens with a Coingecko coin ID and a USD value. A `null` value means the token is unpriced, which is common for look-alike tokens.
- **Linking news to holdings.** Every item from [/news](https://docs.coingecko.com/reference/news) and [/insights](https://docs.coingecko.com/reference/insights) has `related_coin_ids`. The agent matches those to the holdings' coin IDs, and can also ask `/news?coin_id=` for one coin.
- **Grounding.** Every tool result carries call ids. The system prompt makes the model cite them for every number (`{{c4,c7|$1.2M}}`), and the page turns each citation into a link to the call and its response.
- **Charts.** The page draws them from the tool results, with no chart library: the portfolio line is each large holding's current balance times its [price history](https://docs.coingecko.com/reference/coins-id-market-chart), and the headline sparklines come from [market_chart/range](https://docs.coingecko.com/reference/coins-id-market-chart-range) with the headline time marked. Logos come from `site/assets/wall.json`.

All the tools live in [`tools.js`](./tools.js), shared by the page, the recorder and the 24/7 runner. Charts and logos are in [`viz.js`](./viz.js).

### One tool registry, four providers

[`providers.js`](./providers.js) runs the agent loop for the page and the runner. The tools are defined once (`TOOL_DEFS` in `tools.js`), and each provider gets a thin adapter that translates them and the conversation:

| Provider | API | Tools sent as |
|---|---|---|
| Anthropic | Messages API (`api.anthropic.com/v1/messages`) | `tools` with `input_schema`, strict |
| OpenAI | Chat Completions (`api.openai.com/v1/chat/completions`) | function tools, strict |
| OpenRouter | Chat Completions (`openrouter.ai/api/v1/chat/completions`) | function tools |
| Google Gemini | native `generateContent` (`generativelanguage.googleapis.com/v1beta`) | `functionDeclarations` |

After you paste a key, the page loads that provider's model list with it and keeps the chat models that can call tools (OpenRouter says so per model; for the others the list is filtered by model family). It preselects Claude Sonnet 5.5 on Anthropic and, for the others, a general-purpose model matched from the list you get back. "Custom model ID" takes any model ID, and is the fallback if the list can't load. `node runner/test-providers.mjs` checks every adapter's request and response mapping against a mocked fetch, with no keys and no network.

## Coingecko endpoints used

From [`xray.json`](./xray.json):

| What | Coingecko endpoint |
|---|---|
| Every holding, priced, with its coin ID and 24h change | [`/onchain/wallets/{address}/balances`](https://docs.coingecko.com/reference/wallet-token-balances) |
| Coin prices (live mode tool) | [`/simple/price`](https://docs.coingecko.com/reference/simple-price) |
| Portfolio chart, 24h | [`/coins/{id}/market_chart`](https://docs.coingecko.com/reference/coins-id-market-chart) |
| Headlines linked to holdings | [`/news`](https://docs.coingecko.com/reference/news) |
| Short coin insights | [`/insights`](https://docs.coingecko.com/reference/insights) |
| Move since a headline | [`/coins/{id}/market_chart/range`](https://docs.coingecko.com/reference/coins-id-market-chart-range) |
| The whole market | [`/global`](https://docs.coingecko.com/reference/crypto-global) |
| Today's biggest movers | [`/coins/top_gainers_losers`](https://docs.coingecko.com/reference/coins-top-gainers-losers) |
| What people are searching for | [`/search/trending`](https://docs.coingecko.com/reference/trending-search) |
| Wallet PnL on Solana (live mode tool) | [`/onchain/wallets/{address}/pnl`](https://docs.coingecko.com/reference/wallet-pnl) |

Everything, wallet balances included, comes from the Coingecko API and works with the free Analyst access for registered hackathon builders.

## Run it locally

```bash
git clone https://github.com/cg-growth/content.git
cd content/hackathon-kits/long-tail-builder-kit
cp env.example .env          # add your COINGECKO_API_KEY
node dev/server.mjs          # open http://localhost:5173/recipes/market-agent/
```

The replay needs nothing else. For live mode, pick your AI model provider on the page and paste your key. Coingecko calls, wallet balances included, then use the `COINGECKO_API_KEY` from your `.env`.

### Re-record the demo runs

```bash
node record/market-agent.mjs              # all presets
node record/market-agent.mjs news moved   # some of them
WALLET=<solana address> node record/market-agent.mjs
```

The recorder runs each preset's fixed sequence of tool calls against the live API (through the hosted kit proxy, so no key is needed) and saves every call and tool result to `data/run-<id>.json`. There's no model in this step: each preset's brief is written by a compose function in the recorder, strictly from the recorded responses, with every number citing its call. In live mode, a model writes the brief. Needs Node 22 or later.

## Run it 24/7

[`runner/agent.js`](./runner/agent.js) is the same agent as a Node script with your own Coingecko API key and AI model API key. It uses the same tools and provider adapters as the page, asks its question on a schedule, prints a cited brief, saves every run with all its calls to `runner/runs/`, and can post to a Slack or Discord webhook. It has no dependencies, so there's nothing to install.

```bash
cd site/recipes/market-agent/runner
export AI_PROVIDER=anthropic        # or openai, openrouter, gemini
export AI_API_KEY=...               # your AI model API key, from your shell or secrets manager
export AI_MODEL=...                 # optional: without it, the runner picks the same default as the page
export COINGECKO_API_KEY=...        # your Coingecko Pro key
export WALLET=<solana address>
node agent.js                                          # one run
node agent.js --every 60                               # keep running, once an hour
node agent.js --question "What moved my portfolio today?"
WEBHOOK_URL=https://hooks.slack.com/... node agent.js  # also post the brief
```

Needs Node 22 or later. Coingecko calls go straight to `pro-api.coingecko.com` with the `x-cg-pro-api-key` header. `AI_API_KEY` can also be the provider's usual variable: `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY` or `GEMINI_API_KEY`.

### On a schedule with GitHub Actions

Add `AI_API_KEY`, `COINGECKO_API_KEY`, `WALLET` and, if you want posts, `WEBHOOK_URL` as repository secrets, then:

```yaml
# .github/workflows/market-agent.yml
name: market-agent
on:
  schedule: [{ cron: "0 * * * *" }]   # every hour
  workflow_dispatch: {}
jobs:
  brief:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with: { node-version: 22 }
      - run: node agent.js
        working-directory: site/recipes/market-agent/runner
        env:
          AI_PROVIDER: anthropic
          AI_API_KEY: ${{ secrets.AI_API_KEY }}
          COINGECKO_API_KEY: ${{ secrets.COINGECKO_API_KEY }}
          WALLET: ${{ secrets.WALLET }}
          WEBHOOK_URL: ${{ secrets.WEBHOOK_URL }}
```

### The same agent in Claude Code, with the Coingecko MCP server

Connect the [Coingecko MCP server](https://docs.coingecko.com/ai-integration/mcp-server) and ask, with no code:

```bash
claude mcp add --transport http coingecko https://mcp.pro-api.coingecko.com/mcp
```

Run `/mcp` inside Claude Code to sign in with your API key, then ask something like: "Get the latest Coingecko news and insights, match their related_coin_ids against the tokens in Solana wallet <address>, and for each match tell me how the coin moved since the headline. Cite the tool call behind every number." The keyless server (`https://mcp.api.coingecko.com/mcp`) works too, with lower limits.

## Make it yours

The concept to take from this recipe: an agent that links market data to something the user owns, where every number traces back to the API call it came from. Take that somewhere new rather than reskinning it. Paste one of these into your coding agent to start:

- "Change `runner/agent.js` so it only posts to the webhook when a holding is in a headline it hasn't reported before. Keep the reported headline URLs in `runner/runs/state.json`."
- "Add a tool to `tools.js` that reads `/coins/{id}` and returns each holding's categories, so the agent can say how much of the wallet is in memecoins, AI or RWA tokens, and chart it as bars."
- "Let `get_wallet_holdings` take a network, and pass `networks=eth,base` to Coingecko's `/onchain/wallets/{address}/balances` for EVM addresses, so the same agent works on Base and Ethereum."
- "Swap the REST tools for the Coingecko MCP server through the Messages API MCP connector, and compare the briefs."
- "Send the brief to a Telegram bot as a card with one line per holding and a PNG of the 24h portfolio chart."

Questions or stuck? Ask in the [builders Telegram group](https://t.me/+uEoXo_kXpe84NjM9).

## Caveats

- **Recorded on the hosted demo.** A 24/7 agent needs an owner (whose wallet, whose alerts), and the kit has no logins, so the hosted page replays saved runs. The calls and responses are real, and the recording date is on the page.
- **The preset wallet** is a large public Solana wallet chosen because it holds SOL and many listed Solana tokens. We don't know who controls it, and nothing here is advice about it.
- **Insights.** `/insights` returned data on the kit's key, but its plan access isn't settled. The agent carries on with news only if it gets a 4xx, and the copy doesn't promise insights.
- **Valuations** count only tokens listed on Coingecko. Unlisted tokens are skipped, because thin onchain pools can give them misleading prices. Holdings under $1 are skipped, and a wallet with more than 100 holdings worth $1 or more is valued on its largest 100.
- **The portfolio chart** covers the largest holdings at today's balances, so it shows how today's prices add up, not trades during the day. The same goes for the 24h contribution bars.
- **Live mode costs money** on your AI model API key: each question makes several model calls with tool use. Use a key with a low spend limit.
- **Live calls by provider.** The four adapters are tested against mocked responses (`runner/test-providers.mjs`). Each provider's real API can still differ from the mocks, so if one misbehaves, the error on the page quotes the provider's message.
- **Rate limits.** If the wallet balances call is rate limited in live mode, the agent answers from market data without wallet balances and says so.
- **24h change per holding** comes from the wallet balances endpoint, which prices tokens from onchain pools, so it can differ slightly from the aggregated price on a coin's Coingecko page.
- Reference build, not advice. Briefs are information about market data, not recommendations.
