// Records the wallet recipe's fallback data: site/recipes/consumer-wallet/data/sample.json
//
//   node record/consumer-wallet.mjs                 record the preset wallets in presets.json
//   node record/consumer-wallet.mjs --survey <addr> print a one-line summary per address, write nothing
//
// It runs the same pipeline as the page (site/recipes/consumer-wallet/wallet.js), so the sample
// matches what the live page would show. Coingecko calls go through the hosted kit's proxy
// (KIT_PROXY_BASE), so no key is needed. Solana holdings come from the public Solana RPC, which
// allows server-side calls but rate-limits them, so calls are paced.

import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadWallet, callKey, loadChart, isShown } from "../site/recipes/consumer-wallet/wallet.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIR = path.join(ROOT, "site/recipes/consumer-wallet");
const BASE = (process.env.KIT_PROXY_BASE || "https://faint-thicket-5vqq.here.now").replace(/\/$/, "") + "/api/cg";
const RPC = process.env.SOLANA_RPC || "https://api.mainnet-beta.solana.com";
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const memo = new Map();
let calls = {};
let rpcCalls = {};
const memStore = new Map();
const storage = { getItem: (k) => memStore.get(k) ?? null, setItem: (k, v) => memStore.set(k, v) };

async function get(p, params = {}) {
  const key = callKey(p, params);
  if (!memo.has(key)) {
    for (let attempt = 0; ; attempt++) {
      const res = await fetch(BASE + key, { headers: { accept: "application/json" } });
      if (res.ok) { memo.set(key, await res.json()); break; }
      if (attempt >= 2 || res.status < 429) throw new Error(`${res.status} ${key}`);
      await sleep(3000 * (attempt + 1));
    }
  }
  const data = memo.get(key);
  if (!p.startsWith("/rwas/")) calls[key] = trim(p, data);
  return data;
}

async function rpc(method, params) {
  for (let attempt = 0; ; attempt++) {
    await sleep(2500);
    const res = await fetch(RPC, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });
    const j = await res.json().catch(() => ({}));
    if (j.result !== undefined) {
      rpcCalls[`${method}:${JSON.stringify(params)}`] = trimRpc(method, j.result);
      return j.result;
    }
    if (attempt >= 4) throw new Error(`RPC ${method}: ${JSON.stringify(j.error || res.status)}`);
    await sleep(4000 * (attempt + 1));
  }
}

// keep the sample small: drop long text and zero balances the page never reads
function trim(p, data) {
  if (/\/info$/.test(p) && data?.data?.attributes) {
    const a = { ...data.data.attributes };
    delete a.description; delete a.websites; delete a.image;
    return { data: { ...data.data, attributes: a } };
  }
  return data;
}
function trimRpc(method, result) {
  if (method !== "getTokenAccountsByOwner") return result;
  return { ...result, value: (result.value || []).filter((a) => Number(a.account?.data?.parsed?.info?.tokenAmount?.uiAmount || 0) > 0) };
}

async function toDataUri(url) {
  try {
    const res = await fetch(url);
    if (!res.ok) return null;
    const type = res.headers.get("content-type") || "image/png";
    if (!type.startsWith("image/")) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 12000) return null; // skip heavy logos; the page falls back to a letter avatar
    return `data:${type};base64,${buf.toString("base64")}`;
  } catch { return null; }
}

const fmt = (v) => (v == null ? "-" : "$" + Math.round(v).toLocaleString("en-US"));

async function survey(addrs) {
  for (const a of addrs) {
    calls = {}; rpcCalls = {};
    try {
      const v = await loadWallet(a, { get, rpc, storage });
      const vis = v.holdings.filter((h) => isShown(h));
      console.log([a, fmt(v.totals.valueUsd), `${vis.length} shown / ${v.holdings.length}`, `rwa ${v.totals.rwaCount} ${fmt(v.totals.rwaValueUsd)}`,
        `pnl r ${fmt(v.pnl?.realized)} u ${fmt(v.pnl?.unrealized)}`, vis.slice(0, 8).map((h) => h.symbol + (h.rwa ? "*" : "")).join(",")].join(" | "));
    } catch (e) { console.log(a, "ERROR", e.message); }
  }
}

async function record() {
  const presets = JSON.parse(await readFile(path.join(DIR, "data/presets.json"), "utf8")).presets;
  const out = { recorded: new Date().toISOString(), note: "Fallback data for the wallet recipe, recorded from the live API by record/consumer-wallet.mjs.", wallets: {}, rwaIndex: {}, logos: {} };
  for (const p of presets) {
    calls = {}; rpcCalls = {};
    const v = await loadWallet(p.address, { get, rpc, storage });
    const vis = v.holdings.filter((h) => isShown(h));
    for (const h of vis.slice(0, 3)) { try { await loadChart(h, { get }); } catch { /* chart optional */ } }
    out.wallets[p.address] = { calls, rpc: rpcCalls };
    for (const h of v.holdings) {
      if (h.rwa) out.rwaIndex[h.network === "solana" ? `solana:${h.address}` : `evm:${h.address.toLowerCase()}`] = [h.rwa.issuer, h.rwa.name, h.rwa.coinId];
    }
    for (const h of vis.slice(0, 40)) {
      if (h.logo && !out.logos[h.logo]) { const d = await toDataUri(h.logo); if (d) out.logos[h.logo] = d; }
    }
    console.log(p.label, p.address, fmt(v.totals.valueUsd), `${vis.length} shown`, `rwa ${v.totals.rwaCount}`, `${Object.keys(calls).length} calls`);
  }
  const file = path.join(DIR, "data/sample.json");
  await writeFile(file, JSON.stringify(out));
  console.log("wrote", path.relative(ROOT, file), Math.round(JSON.stringify(out).length / 1024) + " KB");
}

const args = process.argv.slice(2);
if (args[0] === "--survey") await survey(args.slice(1));
else await record();
