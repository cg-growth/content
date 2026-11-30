# CoinGecko API — Content

Companion code for [CoinGecko's API guides and Learn articles](https://www.coingecko.com/learn/category/api). Each folder maps to a published article and contains working, runnable examples.

## Structure

Folders are named after the article's URL slug:

```
content/
├── x402-pay-per-use-crypto-api/
├── crypto-top-gainers-losers-python-bot/
└── ...
```

## Example articles

| Folder | Article |
|--------|---------|
| [x402-pay-per-use-crypto-api](./x402-pay-per-use-crypto-api) | [How to Access Crypto Data Without an API Subscription (x402 Pay-Per-Use)](https://www.coingecko.com/learn/x402-pay-per-use-crypto-api) |
| [build-ai-crypto-trading-bot](./build-ai-crypto-trading-bot) | [How to Build an AI Crypto Trading Bot](https://www.coingecko.com/learn/build-ai-crypto-trading-bot) |
| [how-to-build-a-solana-sniper-bot-in-python](./how-to-build-a-solana-sniper-bot-in-python) | [How to Build a Solana Sniper Bot in Python](https://www.coingecko.com/learn/how-to-build-a-solana-sniper-bot-in-python) |

Each folder is named after its article's URL slug. Browse all API guides at [coingecko.com/learn/category/api](https://www.coingecko.com/learn/category/api).

## Other demos

Not every folder maps to a Learn article — some are standalone demos built on the API:

| Folder | What it is |
|--------|---------|
| [coingecko-jev](./coingecko-jev) | Six demos showing CoinGecko market/on-chain/wallet data turned into labels and scores by [Jev](https://typesafe.ai) (TypeSafe AI) |
| [coingecko-grokbot-memecoin-scanner](./coingecko-grokbot-memecoin-scanner) | 24/7 paper-trading memecoin scanner for Grok Bot (or any machine): new pools and X buzz checked with CoinGecko onchain data, then sent as Telegram cards. Paper trading only |
| [hackathon-kits](./hackathon-kits) | Builder kits for hackathons Coingecko API runs with partners, starting with the [Long Tail Builder Kit](./hackathon-kits/long-tail-builder-kit) for the Long Tail Solana hackathon with Superteam (1 to 15 Dec 2026) |

## Getting started

Clone the repo, navigate to the relevant folder, and follow the README inside.

```bash
git clone https://github.com/cg-growth/content.git
cd content/<article-slug>
```

## Maintained by

CoinGecko Growth team.
