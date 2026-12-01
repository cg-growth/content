// Offline tests for ../providers.js (each provider's request and response mapping against a mocked fetch) and the holdings tool in ../tools.js.
// No keys, no network.   node runner/test-providers.mjs
import assert from "node:assert/strict";
import { TOOL_DEFS, createTools } from "../tools.js";
import { listModels, pickDefault, runAgent, keyMismatch, adapterFor, ProviderError, ANTHROPIC_DEFAULT } from "../providers.js";

const KEY = "test-key-not-real";
let passed = 0;
async function test(name, fn) {
  try { await fn(); passed++; console.log(`ok   ${name}`); }
  catch (e) { console.error(`FAIL ${name}\n${e.stack}`); process.exitCode = 1; }
}

/** fetch mock: replies in order, records every request (url, method, headers, parsed body). */
function mockFetch(replies) {
  const reqs = [];
  const f = async (url, init = {}) => {
    reqs.push({ url, method: init.method || "GET", headers: init.headers || {}, body: init.body ? JSON.parse(init.body) : undefined });
    const r = replies.shift();
    if (!r) throw new Error(`unexpected request ${url}`);
    if (r instanceof Error) throw r;
    const status = r.status || 200;
    return { ok: status >= 200 && status < 300, status, statusText: "", text: async () => JSON.stringify(r.json ?? {}) };
  };
  f.reqs = reqs;
  return f;
}

// stand-in tool handlers: record calls, return small results
function fakeHandlers() {
  const seen = [];
  const h = {};
  for (const t of TOOL_DEFS) h[t.name] = async (input) => { seen.push([t.name, input]); return { call_id: "c1", ok: true, tool: t.name }; };
  h.seen = seen;
  return h;
}
const base = { system: "SYS", question: "What moved?", toolDefs: TOOL_DEFS, retries: 0 };

// ---------------------------------------------------------------------------------------------
// keys and model lists
// ---------------------------------------------------------------------------------------------

await test("keyMismatch catches a key pasted under the wrong provider", () => {
  assert.equal(keyMismatch("openai", "sk-ant-abc"), "anthropic");
  assert.equal(keyMismatch("gemini", "sk-or-v1-abc"), "openrouter");
  assert.equal(keyMismatch("gemini", "sk-proj-abc"), "openai");
  assert.equal(keyMismatch("anthropic", "AIzaXYZ"), "gemini");
  assert.equal(keyMismatch("openai", "sk-proj-abc"), null);
  assert.equal(keyMismatch("anthropic", "sk-ant-abc"), null);
  assert.equal(keyMismatch("openrouter", "something-else"), null);
});

await test("anthropic: lists models with browser headers, follows pages, preselects claude-sonnet-5-5", async () => {
  const f = mockFetch([
    { json: { data: [{ id: "claude-opus-5-5", display_name: "Claude Opus 5.5", max_tokens: 128000, capabilities: { effort: { supported: true } } }], has_more: true, last_id: "claude-opus-5-5" } },
    { json: { data: [{ id: "claude-sonnet-5-5", display_name: "Claude Sonnet 5.5" }, { id: "claude-haiku-5-5", display_name: "Claude Haiku 5.5" }], has_more: false } },
  ]);
  const models = await listModels("anthropic", KEY, { fetchImpl: f });
  assert.deepEqual(models.map((m) => m.id), ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
  assert.equal(models[0].maxTokens, 128000);
  assert.equal(models[0].effort, true);
  assert.equal(f.reqs[0].url, "https://api.anthropic.com/v1/models?limit=100");
  assert.equal(f.reqs[1].url, "https://api.anthropic.com/v1/models?limit=100&after_id=claude-opus-5-5");
  assert.equal(f.reqs[0].headers["x-api-key"], KEY);
  assert.equal(f.reqs[0].headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.ok(f.reqs[0].headers["anthropic-version"]);
  assert.equal(pickDefault("anthropic", models), "claude-sonnet-5-5");
  assert.equal(pickDefault("anthropic", [{ id: "claude-sonnet-6" }, { id: "claude-opus-6" }]), "claude-sonnet-6");
  assert.equal(pickDefault("anthropic", []), ANTHROPIC_DEFAULT);
});

await test("openai: keeps chat models that can call functions, preselects the newest base gpt model", async () => {
  const ids = ["gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-5-2025-08-07", "gpt-5-pro", "gpt-5-chat-latest",
    "gpt-4o-audio-preview", "gpt-4o-realtime-preview", "gpt-4o-search-preview", "gpt-image-1", "text-embedding-3-large", "whisper-1",
    "dall-e-3", "tts-1", "o3", "o4-mini", "codex-mini-latest", "gpt-3.5-turbo-instruct", "omni-moderation-latest", "chatgpt-4o-latest"];
  const f = mockFetch([{ json: { data: ids.map((id, i) => ({ id, created: 1000 + i })) } }]);
  const models = await listModels("openai", KEY, { fetchImpl: f });
  assert.equal(f.reqs[0].url, "https://api.openai.com/v1/models");
  assert.equal(f.reqs[0].headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(new Set(models.map((m) => m.id)), new Set(["gpt-4o", "gpt-4o-mini", "gpt-4.1", "gpt-5", "gpt-5-mini", "gpt-5-nano", "gpt-5-2025-08-07", "o3", "o4-mini"]));
  assert.equal(pickDefault("openai", models), "gpt-5");
  assert.equal(pickDefault("openai", [{ id: "gpt-5.1-mini" }, { id: "gpt-5.1" }, { id: "gpt-5" }]), "gpt-5.1");
});

await test("openrouter: keeps models whose supported_parameters include tools, preselects by matching the list", async () => {
  const data = [
    { id: "anthropic/claude-sonnet-4.5", name: "Claude Sonnet 4.5", supported_parameters: ["tools", "max_tokens"], architecture: { output_modalities: ["text"] }, created: 3 },
    { id: "anthropic/claude-sonnet-5.5", name: "Claude Sonnet 5.5", supported_parameters: ["tools"], architecture: { output_modalities: ["text"] }, created: 5 },
    { id: "meta-llama/llama-3-8b-instruct", supported_parameters: ["max_tokens"], created: 4 },
    { id: "google/gemini-image", supported_parameters: ["tools"], architecture: { output_modalities: ["image"] }, created: 6 },
    { id: "openai/gpt-5", supported_parameters: ["tools"], created: 2 },
    { id: "qwen/qwen3:free", supported_parameters: ["tools"], created: 7 },
  ];
  const f = mockFetch([{ json: { data } }]);
  const models = await listModels("openrouter", KEY, { fetchImpl: f });
  assert.equal(f.reqs[0].url, "https://openrouter.ai/api/v1/models");
  assert.deepEqual(models.map((m) => m.id), ["qwen/qwen3:free", "anthropic/claude-sonnet-5.5", "anthropic/claude-sonnet-4.5", "openai/gpt-5"]);
  assert.equal(pickDefault("openrouter", models), "anthropic/claude-sonnet-5.5");
  assert.equal(pickDefault("openrouter", [{ id: "qwen/qwen3:free" }, { id: "openai/gpt-5" }]), "openai/gpt-5");
  assert.equal(pickDefault("openrouter", [{ id: "qwen/qwen3:free" }, { id: "mistral/x" }]), "mistral/x");
});

await test("gemini: key in the x-goog-api-key header (not the URL), generateContent models only, stable preselection", async () => {
  const m = (name, methods = ["generateContent"]) => ({ name: `models/${name}`, displayName: name, supportedGenerationMethods: methods });
  const f = mockFetch([
    { json: { models: [m("gemini-2.5-flash"), m("gemini-3-pro-preview"), m("text-embedding-004", ["embedContent"])], nextPageToken: "p2" } },
    { json: { models: [m("gemini-2.5-pro"), m("gemini-2.5-flash-preview-tts"), m("gemini-2.5-flash-image"), m("gemini-embedding-001", ["embedContent"]), m("gemma-3-27b-it"), m("gemini-2.5-flash-lite")] } },
  ]);
  const models = await listModels("gemini", KEY, { fetchImpl: f });
  assert.equal(f.reqs[0].url, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200");
  assert.ok(!f.reqs.some((r) => r.url.includes(KEY)), "key must not be in a URL");
  assert.equal(f.reqs[0].headers["x-goog-api-key"], KEY);
  assert.equal(f.reqs[1].url, "https://generativelanguage.googleapis.com/v1beta/models?pageSize=200&pageToken=p2");
  assert.deepEqual(models.map((x) => x.id), ["gemini-2.5-flash", "gemini-3-pro-preview", "gemini-2.5-pro", "gemini-2.5-flash-lite"]);
  assert.equal(pickDefault("gemini", models), "gemini-2.5-pro");
  assert.equal(pickDefault("gemini", [{ id: "gemini-3-pro-preview" }, { id: "gemini-3-flash-preview" }]), "gemini-3-pro-preview");
});

await test("a failed model list throws ProviderError with the status and message", async () => {
  const f = mockFetch([{ status: 401, json: { error: { message: "invalid x-api-key" } } }]);
  await assert.rejects(listModels("anthropic", KEY, { fetchImpl: f }), (e) => e instanceof ProviderError && e.status === 401 && /invalid x-api-key/.test(e.message));
  const g = mockFetch([new TypeError("Failed to fetch")]);
  await assert.rejects(listModels("openai", KEY, { fetchImpl: g }), (e) => e instanceof ProviderError && e.status === 0);
});

// ---------------------------------------------------------------------------------------------
// the agent loop, per provider
// ---------------------------------------------------------------------------------------------

await test("anthropic: Messages tools, tool_result round trip, extras for claude-sonnet-5-5", async () => {
  const f = mockFetch([
    { json: { model: "claude-sonnet-5-5", stop_reason: "tool_use", content: [
      { type: "thinking", thinking: "Checking the market", signature: "sig" },
      { type: "text", text: "Let me look." },
      { type: "tool_use", id: "tu_1", name: "get_global", input: {} },
      { type: "tool_use", id: "tu_2", name: "get_top_movers", input: { duration: "24h" } },
    ] } },
    { json: { model: "claude-sonnet-5-5", stop_reason: "end_turn", content: [{ type: "text", text: "The market is up {{c1|2%}}." }] } },
  ]);
  const h = fakeHandlers();
  const thoughts = [], tools = [];
  const res = await runAgent({ ...base, provider: "anthropic", key: KEY, model: "claude-sonnet-5-5", handlers: h, fetchImpl: f,
    hooks: { onThink: (t) => thoughts.push(t), onToolStart: (c) => tools.push(c.name) } });
  assert.equal(res.status, "done");
  assert.equal(res.text, "The market is up {{c1|2%}}.");
  assert.deepEqual(thoughts, ["Checking the market", "Let me look."]);
  assert.deepEqual(tools, ["get_global", "get_top_movers"]);
  assert.deepEqual(h.seen, [["get_global", {}], ["get_top_movers", { duration: "24h" }]]);
  const [r1, r2] = f.reqs;
  assert.equal(r1.url, "https://api.anthropic.com/v1/messages");
  assert.equal(r1.headers["x-api-key"], KEY);
  assert.equal(r1.headers["anthropic-dangerous-direct-browser-access"], "true");
  assert.match(r1.headers["anthropic-beta"], /server-side-fallback-2026-07-01/);
  assert.match(r1.headers["anthropic-beta"], /thinking-display-updates-2026-08-18/);
  assert.equal(r1.body.system, "SYS");
  assert.equal(r1.body.output_config.effort, "medium");
  assert.equal(r1.body.fallbacks, "default");
  assert.deepEqual(r1.body.thinking, { type: "adaptive", display: "updates" });
  assert.equal(r1.body.tools.length, TOOL_DEFS.length);
  assert.ok(r1.body.tools.every((t) => t.name && t.input_schema && t.strict === true));
  assert.deepEqual(r1.body.messages, [{ role: "user", content: "What moved?" }]);
  // turn 2: assistant content passed back unchanged (thinking included), then all results in one user message
  assert.equal(r2.body.messages[1].role, "assistant");
  assert.equal(r2.body.messages[1].content[0].type, "thinking");
  assert.equal(r2.body.messages[2].role, "user");
  assert.deepEqual(r2.body.messages[2].content.map((b) => [b.type, b.tool_use_id]), [["tool_result", "tu_1"], ["tool_result", "tu_2"]]);
  assert.equal(JSON.parse(r2.body.messages[2].content[0].content).tool, "get_global");
});

await test("anthropic: haiku gets no fallbacks or progress-note beta; a 400 on the first turn retries without extras", async () => {
  const f = mockFetch([
    { status: 400, json: { error: { message: "unknown field" } } },
    { json: { stop_reason: "end_turn", content: [{ type: "text", text: "Done." }] } },
  ]);
  const res = await runAgent({ ...base, provider: "anthropic", key: KEY, model: "claude-haiku-5-5", handlers: fakeHandlers(), fetchImpl: f });
  assert.equal(res.status, "done");
  assert.equal(f.reqs[0].body.fallbacks, undefined);
  assert.equal(f.reqs[0].headers["anthropic-beta"], undefined);
  assert.equal(f.reqs[0].body.output_config.effort, "medium");
  assert.equal(f.reqs[1].body.output_config, undefined, "retry drops extras");
  // custom older model with capabilities from the list saying no effort
  const g = mockFetch([{ json: { stop_reason: "end_turn", content: [{ type: "text", text: "x" }] } }]);
  await runAgent({ ...base, provider: "anthropic", key: KEY, model: "claude-haiku-4-5", modelInfo: { effort: false, maxTokens: 64000 }, handlers: fakeHandlers(), fetchImpl: g });
  assert.equal(g.reqs[0].body.output_config, undefined);
  assert.equal(g.reqs[0].body.max_tokens, 16000);
});

await test("anthropic: refusal stops the run", async () => {
  const f = mockFetch([{ json: { stop_reason: "refusal", content: [] } }]);
  const res = await runAgent({ ...base, provider: "anthropic", key: KEY, model: "claude-opus-5-5", handlers: fakeHandlers(), fetchImpl: f });
  assert.equal(res.status, "refusal");
});

await test("openai: Chat Completions function tools (strict), tool messages per call, bad JSON args become an error result", async () => {
  const f = mockFetch([
    { json: { model: "gpt-5", choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: null, refusal: null, annotations: [], tool_calls: [
      { id: "call_a", type: "function", function: { name: "get_news", arguments: "{\"page\":1,\"coin_id\":\"\"}" } },
      { id: "call_b", type: "function", function: { name: "get_global", arguments: "{oops" } },
    ] } }] } },
    { json: { model: "gpt-5", choices: [{ finish_reason: "stop", message: { role: "assistant", content: "Brief." } }] } },
  ]);
  const h = fakeHandlers();
  const done = [];
  const res = await runAgent({ ...base, provider: "openai", key: KEY, model: "gpt-5", handlers: h, fetchImpl: f, hooks: { onToolDone: (c, out, ok) => done.push([c.name, ok]) } });
  assert.equal(res.status, "done");
  assert.equal(res.text, "Brief.");
  assert.deepEqual(h.seen, [["get_news", { page: 1, coin_id: "" }]]);
  assert.deepEqual(done, [["get_news", true], ["get_global", false]]);
  const [r1, r2] = f.reqs;
  assert.equal(r1.url, "https://api.openai.com/v1/chat/completions");
  assert.equal(r1.headers.authorization, `Bearer ${KEY}`);
  assert.deepEqual(r1.body.messages, [{ role: "system", content: "SYS" }, { role: "user", content: "What moved?" }]);
  assert.equal(r1.body.max_tokens, undefined);
  const news = r1.body.tools.find((t) => t.function.name === "get_news");
  assert.equal(news.type, "function");
  assert.equal(news.function.strict, true);
  assert.equal(news.function.parameters.additionalProperties, false);
  assert.deepEqual(news.function.parameters.required, ["page", "coin_id"]);
  // turn 2: the assistant message (only role, content, tool_calls) and one tool message per call
  const m = r2.body.messages;
  assert.deepEqual(Object.keys(m[2]).sort(), ["content", "role", "tool_calls"]);
  assert.deepEqual(m.slice(3).map((x) => [x.role, x.tool_call_id]), [["tool", "call_a"], ["tool", "call_b"]]);
  assert.match(m[4].content, /^Error: The tool arguments weren't valid JSON/);
});

await test("openai: a 400 on the first turn retries without strict; content_filter is a refusal", async () => {
  const f = mockFetch([
    { status: 400, json: { error: { message: "strict not supported" } } },
    { json: { choices: [{ finish_reason: "stop", message: { content: "ok" } }] } },
  ]);
  await runAgent({ ...base, provider: "openai", key: KEY, model: "gpt-4-old", handlers: fakeHandlers(), fetchImpl: f });
  assert.equal(f.reqs[0].body.tools[0].function.strict, true);
  assert.equal(f.reqs[1].body.tools[0].function.strict, undefined);
  const g = mockFetch([{ json: { choices: [{ finish_reason: "content_filter", message: { content: "" } }] } }]);
  assert.equal((await runAgent({ ...base, provider: "openai", key: KEY, model: "gpt-5", handlers: fakeHandlers(), fetchImpl: g })).status, "refusal");
});

await test("openrouter: same Chat Completions shape, no strict, reasoning_details passed back, 200-with-error throws", async () => {
  const f = mockFetch([
    { json: { model: "anthropic/claude-sonnet-5.5", choices: [{ finish_reason: "tool_calls", message: { role: "assistant", content: "", reasoning: "long", reasoning_details: [{ type: "reasoning.text", text: "r" }], tool_calls: [
      { id: "t1", type: "function", function: { name: "get_trending", arguments: "{}" } },
    ] } }] } },
    { json: { model: "anthropic/claude-sonnet-5.5", choices: [{ finish_reason: "stop", message: { content: "Trending brief." } }] } },
  ]);
  const res = await runAgent({ ...base, provider: "openrouter", key: KEY, model: "anthropic/claude-sonnet-5.5", handlers: fakeHandlers(), fetchImpl: f });
  assert.equal(res.text, "Trending brief.");
  assert.equal(f.reqs[0].url, "https://openrouter.ai/api/v1/chat/completions");
  assert.equal(f.reqs[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(f.reqs[0].body.tools[0].function.strict, undefined);
  assert.deepEqual(f.reqs[1].body.messages[2].reasoning_details, [{ type: "reasoning.text", text: "r" }]);
  assert.equal(f.reqs[1].body.messages[3].tool_call_id, "t1");
  const g = mockFetch([{ json: { error: { code: 402, message: "Insufficient credits" } } }]);
  await assert.rejects(runAgent({ ...base, provider: "openrouter", key: KEY, model: "x/y", handlers: fakeHandlers(), fetchImpl: g }), (e) => e.status === 402);
});

await test("gemini: generateContent with functionDeclarations, model turn kept with thought signatures, functionResponse parts", async () => {
  const f = mockFetch([
    { json: { modelVersion: "gemini-2.5-pro", candidates: [{ finishReason: "STOP", content: { role: "model", parts: [
      { text: "Checking holdings." },
      { functionCall: { name: "get_wallet_holdings", args: { address: "ABC" } }, thoughtSignature: "sigA" },
      { functionCall: { id: "fc-2", name: "get_global", args: {} } },
    ] } }] } },
    { json: { modelVersion: "gemini-2.5-pro", candidates: [{ finishReason: "STOP", content: { role: "model", parts: [{ text: "Gemini " }, { text: "brief." }] } }] } },
  ]);
  const h = fakeHandlers();
  const res = await runAgent({ ...base, provider: "gemini", key: KEY, model: "gemini-2.5-pro", handlers: h, fetchImpl: f });
  assert.equal(res.status, "done");
  assert.equal(res.text, "Gemini brief.");
  assert.deepEqual(h.seen, [["get_wallet_holdings", { address: "ABC" }], ["get_global", {}]]);
  const [r1, r2] = f.reqs;
  assert.equal(r1.url, "https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent");
  assert.ok(!r1.url.includes(KEY));
  assert.equal(r1.headers["x-goog-api-key"], KEY);
  assert.deepEqual(r1.body.systemInstruction, { parts: [{ text: "SYS" }] });
  assert.deepEqual(r1.body.contents, [{ role: "user", parts: [{ text: "What moved?" }] }]);
  const decl = r1.body.tools[0].functionDeclarations;
  assert.equal(decl.length, TOOL_DEFS.length);
  assert.equal(decl.find((d) => d.name === "get_global").parameters, undefined, "no-argument tools omit parameters");
  const movers = decl.find((d) => d.name === "get_top_movers").parameters;
  assert.equal(movers.additionalProperties, undefined);
  assert.deepEqual(movers.properties.duration.enum, ["1h", "24h", "7d", "14d", "30d"]);
  assert.ok(!JSON.stringify(decl).includes("additionalProperties") && !JSON.stringify(decl).includes("strict"));
  assert.equal(r2.body.contents[1].role, "model");
  assert.equal(r2.body.contents[1].parts[1].thoughtSignature, "sigA");
  const fr = r2.body.contents[2];
  assert.equal(fr.role, "user");
  assert.deepEqual(fr.parts.map((p) => [p.functionResponse.name, p.functionResponse.id]), [["get_wallet_holdings", undefined], ["get_global", "fc-2"]]);
  assert.equal(fr.parts[0].functionResponse.response.result.tool, "get_wallet_holdings");
});

await test("gemini: a blocked prompt and a SAFETY finish are refusals", async () => {
  const f = mockFetch([{ json: { promptFeedback: { blockReason: "SAFETY" } } }]);
  const r = await runAgent({ ...base, provider: "gemini", key: KEY, model: "gemini-2.5-flash", handlers: fakeHandlers(), fetchImpl: f });
  assert.equal(r.status, "refusal");
  assert.match(r.refusal, /SAFETY/);
  const g = mockFetch([{ json: { candidates: [{ finishReason: "SAFETY", content: { parts: [] } }] } }]);
  assert.equal((await runAgent({ ...base, provider: "gemini", key: KEY, model: "gemini-2.5-flash", handlers: fakeHandlers(), fetchImpl: g })).status, "refusal");
});

// ---------------------------------------------------------------------------------------------
// shared loop behavior
// ---------------------------------------------------------------------------------------------

await test("retries a 429 once, then succeeds", async () => {
  const f = mockFetch([{ status: 429, json: { error: { message: "slow down" } } }, { json: { choices: [{ finish_reason: "stop", message: { content: "ok" } }] } }]);
  const retried = [];
  const res = await runAgent({ ...base, retries: 1, provider: "openai", key: KEY, model: "gpt-5", handlers: fakeHandlers(), fetchImpl: f, hooks: { onRetry: (e) => retried.push(e.status) } });
  assert.equal(res.status, "done");
  assert.deepEqual(retried, [429]);
});

await test("a 401 is not retried and surfaces as ProviderError", async () => {
  const f = mockFetch([{ status: 401, json: { error: { message: "bad key" } } }]);
  await assert.rejects(runAgent({ ...base, retries: 2, provider: "openai", key: KEY, model: "gpt-5", handlers: fakeHandlers(), fetchImpl: f }), (e) => e instanceof ProviderError && e.status === 401);
  assert.equal(f.reqs.length, 1);
});

await test("stops at the turn limit", async () => {
  const toolTurn = () => ({ json: { stop_reason: "tool_use", content: [{ type: "tool_use", id: "x", name: "get_global", input: {} }] } });
  const f = mockFetch([toolTurn(), toolTurn(), toolTurn()]);
  const res = await runAgent({ ...base, maxTurns: 3, provider: "anthropic", key: KEY, model: "claude-opus-5-5", handlers: fakeHandlers(), fetchImpl: f });
  assert.equal(res.status, "turn_limit");
});

await test("an aborted signal stops the run", async () => {
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(runAgent({ ...base, provider: "gemini", key: KEY, model: "gemini-2.5-pro", handlers: fakeHandlers(), fetchImpl: mockFetch([]), signal: ac.signal }), (e) => e.name === "AbortError");
});

await test("adapters exist for all four providers", () => {
  for (const p of ["anthropic", "openai", "openrouter", "gemini"]) assert.ok(adapterFor(p));
});

// ---------------------------------------------------------------------------------------------
// tools.js: get_wallet_holdings reads Coingecko's wallet balances endpoint
// ---------------------------------------------------------------------------------------------

const BAL = {
  data: { id: "ABC", type: "wallet_balance", attributes: {
    wallet_address: "ABC", total_value_usd: "1000.5", total_holdings: 4,
    networks: [{ network: "solana", value_usd: "1000.5", holdings: 4, last_updated_at: "2026-12-01T03:51:23Z" }],
    balances: [
      { network: "solana", address: "Mint1", token_type: "spl", name: "Tesla xStock", symbol: "TSLAx", decimals: 8, coingecko_coin_id: "tesla-xstock", balance_raw: "200000000", balance: "2", price_usd: "412.20", value_usd: "824.40", h24_price_change_percentage: "1.20" },
      { network: "solana", address: "11111111111111111111111111111111", token_type: "native", name: "Solana", symbol: "SOL", decimals: 9, coingecko_coin_id: "solana", balance_raw: "2000000000", balance: null, price_usd: "72.18", value_usd: "144.36", h24_price_change_percentage: "-2.5" },
      { network: "solana", address: "Fake", token_type: "spl", name: "USD Coin", symbol: "USDC", decimals: 6, coingecko_coin_id: null, balance_raw: "593980860000", balance: "593980.86", price_usd: "0.989", value_usd: null, h24_price_change_percentage: null },
      { network: "solana", address: "Look", token_type: "spl", name: "dogwifhat", symbol: "WIF", decimals: 6, coingecko_coin_id: null, balance_raw: "1", balance: "31.74", price_usd: "1", value_usd: "31.74", h24_price_change_percentage: null },
    ],
  } },
};

await test("get_wallet_holdings makes one balances call and values listed, priced tokens only", async () => {
  const seen = [];
  const cg = async (path, params, opts) => { seen.push([path, params, opts.xray]); return { id: "c1", data: BAL }; };
  const out = await createTools({ cg }).get_wallet_holdings({ address: "ABC" });
  assert.equal(seen.length, 1);
  assert.equal(seen[0][0], "/onchain/wallets/ABC/balances");
  assert.equal(seen[0][1].networks, "solana");
  assert.equal(seen[0][2], "holdings");
  assert.deepEqual(out.holdings.map((h) => h.symbol), ["TSLAx", "SOL"]);
  assert.equal(out.total_value_usd, 968.76);
  assert.equal(out.listed_tokens, 2);
  assert.equal(out.unlisted_or_unpriced_tokens, 2);
  const sol = out.holdings[1];
  assert.equal(sol.coin_id, "solana");
  assert.equal(sol.amount, 2); // falls back to balance_raw / 10^decimals
  assert.equal(sol.change_24h_pct, -2.5);
  assert.deepEqual(sol.refs, { amount: "c1", price: "c1", change_24h: "c1" });
  assert.deepEqual(out.call_ids, { balances: "c1" });
});

await test("get_wallet_holdings returns no balances (with the reason) when the call fails softly", async () => {
  const cg = async () => { throw Object.assign(new Error("Coingecko API 429 (rate limited, try again in a minute)"), { soft: true, status: 429, id: "c1" }); };
  const out = await createTools({ cg }).get_wallet_holdings({ address: "ABC" });
  assert.equal(out.balances_unavailable, true);
  assert.match(out.warning, /rate limited/);
  assert.deepEqual(out.holdings, []);
  // a hard failure (the recorder and the runner) still throws
  const hard = createTools({ cg: async () => { throw new Error("boom"); } });
  await assert.rejects(hard.get_wallet_holdings({ address: "ABC" }), /boom/);
});

console.log(`\n${passed} passed${process.exitCode ? ", some failed" : ""}`);
