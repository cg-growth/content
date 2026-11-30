// 24/7 market agent: the runner you schedule with your own keys.
//
//   cd site/recipes/market-agent/runner
//   export AI_PROVIDER=anthropic   # or openai, openrouter, gemini
//   export AI_API_KEY=...  COINGECKO_API_KEY=...  WALLET=<solana address>
//   node agent.js                               # one run, prints the brief
//   node agent.js --every 60                    # keep running, once an hour
//   node agent.js --question "What moved my portfolio today?"
//
// Same tools (../tools.js) and the same agent loop and provider adapters (../providers.js) as the kit page, but
// Coingecko calls go straight to the Pro API with your key, and Solana balances come from SOLANA_RPC (defaults to
// Solana's public mainnet RPC, which answers server requests). AI_MODEL picks the model; without it the runner
// loads your key's model list and picks the same default as the page. No npm install needed (Node 22+).
// Optional: WEBHOOK_URL posts each brief as JSON { text, content } (works with Slack and Discord webhooks).
// Each run is also saved to runs/<timestamp>.json with every call it made, so any number can be traced.

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TOOL_DEFS, createTools, systemPrompt } from "../tools.js";
import { PROVIDERS, ANTHROPIC_DEFAULT, ProviderError, listModels, pickDefault, runAgent } from "../providers.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CG_BASE = "https://pro-api.coingecko.com/api/v3";
const SOLANA_RPC = process.env.SOLANA_RPC || "https://api.mainnet-beta.solana.com";
const MAX_TURNS = 10;

const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(name); return i >= 0 ? args[i + 1] : undefined; };
const QUESTION = flag("--question") || process.env.QUESTION || "Which of my holdings are in today's news, and how have they moved since?";
const EVERY_MIN = Number(flag("--every") || 0);
const WALLET = process.env.WALLET || "";

const PROVIDER = (process.env.AI_PROVIDER || "anthropic").toLowerCase();
if (!PROVIDERS[PROVIDER]) { console.error(`AI_PROVIDER must be one of: ${Object.keys(PROVIDERS).join(", ")}`); process.exit(1); }
// AI_API_KEY, or the provider's usual variable name
const AI_KEY = process.env.AI_API_KEY || process.env[{ anthropic: "ANTHROPIC_API_KEY", openai: "OPENAI_API_KEY", openrouter: "OPENROUTER_API_KEY", gemini: "GEMINI_API_KEY" }[PROVIDER]];
if (!AI_KEY) { console.error("Set AI_API_KEY to your AI model API key (see README)."); process.exit(1); }
if (!process.env.COINGECKO_API_KEY) { console.error("Set COINGECKO_API_KEY in your environment (see README)."); process.exit(1); }

let MODEL = process.env.AI_MODEL || "";
let MODEL_INFO;
async function chooseModel() {
  if (MODEL) return;
  try {
    const models = await listModels(PROVIDER, AI_KEY);
    MODEL = pickDefault(PROVIDER, models) || "";
    MODEL_INFO = models.find((m) => m.id === MODEL);
  } catch (e) {
    console.error(`Couldn't load the ${PROVIDERS[PROVIDER].label} model list (${e.message}).`);
  }
  if (!MODEL && PROVIDER === "anthropic") MODEL = ANTHROPIC_DEFAULT;
  if (!MODEL) { console.error("Set AI_MODEL to a model ID."); process.exit(1); }
  console.log(`Using ${PROVIDERS[PROVIDER].label} · ${MODEL}`);
}

const qs = (p = {}) => {
  const e = Object.entries(p).filter(([, v]) => v !== undefined && v !== null && v !== "");
  return e.length ? "?" + new URLSearchParams(e).toString() : "";
};

async function runOnce() {
  const calls = {};
  let n = 0;
  async function cg(p, params = {}, { trim } = {}) {
    const id = `c${++n}`;
    const t0 = Date.now();
    const res = await fetch(CG_BASE + p + qs(params), { headers: { accept: "application/json", "x-cg-pro-api-key": process.env.COINGECKO_API_KEY } });
    const ms = Date.now() - t0;
    if (!res.ok) {
      calls[id] = { path: p + qs(params), status: res.status, ms };
      throw Object.assign(new Error(`Coingecko ${res.status} for ${p}`), { status: res.status, id });
    }
    const data = await res.json();
    calls[id] = { path: p + qs(params), status: res.status, ms, response: trim ? trim(data) : undefined };
    return { id, data };
  }
  async function rpc(method, params, { trim } = {}) {
    const id = `c${++n}`;
    const t0 = Date.now();
    const res = await fetch(SOLANA_RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const j = await res.json().catch(() => ({}));
    calls[id] = { path: `Solana RPC · ${method}`, status: res.status, ms: Date.now() - t0, response: trim ? trim(j.result) : undefined };
    if (!res.ok || j.error) throw Object.assign(new Error(`Solana RPC ${method}: ${j.error?.message || res.status}`), { status: res.status, id });
    return { id, data: j.result };
  }
  const tools = createTools({ cg, rpc });

  const res = await runAgent({
    provider: PROVIDER, key: AI_KEY, model: MODEL, modelInfo: MODEL_INFO,
    system: systemPrompt({ wallet: WALLET }), question: QUESTION,
    toolDefs: TOOL_DEFS, handlers: tools, maxTurns: MAX_TURNS,
  });
  const brief = res.status === "refusal" ? "The model declined this request." : res.status === "turn_limit" ? `Stopped after ${MAX_TURNS} rounds of tool calls.` : res.text || "";

  // {{c4|$1.2M}} -> $1.2M [c4], plus a footer of the calls behind the numbers
  const cited = new Set();
  const text = brief.replace(/\{\{([c0-9,\s]+)\|(.+?)\}\}/g, (_, ids, t) => { ids.split(",").forEach((i) => cited.add(i.trim())); return `${t} [${ids.replace(/\s/g, "")}]`; });
  const footer = [...cited].filter((i) => calls[i]).map((i) => `[${i}] ${calls[i].path}`).join("\n");
  const at = new Date().toISOString();
  console.log(`\n=== ${at} · ${QUESTION}\n\n${text}\n\nSources:\n${footer}\n`);

  await mkdir(path.join(HERE, "runs"), { recursive: true });
  await writeFile(path.join(HERE, "runs", `${at.replace(/[:.]/g, "-")}.json`), JSON.stringify({ at, provider: PROVIDER, model: MODEL, question: QUESTION, wallet: WALLET, brief, calls }, null, 1));
  if (process.env.WEBHOOK_URL && text) {
    const msg = `${QUESTION}\n\n${text}`;
    await fetch(process.env.WEBHOOK_URL, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: msg, content: msg.slice(0, 1990) }) })
      .catch((e) => console.error("Webhook failed:", e.message));
  }
}

async function safeRun() {
  try { await runOnce(); }
  catch (e) {
    const name = PROVIDERS[PROVIDER].label;
    if (e instanceof ProviderError && e.status === 401) console.error(`${name} rejected AI_API_KEY.`);
    else if (e instanceof ProviderError && e.status === 429) console.error(`${name} rate limit hit; the next run will try again.`);
    else if (e instanceof ProviderError) console.error(`${name} API error ${e.status}: ${e.message}`);
    else console.error(e.message || e);
    process.exitCode = 1;
  }
}

await chooseModel();
await safeRun();
if (EVERY_MIN > 0) {
  console.log(`Running every ${EVERY_MIN} minutes. Ctrl+C to stop.`);
  setInterval(safeRun, EVERY_MIN * 60_000);
}
