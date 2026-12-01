# Long Tail Builder Kit (for coding agents)

Long Tail is a Solana hackathon by Coingecko API and Superteam. Build window: 1 to 15 Dec 2026 (submissions close 15 Dec, 23:59 UTC). Winners announced 22 Dec. Four tracks: Consumer Apps, AI Agents, Trading & Financial Markets, Analytics, Data & Media.

Hackathon page (tracks, rules, prizes, FAQ and submissions): https://superteam.fun/earn/hackathon/long-tail

How to enter: join on Superteam Earn, claim your free Analyst key with the access form (it asks for your Earn profile), build, then submit through your track's listing on the hackathon page by 15 Dec, 23:59 UTC.

Read this file before writing code for a Long Tail project. It covers auth, the endpoints that matter for Solana builds, the four reference recipes and the rules.

## 1. Auth and setup

- Registered builders get a free Coingecko API key with **Analyst plan** access until 31 Dec 2026 (access form: https://tally.so/r/4arjxO).
- Base URL: `https://pro-api.coingecko.com/api/v3`
- Header: `x-cg-pro-api-key: <key>`
- Keep the key in `.env` (`COINGECKO_API_KEY=`), commit an `env.example`, never commit the key. In browser apps, call the API from a server or proxy, never with the key in client code. Leaked keys take an entry out of the running.
- SDKs: TypeScript `@coingecko/coingecko-typescript` (`new Coingecko({ proAPIKey, environment: "pro" })`), Python `coingecko-sdk` (`Coingecko(pro_api_key=..., environment="pro")`). Method names follow paths but aren't always predictable; check the SDK Examples block on each endpoint's docs page.
- AI tooling:
  - `npx skills add coingecko/skills -g -y` (Agent Skill)
  - `claude mcp add --transport http coingecko https://mcp.pro-api.coingecko.com/mcp` (live data MCP)
  - `claude mcp add --transport http coingecko-docs https://docs.coingecko.com/mcp` (Docs MCP)
- Webhooks are not part of hackathon access.

## 2. Solana essentials

- Network ID for onchain paths: `solana` (e.g. `/onchain/networks/solana/tokens/{address}/info`).
- SOL (wrapped) address: `So11111111111111111111111111111111111111112`.
- **Solana wallet data:** every wallet endpoint supports Solana. `/onchain/wallets/{address}/balances?networks=solana` returns a wallet's top 50 holdings by value, each with balance, price, value, 24h change and pool liquidity (native SOL included, address `11111111111111111111111111111111`; a null `value_usd` means the token couldn't be valued, as with look-alike tokens). `/onchain/networks/solana/wallets/{address}/transfers` lists token transfers, `/onchain/wallets/{address}/pnl?networks=solana` gives realized and unrealized PnL per token, and `/onchain/networks/solana/wallets/{address}/trades` gives trade history. Add logos with `/onchain/networks/solana/tokens/multi/{addresses}` and safety with token info.
- Megafilter's `no_honeypot` check isn't supported on Solana. Use `checks=good_gt_score` plus Token Info's `mint_authority`, `freeze_authority` and holder distribution.
- Top traders (Beta) only cover tokens created after 1 Sep 2023, and exclude stablecoins and wrapped native tokens.

## 3. Endpoints most Solana builds use

| Need | Endpoint | Plan |
|---|---|---|
| Token price, 24h change, liquidity by address | `/onchain/simple/networks/{network}/token_price/{addresses}` | All |
| Token name, logo, GT Score, mint/freeze authority, holders | `/onchain/networks/{network}/tokens/{address}/info` | All |
| Token market data and top pools | `/onchain/networks/{network}/tokens/{address}` (`include=top_pools`) | All |
| Trending and new pools | `/onchain/networks/{network}/trending_pools`, `/new_pools` | All |
| Screen pools by liquidity, volume, age, checks | `/onchain/pools/megafilter` | Analyst+ |
| Pool candles | `/onchain/networks/{network}/pools/{pool}/ohlcv/{timeframe}` | All |
| Recent trades | `/onchain/networks/{network}/tokens/{address}/trades` | Paid |
| Top holders / holder history | `/onchain/networks/{network}/tokens/{address}/top_holders`, `/holders_chart` | Analyst+ |
| Top traders of a token | `/onchain/networks/{network}/tokens/{address}/top_traders` | Analyst+ |
| Wallet PnL (Solana supported) | `/onchain/wallets/{address}/pnl` | Analyst+ |
| Wallet trades | `/onchain/networks/{network}/wallets/{address}/trades` | Analyst+ |
| Wallet balances (Solana and EVM) | `/onchain/wallets/{address}/balances` | Analyst+ |
| Wallet token transfers | `/onchain/networks/{network}/wallets/{address}/transfers` | Analyst+ |
| Coin prices and market data | `/simple/price`, `/coins/markets`, `/coins/{id}` | All |
| Price history | `/coins/{id}/market_chart`, `/coins/{id}/market_chart/range` | All |
| Trending, gainers and losers | `/search/trending`, `/coins/top_gainers_losers` | All / Paid |
| News and insights | `/news`, `/insights` | Analyst+ |
| Tokenized stocks, ETFs, commodities | `/rwas/list`, `/rwas/{id}`, `/rwas/{id}/tickers`, `/rwas/{id}/market_chart`, `/rwas/issuers/list`, `/rwas/issuers/{id}` | Varies |
| Category market caps | `/coins/categories` | All |

Full list: https://docs.coingecko.com/reference/endpoint-overview

## 4. Reference recipes

Each recipe is in `site/recipes/<slug>/` of https://github.com/cg-growth/content/tree/main/hackathon-kits/long-tail-builder-kit. Its `xray.json` maps every UI element to the endpoints behind it. Learn from them; don't resubmit them. Reskinned recipes aren't considered for prizes.

- **Consumer Apps: wallet interface** (`consumer-wallet`). Holdings already priced from wallet balances (Solana, or 13 EVM networks); tokens/multi for logos; token info for safety; wallet PnL.
- **AI Agents: 24/7 market agent** (`market-agent`). News, insights and movers linked to a wallet's holdings through `related_coin_ids`; price move since each headline via market chart range. Every number in the brief comes from a tool call.
- **Trading: screener with a decision log** (`trading-screener`). Megafilter on Solana, then token info, top holders and top traders (with their wallet PnL) feed a signal score and a Buy / Watch / Avoid decision with reasons. Paper only.
- **Analytics: tokenized stocks on Solana** (`rwa-analytics`). Tokenization share from category market caps, every issuer of one stock via `/rwas/{id}`, issuer leaderboard, and Solana pools per token.

## 5. Rules that affect your code

- Coingecko API data must be a core part of the product. Other APIs and data are fine.
- The project must use Solana: onchain data, a wallet connection, a transaction, a payment or a program.
- Working builds only. Built during the hackathon (an existing project may enter only with a clearly separate new feature built from 1 Dec, described in the README).
- README must include setup steps, an `env.example`, "How Coingecko API is used" and "How Solana is used" sections, and 2 to 4 screenshots.
- Attribute Coingecko API data wherever it's shown: https://brand.coingecko.com/resources/attribution-guide
- Any scores, labels or trading decisions you compute are yours, not Coingecko fields. Say so in the UI.

## 6. Help

- Docs: https://docs.coingecko.com/ (has an AI assistant)
- API support: support@coingecko.com
- Hackathon questions: the builders Telegram group, https://t.me/+uEoXo_kXpe84NjM9
