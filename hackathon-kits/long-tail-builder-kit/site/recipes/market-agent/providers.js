// 24/7 market agent: one agent loop, four AI model providers.
//
// The tools (./tools.js) are the single registry: names, descriptions and JSON schemas in TOOL_DEFS, and
// the handlers from createTools(). Each provider below is a thin adapter that only translates:
//   - the tool registry into that provider's tool format
//   - the conversation into its request body, and its response back into { calls, text, stop }
//   - tool results into the message shape it expects next turn
// runAgent() drives the loop the same way for all of them, so the page renders one transcript UI.
//
// Plain fetch, no SDKs, no DOM: the page calls it from the browser with the visitor's key (held in memory
// only), runner/agent.js calls it from Node, and runner/test-providers.mjs tests it against a mocked fetch.

export const PROVIDERS = {
  anthropic: {
    label: "Anthropic", host: "api.anthropic.com", keyLabel: "Anthropic API key", placeholder: "sk-ant-…",
    keyPattern: /^sk-ant-/,
  },
  openai: {
    label: "OpenAI", host: "api.openai.com", keyLabel: "OpenAI API key", placeholder: "sk-…",
    keyPattern: /^sk-(?!ant-|or-)/,
  },
  openrouter: {
    label: "OpenRouter", host: "openrouter.ai", keyLabel: "OpenRouter API key", placeholder: "sk-or-v1-…",
    keyPattern: /^sk-or-/,
  },
  gemini: {
    label: "Google Gemini", host: "generativelanguage.googleapis.com", keyLabel: "Gemini API key", placeholder: "AIza…",
    keyPattern: /^AIza/,
  },
};

// Offered when Anthropic's model list can't load. The other providers fall back to a typed model ID.
export const ANTHROPIC_MODELS = ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"];
export const ANTHROPIC_DEFAULT = "claude-sonnet-5-5";

/** A key that clearly belongs to another provider (so it's never sent to the wrong host). */
export function keyMismatch(provider, key) {
  if (PROVIDERS[provider].keyPattern.test(key)) return null;
  for (const [id, p] of Object.entries(PROVIDERS)) if (id !== provider && p.keyPattern.test(key)) return id;
  return null;
}

export class ProviderError extends Error {
  constructor(status, message, provider) {
    super(message);
    this.name = "ProviderError";
    this.status = status; // 0 = couldn't reach the host
    this.provider = provider;
  }
}

async function call(fetchImpl, provider, url, { method = "GET", headers = {}, body, signal } = {}) {
  let res;
  try {
    res = await fetchImpl(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), signal });
  } catch (e) {
    if (e?.name === "AbortError") throw e;
    throw new ProviderError(0, `Couldn't reach ${PROVIDERS[provider].host}: ${e?.message || e}`, provider);
  }
  const text = await res.text();
  let j = null;
  try { j = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  const msg = (x) => x?.error?.message || x?.message || (typeof x?.error === "string" ? x.error : "") || text.slice(0, 240) || res.statusText;
  if (!res.ok) throw new ProviderError(res.status, msg(j), provider);
  // OpenRouter can answer 200 with an error object instead of choices
  if (j?.error && !j.choices && !j.content && !j.candidates && !j.data && !j.models) throw new ProviderError(Number(j.error.code) || 502, msg(j), provider);
  return j;
}

const isRetryable = (e) => e instanceof ProviderError && [0, 429, 500, 502, 503, 504, 529].includes(e.status);
const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  signal?.addEventListener("abort", () => { clearTimeout(t); reject(abortError()); }, { once: true });
});
const abortError = () => Object.assign(new Error("Stopped."), { name: "AbortError" });

// ---------------------------------------------------------------------------------------------
// Model lists: fetched with the visitor's key, filtered to chat models that can call tools
// ---------------------------------------------------------------------------------------------

const versionOf = (s) => Number(String(s).replace(/-/g, ".")) || 0;

const anthropicHeaders = (key) => ({
  "x-api-key": key,
  "anthropic-version": "2023-06-01",
  "anthropic-dangerous-direct-browser-access": "true",
  "content-type": "application/json",
});

const LISTERS = {
  async anthropic(key, f, signal) {
    const out = [];
    let after = "";
    for (let page = 0; page < 5; page++) {
      const j = await call(f, "anthropic", `https://api.anthropic.com/v1/models?limit=100${after ? `&after_id=${encodeURIComponent(after)}` : ""}`, { headers: anthropicHeaders(key), signal });
      out.push(...(j?.data || []));
      if (!j?.has_more || !j.last_id) break;
      after = j.last_id;
    }
    // every Claude model on the Messages API supports tool use
    return out.filter((m) => /^claude-/.test(m.id)).map((m) => ({
      id: m.id, label: m.display_name && m.display_name !== m.id ? `${m.display_name} · ${m.id}` : m.id,
      maxTokens: m.max_tokens, effort: m.capabilities?.effort?.supported,
    }));
  },

  async openai(key, f, signal) {
    const j = await call(f, "openai", "https://api.openai.com/v1/models", { headers: { authorization: `Bearer ${key}` }, signal });
    // /v1/models doesn't say what each model supports, so keep chat models and drop the families that
    // can't do Chat Completions function calling (audio, realtime, search, image, embeddings, Responses-only).
    const skip = /(audio|realtime|transcribe|tts|image|dall-e|whisper|embedding|moderation|search|instruct|codex|computer-use|deep-research|chat-latest|-pro\b|babbage|davinci)/i;
    return (j?.data || [])
      .filter((m) => /^(gpt-|o\d)/i.test(m.id) && !skip.test(m.id))
      .sort((a, b) => (b.created || 0) - (a.created || 0) || a.id.localeCompare(b.id))
      .map((m) => ({ id: m.id, label: m.id }));
  },

  async openrouter(key, f, signal) {
    const j = await call(f, "openrouter", "https://openrouter.ai/api/v1/models", { headers: { authorization: `Bearer ${key}` }, signal });
    return (j?.data || [])
      .filter((m) => (m.supported_parameters || []).includes("tools"))
      .filter((m) => !m.architecture?.output_modalities || m.architecture.output_modalities.includes("text"))
      .sort((a, b) => (b.created || 0) - (a.created || 0) || a.id.localeCompare(b.id))
      .map((m) => ({ id: m.id, label: m.name && m.name !== m.id ? `${m.name} · ${m.id}` : m.id }));
  },

  async gemini(key, f, signal) {
    const out = [];
    let token = "";
    for (let page = 0; page < 5; page++) {
      const j = await call(f, "gemini", `https://generativelanguage.googleapis.com/v1beta/models?pageSize=200${token ? `&pageToken=${encodeURIComponent(token)}` : ""}`, { headers: { "x-goog-api-key": key }, signal });
      out.push(...(j?.models || []));
      if (!j?.nextPageToken) break;
      token = j.nextPageToken;
    }
    // generateContent models only, minus embedding, speech, image and live-audio variants
    const skip = /(embedding|aqa|tts|image|imagen|veo|live|audio|robotics|computer-use|learnlm|gemma)/i;
    return out
      .filter((m) => (m.supportedGenerationMethods || []).includes("generateContent"))
      .map((m) => ({ ...m, id: String(m.name || "").replace(/^models\//, "") }))
      .filter((m) => /^gemini-/.test(m.id) && !skip.test(m.id))
      .map((m) => ({ id: m.id, label: m.displayName && m.displayName !== m.id ? `${m.displayName} · ${m.id}` : m.id }));
  },
};

/** Models the key can use, for the model dropdown. Throws ProviderError if the list can't load. */
export async function listModels(provider, key, { fetchImpl = fetch, signal } = {}) {
  return LISTERS[provider](key, fetchImpl, signal);
}

/**
 * The model to preselect, chosen by matching the loaded list (no hard-coded IDs except Anthropic's default):
 * each provider's general-purpose model, newest version, stable before preview.
 */
export function pickDefault(provider, models = []) {
  const ids = models.map((m) => m.id);
  const best = (re, rank = () => 0) => ids
    .map((id) => ({ id, m: id.match(re) }))
    .filter((x) => x.m)
    .sort((a, b) => rank(a.m) - rank(b.m) || versionOf(b.m[1]) - versionOf(a.m[1]))[0]?.id;
  switch (provider) {
    case "anthropic":
      return ids.includes(ANTHROPIC_DEFAULT) ? ANTHROPIC_DEFAULT : best(/^claude-sonnet-(\d+(?:-\d+)?)$/) || ids[0] || ANTHROPIC_DEFAULT;
    case "openai":
      // highest gpt-N version, the base model before -mini and -nano
      return best(/^gpt-(\d+(?:\.\d+)?)(?:-(mini|nano))?$/, (m) => ({ undefined: 0, mini: 1, nano: 2 })[m[2]]) || ids[0];
    case "openrouter":
      // the same families the recipe is written around, in this order, newest version first
      return best(/^anthropic\/claude-sonnet-(\d+(?:[.-]\d+)?)$/)
        || best(/^openai\/gpt-(\d+(?:\.\d+)?)$/)
        || best(/^google\/gemini-(\d+(?:\.\d+)?)-pro$/)
        || ids.find((id) => !id.endsWith(":free")) || ids[0];
    case "gemini":
      // stable before preview, newest version, then pro before flash before flash-lite
      return best(/^gemini-(\d+(?:\.\d+)?)-(pro|flash|flash-lite)(-preview.*|-exp.*)?$/, (m) => (m[3] ? 10 : 0) + ({ pro: 0, flash: 1, "flash-lite": 2 })[m[2]]) || ids[0];
    default:
      return ids[0];
  }
}

// ---------------------------------------------------------------------------------------------
// Adapters: request body in, { calls, text, thoughts, stop, model } out
// ---------------------------------------------------------------------------------------------

// Gemini's `parameters` takes an OpenAPI-style subset: no additionalProperties, no strict
function geminiSchema(s) {
  if (Array.isArray(s)) return s.map(geminiSchema);
  if (!s || typeof s !== "object") return s;
  const out = {};
  for (const [k, v] of Object.entries(s)) {
    if (k === "additionalProperties" || k === "strict" || k === "$schema") continue;
    out[k] = k === "properties" ? Object.fromEntries(Object.entries(v).map(([p, ps]) => [p, geminiSchema(ps)])) : geminiSchema(v);
  }
  return out;
}

const parseArgs = (s) => {
  if (s && typeof s === "object") return { input: s };
  try { return { input: s ? JSON.parse(s) : {} }; } catch { return { input: {}, inputError: "The tool arguments weren't valid JSON." }; }
};

function chatCompletions(provider, url, extraHeaders = {}) {
  return {
    start: ({ system, question }) => ({ messages: [{ role: "system", content: system }, { role: "user", content: question }] }),
    // OpenAI gets strict function schemas (TOOL_DEFS already fit its rules); dropped once if a model rejects them
    hasExtras: () => provider === "openai",
    request({ key, model, toolDefs, conv, extras }) {
      return {
        url,
        headers: { authorization: `Bearer ${key}`, "content-type": "application/json", ...extraHeaders },
        body: {
          model,
          messages: conv.messages,
          tools: toolDefs.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.input_schema, ...(extras && provider === "openai" ? { strict: true } : {}) } })),
        },
      };
    },
    parse(j) {
      const choice = j?.choices?.[0];
      const msg = choice?.message || {};
      const calls = (msg.tool_calls || []).filter((tc) => tc.type === "function" || tc.function).map((tc) => ({ id: tc.id, name: tc.function?.name, ...parseArgs(tc.function?.arguments) }));
      const text = typeof msg.content === "string" ? msg.content : Array.isArray(msg.content) ? msg.content.map((p) => p.text || "").join("") : "";
      const fr = choice?.finish_reason;
      const stop = msg.refusal || fr === "content_filter" ? "refusal" : fr === "length" ? "max_tokens" : calls.length ? "tool" : "end";
      return { calls, text: text.trim(), thoughts: [], stop, refusal: msg.refusal || "", model: j?.model, raw: msg };
    },
    pushAssistant(conv, r) {
      const m = { role: "assistant", content: r.raw.content ?? null };
      if (r.raw.tool_calls?.length) m.tool_calls = r.raw.tool_calls;
      if (provider === "openrouter" && r.raw.reasoning_details) m.reasoning_details = r.raw.reasoning_details; // keeps reasoning models consistent across turns
      conv.messages.push(m);
    },
    pushResults(conv, results) {
      for (const x of results) conv.messages.push({ role: "tool", tool_call_id: x.call.id, content: x.ok ? JSON.stringify(x.out) : `Error: ${x.out.error}` });
    },
  };
}

const ADAPTERS = {
  anthropic: {
    start: ({ question }) => ({ messages: [{ role: "user", content: question }] }),
    hasExtras: () => true,
    request({ key, model, system, toolDefs, conv, extras, info = {} }) {
      const betas = [];
      const body = {
        model,
        max_tokens: Math.min(16000, info.maxTokens || 16000),
        system,
        tools: toolDefs.map(({ name, description, input_schema, strict }) => ({ name, description, input_schema, ...(strict ? { strict } : {}) })),
        messages: conv.messages,
      };
      if (extras) {
        // current models: medium effort, progress notes between tool calls, and server-side refusal fallbacks.
        // Dropped once (and the plain request retried) if the model rejects any of them.
        if (info.effort ?? /^claude-(opus|sonnet|haiku|fable)-5/.test(model)) body.output_config = { effort: "medium" };
        if (/^claude-(opus-5-5|sonnet-5-5|fable-5(-[12])?)$/.test(model)) {
          body.thinking = { type: "adaptive", display: "updates" };
          betas.push("thinking-display-updates-2026-08-18");
        }
        if (/^claude-(opus-5-5|sonnet-5-5|opus-5|fable-5-[12])$/.test(model)) {
          body.fallbacks = "default";
          betas.push("server-side-fallback-2026-07-01");
        }
      }
      return {
        url: "https://api.anthropic.com/v1/messages",
        headers: { ...anthropicHeaders(key), ...(betas.length ? { "anthropic-beta": betas.join(",") } : {}) },
        body,
      };
    },
    parse(j) {
      const content = j?.content || [];
      const calls = content.filter((b) => b.type === "tool_use").map((b) => ({ id: b.id, name: b.name, input: b.input || {} }));
      const text = content.filter((b) => b.type === "text").map((b) => b.text).join("\n").trim();
      const thoughts = content.filter((b) => b.type === "thinking" && b.thinking?.trim()).map((b) => b.thinking.trim());
      const sr = j?.stop_reason;
      const stop = sr === "refusal" ? "refusal" : sr === "max_tokens" ? "max_tokens" : calls.length ? "tool" : "end";
      return { calls, text, thoughts, stop, model: j?.model, raw: content };
    },
    // keep the full content (thinking blocks included) for the next turn
    pushAssistant(conv, r) { conv.messages.push({ role: "assistant", content: r.raw }); },
    pushResults(conv, results) {
      conv.messages.push({
        role: "user",
        content: results.map((x) => ({ type: "tool_result", tool_use_id: x.call.id, content: x.ok ? JSON.stringify(x.out) : `Error: ${x.out.error}`, ...(x.ok ? {} : { is_error: true }) })),
      });
    },
  },

  openai: chatCompletions("openai", "https://api.openai.com/v1/chat/completions"),
  openrouter: chatCompletions("openrouter", "https://openrouter.ai/api/v1/chat/completions"),

  // Gemini's native generateContent API with functionDeclarations
  gemini: {
    start: ({ question }) => ({ contents: [{ role: "user", parts: [{ text: question }] }], turn: 0 }),
    hasExtras: () => false,
    request({ key, model, system, toolDefs, conv }) {
      const functionDeclarations = toolDefs.map((t) => {
        const hasParams = Object.keys(t.input_schema?.properties || {}).length > 0; // empty objects are rejected
        return { name: t.name, description: t.description, ...(hasParams ? { parameters: geminiSchema(t.input_schema) } : {}) };
      });
      return {
        url: `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model.replace(/^models\//, ""))}:generateContent`,
        headers: { "x-goog-api-key": key, "content-type": "application/json" },
        body: { systemInstruction: { parts: [{ text: system }] }, contents: conv.contents, tools: [{ functionDeclarations }] },
      };
    },
    parse(j, conv) {
      const cand = j?.candidates?.[0];
      if (!cand) return { calls: [], text: "", thoughts: [], stop: "refusal", refusal: j?.promptFeedback?.blockReason ? `Blocked: ${j.promptFeedback.blockReason}` : "", model: j?.modelVersion, raw: null };
      const turn = conv.turn++;
      const parts = cand.content?.parts || [];
      const calls = parts.filter((p) => p.functionCall).map((p, i) => ({
        id: p.functionCall.id || `g${turn}-${i}`, providerId: p.functionCall.id, name: p.functionCall.name, input: p.functionCall.args || {},
      }));
      const text = parts.filter((p) => typeof p.text === "string" && !p.thought).map((p) => p.text).join("").trim();
      const thoughts = parts.filter((p) => p.thought && p.text?.trim()).map((p) => p.text.trim());
      const fr = cand.finishReason;
      if (fr === "MALFORMED_FUNCTION_CALL" && !calls.length) throw new ProviderError(502, "Gemini returned a malformed tool call. Run it again or pick another model.", "gemini");
      const stop = ["SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"].includes(fr) ? "refusal" : fr === "MAX_TOKENS" ? "max_tokens" : calls.length ? "tool" : "end";
      return { calls, text, thoughts, stop, refusal: stop === "refusal" ? `Finish reason: ${fr}` : "", model: j?.modelVersion, raw: cand.content };
    },
    // the model turn goes back unchanged, so thought signatures stay attached to their function calls
    pushAssistant(conv, r) { if (r.raw) conv.contents.push({ role: "model", ...r.raw }); },
    pushResults(conv, results) {
      conv.contents.push({
        role: "user",
        parts: results.map((x) => ({ functionResponse: { name: x.call.name, ...(x.call.providerId ? { id: x.call.providerId } : {}), response: x.ok ? { result: x.out } : { error: x.out.error } } })),
      });
    },
  },
};

/** The request a provider would get for a conversation (exported for tests). */
export const adapterFor = (provider) => ADAPTERS[provider];

/**
 * Run the agent: ask the model, run the tools it calls, send the results back, until it answers.
 * @param {object} o
 * @param {"anthropic"|"openai"|"openrouter"|"gemini"} o.provider
 * @param {string} o.key        the visitor's API key (memory only)
 * @param {string} o.model
 * @param {object} [o.modelInfo] { maxTokens, effort } from listModels, when known
 * @param {string} o.system
 * @param {string} o.question
 * @param {Array}  o.toolDefs   TOOL_DEFS from tools.js
 * @param {object} o.handlers   createTools() result
 * @param {object} [o.hooks]    onRequest(turn), onResponse(turn), onThink(text), onToolStart(call), onToolDone(call, out, ok), onRetry(err, waitMs)
 * @returns {Promise<{status:"done"|"max_tokens"|"refusal"|"turn_limit", text?:string, model?:string, refusal?:string}>}
 */
export async function runAgent({ provider, key, model, modelInfo, system, question, toolDefs, handlers, hooks = {}, signal, fetchImpl = fetch, maxTurns = 10, retries = 2 }) {
  const A = ADAPTERS[provider];
  if (!A) throw new Error(`Unknown provider ${provider}`);
  const conv = A.start({ system, question });
  let extras = A.hasExtras(model);
  let lastModel = model;

  for (let turn = 0; turn < maxTurns; turn++) {
    if (signal?.aborted) throw abortError();
    hooks.onRequest?.(turn);
    let j;
    try {
      for (let attempt = 0; ; attempt++) {
        const req = A.request({ key, model, system, toolDefs, conv, extras, info: modelInfo || {} });
        try {
          j = await call(fetchImpl, provider, req.url, { method: "POST", headers: req.headers, body: req.body, signal });
          break;
        } catch (e) {
          if (attempt < retries && isRetryable(e)) {
            const ms = 1500 * 2 ** attempt;
            hooks.onRetry?.(e, ms);
            await sleep(ms, signal);
            continue;
          }
          throw e;
        }
      }
    } catch (e) {
      hooks.onResponse?.(turn);
      if (turn === 0 && extras && e instanceof ProviderError && e.status === 400) { extras = false; turn--; continue; }
      throw e;
    }
    hooks.onResponse?.(turn);

    const r = A.parse(j, conv);
    lastModel = r.model || lastModel;
    if (r.stop === "refusal") return { status: "refusal", refusal: r.refusal, text: r.text, model: lastModel };
    A.pushAssistant(conv, r);
    for (const t of r.thoughts) hooks.onThink?.(t);

    if (!r.calls.length) return { status: r.stop === "max_tokens" ? "max_tokens" : "done", text: r.text, model: lastModel };
    if (r.text) hooks.onThink?.(r.text);

    const results = [];
    for (const c of r.calls) {
      hooks.onToolStart?.(c);
      let out, ok = true;
      try {
        if (c.inputError) throw new Error(c.inputError);
        if (!handlers[c.name]) throw new Error(`Unknown tool ${c.name}`);
        out = await handlers[c.name](c.input || {});
      } catch (e) {
        ok = false;
        out = { error: `${e.message}${e.id ? ` (call ${e.id})` : ""}` };
      }
      hooks.onToolDone?.(c, out, ok);
      results.push({ call: c, ok, out });
      if (signal?.aborted) throw abortError();
    }
    A.pushResults(conv, results); // all results of a turn in one message (Anthropic, Gemini) or consecutive tool messages
  }
  return { status: "turn_limit", model: lastModel };
}
