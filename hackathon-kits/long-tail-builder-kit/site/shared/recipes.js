// The four recipes, one per track. Single source for the home cards, recipe headers and KIT.md.
// status: "live" (real API calls), "recorded" (replays a saved run), "soon" (not shipped yet)

export const RECIPES = [
  {
    slug: "consumer-wallet",
    track: "Consumer Apps",
    title: "Wallet interface",
    pitch: "Connect a Solana wallet or paste any address. See every holding priced, PnL per token, a safety badge, and tokenized stocks flagged.",
    status: "live",
    demo: "live",
    endpoints: ["/onchain/simple/networks/{network}/token_price/{addresses}", "/onchain/networks/{network}/tokens/multi/{addresses}", "/onchain/networks/{network}/tokens/{address}/info", "/onchain/wallets/{address}/pnl", "/onchain/wallets/{address}/balances", "/rwas/issuers/{id}"],
  },
  {
    slug: "market-agent",
    track: "AI Agents",
    title: "24/7 market agent",
    pitch: "An agent that reads the news, insights and movers, then explains what they mean for a wallet's holdings. Every number links to the call behind it.",
    status: "recorded",
    demo: "recorded",
    demoNote: "Recorded: this demo replays a saved run, so everyone sees the same flow. The source runs it live with your own Coingecko API key and AI model API key.",
    endpoints: ["/news", "/insights", "/search/trending", "/coins/top_gainers_losers", "/onchain/wallets/{address}/pnl", "/onchain/networks/{network}/tokens/multi/{addresses}", "/coins/{id}/market_chart/range"],
  },
  {
    slug: "trading-screener",
    track: "Trading & Financial Markets",
    title: "Screener with a decision log",
    pitch: "Screens tokenized stocks and tokens on Solana, checks security and what smart money is doing in each, scores them and logs a Buy, Watch or Avoid call with its reasons.",
    status: "recorded",
    demo: "recorded",
    endpoints: ["/onchain/pools/megafilter", "/rwas/issuers/{id}", "/coins/markets", "/onchain/networks/{network}/tokens/multi/{addresses}", "/onchain/networks/{network}/tokens/{address}/info", "/onchain/networks/{network}/tokens/{address}/top_holders", "/onchain/networks/{network}/tokens/{address}/top_traders", "/onchain/wallets/{address}/pnl"],
  },
  {
    slug: "rwa-analytics",
    track: "Analytics, Data & Media",
    title: "Tokenized stocks on Solana",
    pitch: "How much of gold and equities is tokenized, every issuer of the same stock side by side, and where each one trades on Solana.",
    status: "live",
    demo: "live",
    endpoints: ["/coins/categories", "/rwas/{id}", "/rwas/{id}/market_chart", "/rwas/{id}/tickers", "/rwas/issuers/{id}", "/onchain/networks/solana/tokens/{address}/pools", "/onchain/networks/solana/tokens/{address}/info", "/onchain/networks/solana/tokens/{address}/trades", "/coins/{id}/market_chart"],
  },
];

export const STATUS_LABEL = { live: "Live demo", recorded: "Recorded demo", soon: "Coming 1 Dec" };
export const STATUS_CLASS = { live: "badge-live", recorded: "badge-recorded", soon: "badge-soon" };
