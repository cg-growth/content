# Wallet interface (Consumer Apps)

Paste any Solana or EVM address, or connect Phantom read-only, and get a clean wallet view:

- total value, 24h change and an allocation bar
- every holding with logo, price, 24h change and value
- PnL per token (unrealized and realized, average buy and sell price, trade counts)
- a safety badge per token (GT Score, mint and freeze authority, top 10 holders' share, honeypot)
- tokenized stocks, ETFs and gold flagged by exact contract address, with the issuer named
- a 7-day price chart, liquidity and market cap for any holding

Three real Solana wallets are one click away: an xStocks trader (Tesla, Alphabet, Nvidia and Strategy xStocks with trade history), a wallet holding the S&P 500 xStock, stablecoins and SOL, and a memecoin whale with a long tail of thin tokens.

## How it works

`wallet.js` is the whole data pipeline, with no DOM, so the page and the sample recorder run the same code. `app.js` renders it.

**Solana address**

1. Holdings from the Solana RPC: `getBalance`, plus `getTokenAccountsByOwner` (jsonParsed) for the Token and Token-2022 programs. xStocks live on Token-2022, so skipping it misses them.
2. The wallet PnL Coingecko endpoint starts at the same time. Wallets often hold hundreds of airdropped spam tokens, so tokens the wallet actually traded are priced first.
3. Prices for up to 30 mints per call from the token price Coingecko endpoint, with 24h change, pool liquidity and market cap.
4. Names, symbols, logos and Coingecko coin IDs for up to 30 mints per call from tokens/multi.
5. Token info (safety) for the top 8 holdings by value. Other rows check on demand.
6. Tokenized assets: every RWA issuer's token list includes the token's contract address on each chain. The page builds an address index from all issuers once a day (cached in `localStorage`) and flags exact matches.

**EVM address**: one call to the wallet balances Coingecko endpoint returns the top 50 holdings across 13 networks, already priced. Then the same steps 4 to 6 run per network.

A typical Solana lookup costs 3 RPC calls and about 12 Coingecko calls. The RWA index adds about 35 calls once per browser per day.

## Coingecko endpoints used

| Element | Coingecko endpoint | Why |
|---|---|---|
| Wallet lookup (EVM) | [`/onchain/wallets/{address}/balances`](https://docs.coingecko.com/reference/wallet-token-balances) | Priced holdings across 13 EVM networks in one call. Solana isn't covered yet, so Solana uses the RPC. |
| Total value, price, 24h change, liquidity | [`/onchain/simple/networks/solana/token_price/{addresses}`](https://docs.coingecko.com/reference/onchain-simple-price) | Up to 30 tokens per call, with `include_24hr_price_change`, `include_total_reserve_in_usd`, `include_market_cap` |
| Names and logos | [`/onchain/networks/{network}/tokens/multi/{addresses}`](https://docs.coingecko.com/reference/tokens-data-contract-addresses) | Up to 30 tokens per call: name, symbol, logo, coin ID |
| PnL per token and wallet totals | [`/onchain/wallets/{address}/pnl`](https://docs.coingecko.com/reference/wallet-pnl) | `networks=solana&per_page=300`. Realized and unrealized PnL, average prices, trade counts |
| Safety badge | [`/onchain/networks/{network}/tokens/{address}/info`](https://docs.coingecko.com/reference/token-info-contract-address) | GT Score, mint and freeze authority, holder distribution, honeypot |
| Tokenized stocks and gold | [`/rwas/issuers/list`](https://docs.coingecko.com/reference/rwas-issuers-list) and [`/rwas/issuers/{id}`](https://docs.coingecko.com/reference/rwas-issuers-id) | Each issuer's tokens with contract addresses per chain, for an exact match |
| 7-day chart | [`/onchain/networks/{network}/tokens/{address}/ohlcv/hour`](https://docs.coingecko.com/reference/token-ohlcv-token-address) | `aggregate=4&limit=42`. Candles from the token's most liquid pool, no pool lookup needed |

Non-Coingecko data: the Solana RPC (`getBalance`, `getTokenAccountsByOwner`) and Phantom's `connect()` for the address only. The page never asks Phantom to sign anything.

`xray.json` maps each element on the page to these calls. Switch on **Show the API** to see them in place.

## Run it locally

```bash
node dev/server.mjs
# open http://localhost:5173/recipes/consumer-wallet/
```

Coingecko calls go through `/api/cg/*`, which the dev server forwards (with your `COINGECKO_API_KEY` from `.env`, or to the hosted kit's proxy). Solana RPC calls go to `/api/solana-rpc` first. The public Solana RPC returns 403 to browser calls, so without that route the three example wallets use `data/sample.json` and a pasted Solana address shows an error. EVM addresses work live either way. To read Solana holdings live, point `RPC_ENDPOINTS` in `app.js` at an RPC that allows browser calls (for example a Helius or Triton URL with your own key, kept out of the repo).

Refresh the sample data (uses the hosted kit's proxy, no key needed):

```bash
node record/consumer-wallet.mjs
node record/consumer-wallet.mjs --survey <address> <address>   # one-line summary per wallet, writes nothing
```

The example wallets are listed in `data/presets.json`.

## Make it yours

Paste one of these into your coding agent:

- "Add a portfolio history chart: call `/onchain/networks/solana/tokens/{address}/ohlcv/day` for each of the top 5 holdings, multiply by today's balance, and plot the 30-day value of the wallet."
- "Add a watchlist mode: save up to 5 wallets in localStorage and show them as cards with total value and 24h change, refreshed once a minute using the token price endpoint for all of their tokens in one batched call."
- "For each flagged xStock, show the same stock from other issuers using `/rwas/{id}` with `tokens=true`, and the price gap between them."
- "Send a Telegram alert when a holding's GT Score drops below 40 or its mint authority turns on."

## Caveats

- Reference build, not advice. The safety colours (GT Score 70+ green, 40 to 69 amber, under 40 red), the flags, the $1 dust line and the $10K liquidity rule are this recipe's own choices, not Coingecko fields.
- Tokens with under $10K of pool liquidity are listed but left out of the total, because their quoted value can't really be sold.
- PnL comes from onchain trades. Tokens that arrived by transfer have no buy price, so PnL counts them at zero cost. Some wallets have no PnL on record.
- Holdings are capped at 150 priced tokens per Solana wallet (traded tokens first). EVM balances return the top 50 by value.
- NFTs (zero-decimal tokens with a balance of 1) aren't listed.
- Only tokens in Coingecko's RWA issuer lists are flagged. Treasury tokens such as USDY aren't in those lists today, so they show as ordinary tokens.
