#!/usr/bin/env node
// Live runner for the trading screener: screen tokenized stocks and tokens, check, score, log, alert. Paper only.
//
//   cd site/recipes/trading-screener/live
//   cp env.example .env          # fill in your own values; never commit .env
//   node --env-file=.env run.js # one run (Node 20.6+)
//
// Run it every 15 minutes with cron or GitHub Actions (see the README).
//
// Env:
//   COINGECKO_API_KEY    required. Your Coingecko API key (Analyst plan or above: megafilter,
//                        tokens/multi, top_holders, top_traders and wallet PnL are Analyst+).
//   TELEGRAM_BOT_TOKEN   optional. From @BotFather. Without it (or the chat id) the run is a dry run
//   TELEGRAM_CHAT_ID     optional. and prints the messages instead of sending them.
//   DECISION_LOG         optional. Where decisions are appended (default: ./decisions.jsonl).
//   CG_API_BASE          optional. Default https://pro-api.coingecko.com/api/v3
//
// A reference build, not financial advice. It never trades.
// Scores and decisions come from score.js, not from Coingecko API fields.

import { readFileSync, appendFileSync, existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { runPipeline } from "../pipeline.js";
import { scoreAll, telegramPayload, logEntry } from "../score.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const cfg = JSON.parse(readFileSync(path.join(HERE, "../config.json"), "utf8"));

const KEY = process.env.COINGECKO_API_KEY;
const BASE = (process.env.CG_API_BASE || "https://pro-api.coingecko.com/api/v3").replace(/\/$/, "");
const TG_TOKEN = process.env.TELEGRAM_BOT_TOKEN;
const TG_CHAT = process.env.TELEGRAM_CHAT_ID;
const LOG = path.resolve(process.env.DECISION_LOG || path.join(HERE, "decisions.jsonl"));
const DRY = !TG_TOKEN || !TG_CHAT || process.argv.includes("--dry-run");

if (!KEY) {
  console.error("Set COINGECKO_API_KEY (see env.example).");
  process.exit(1);
}

let calls = 0;
async function get(apiPath, params = {}) {
  const q = new URLSearchParams(Object.entries(params).filter(([, v]) => v !== undefined && v !== null && v !== "").map(([k, v]) => [k, String(v)]));
  const url = `${BASE}${apiPath}${q.size ? "?" + q : ""}`;
  for (let attempt = 0; attempt < 3; attempt++) {
    calls++;
    const res = await fetch(url, { headers: { accept: "application/json", "x-cg-pro-api-key": KEY } });
    if (res.status === 429) { await new Promise((r) => setTimeout(r, 2000 * (attempt + 1))); continue; }
    if (!res.ok) throw new Error(`Coingecko API ${res.status} for ${apiPath}`);
    return res.json();
  }
  throw new Error(`Coingecko API kept rate limiting ${apiPath}`);
}

/** Tokens alerted within the cooldown window, read back from the decision log. */
function recentlyAlerted(now) {
  const since = now - (cfg.alerts.cooldown_hours || 0) * 3.6e6;
  const out = new Set();
  if (!existsSync(LOG)) return out;
  for (const line of readFileSync(LOG, "utf8").split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (e.alerted && Date.parse(e.at) >= since) out.add(e.token);
    } catch { /* skip a bad line */ }
  }
  return out;
}

async function sendTelegram(payload) {
  const res = await fetch(`https://api.telegram.org/bot${TG_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(payload),
  });
  const body = await res.json().catch(() => ({}));
  if (!body.ok) throw new Error(`Telegram sendMessage failed: ${body.description || res.status}`); // never print the token
}

const started = new Date();
const at = started.toISOString();
const { features } = await runPipeline(get, cfg);
const scored = scoreAll(features, cfg);
const skip = recentlyAlerted(started.getTime());
const sendOn = new Set(cfg.alerts.send_on);
const when = started.toISOString().slice(0, 16).replace("T", " ") + " UTC";

let sent = 0;
for (const c of scored) {
  const entry = logEntry(c, at);
  const wants = sendOn.has(c.decision);
  if (wants && skip.has(c.token)) entry.alert_skipped = `cooldown (${cfg.alerts.cooldown_hours}h)`;
  else if (wants) {
    const payload = telegramPayload(c, TG_CHAT || "<TELEGRAM_CHAT_ID>", { when });
    if (DRY) {
      console.log(`\n--- would send (dry run) ---\n${payload.text}\n`);
    } else {
      try { await sendTelegram(payload); entry.alerted = true; sent++; } catch (err) { entry.alert_error = String(err.message); }
    }
  }
  appendFileSync(LOG, JSON.stringify(entry) + "\n");
  console.log(`${c.decision.padEnd(5)} ${String(c.score).padStart(3)}  ${c.kind.padEnd(5)} ${c.symbol.padEnd(10)} ${c.rule}`);
}

console.log(`\n${scored.length} candidates, ${calls} API calls, ${DRY ? "dry run (no Telegram vars)" : `${sent} alert(s) sent`}. Log: ${LOG}`);
