// AI tool setup panel: pick your coding tool, then copy the Coingecko API setup and the Solana setup.
// Commands follow the Coingecko docs (docs.coingecko.com/ai-integration) and Solana's
// "Build with AI agents" guide (solana.com/developers/docs/intro/coding-with-agents).
//
//   <div data-ai-setup></div>
//   import { mountAiSetup } from "./shared/ai-setup.js"; mountAiSetup(el);

const ASSET = (f) => new URL(`../assets/${f}`, import.meta.url).href;

const TOOLS = [
  { id: "claude", name: "Claude Code", logo: "claude.svg" },
  { id: "cursor", name: "Cursor", logo: "cursor.svg" },
  { id: "codex", name: "Codex", logo: "openai.svg" },
];

const C = (s) => `<span class="c">${s}</span>`;
const K = (s) => `<span class="k">${s}</span>`;

const SETUP = {
  claude: {
    cg: `${C("# Agent Skill: endpoint and SDK know-how")}
${K("npx")} skills add coingecko/skills -g -y

${C("# Coingecko MCP server: live market and onchain data")}
${K("claude")} mcp add --transport http coingecko https://mcp.pro-api.coingecko.com/mcp

${C("# Docs MCP: search the Coingecko API docs")}
${K("claude")} mcp add --transport http coingecko-docs https://docs.coingecko.com/mcp`,
    sol: `${C("# Solana skill: current Solana APIs and conventions")}
${K("npx")} skills add https://github.com/solana-foundation/solana-dev-skill

${C("# Solana MCP server: search Solana and Anchor docs")}
${K("claude")} mcp add --transport http solana-mcp https://mcp.solana.com/mcp`,
  },
  cursor: {
    cg: `${C("// ~/.cursor/mcp.json")}
{
  "mcpServers": {
    "coingecko": {
      "command": "npx",
      "args": ["mcp-remote", "https://mcp.pro-api.coingecko.com/mcp"]
    },
    "coingecko-docs": {
      "command": "npx",
      "args": ["mcp-remote", "https://docs.coingecko.com/mcp"]
    }
  }
}`,
    sol: `${C("// ~/.cursor/mcp.json, next to the Coingecko servers")}
{
  "mcpServers": {
    "solana-mcp": { "url": "https://mcp.solana.com/mcp" }
  }
}

${C("# then add the Solana skill in your project")}
${K("npx")} skills add https://github.com/solana-foundation/solana-dev-skill`,
  },
  codex: {
    cg: `${C("# Agent Skill: endpoint and SDK know-how")}
${K("npx")} skills add coingecko/skills -g -y

${C("# Coingecko MCP server: live market and onchain data")}
${K("codex")} mcp add coingecko -- npx -y mcp-remote https://mcp.pro-api.coingecko.com/mcp

${C("# Docs MCP: search the Coingecko API docs")}
${K("codex")} mcp add coingecko-docs -- npx -y mcp-remote https://docs.coingecko.com/mcp`,
    sol: `${C("# Solana skill: current Solana APIs and conventions")}
${K("npx")} skills add https://github.com/solana-foundation/solana-dev-skill

${C("# Solana MCP server: search Solana and Anchor docs")}
${K("codex")} mcp add solana-mcp --url https://mcp.solana.com/mcp`,
  },
};

const DOCS = {
  claude: "https://docs.coingecko.com/ai-integration/claude-code",
  cursor: "https://docs.coingecko.com/ai-integration/cursor",
  codex: "https://docs.coingecko.com/ai-integration/openai-codex",
};

const SOL_ICON = `<svg viewBox="0 0 24 24" width="16" height="16" aria-hidden="true"><defs><linearGradient id="solg" x1="0" y1="1" x2="1" y2="0"><stop offset="0" stop-color="#9945FF"/><stop offset="1" stop-color="#14F195"/></linearGradient></defs><path fill="url(#solg)" d="M5.3 16.4h15.2l-1.8 2.6H3.5zM3.5 10.7h15.2l1.8 2.6H5.3zM5.3 5h15.2l-1.8 2.6H3.5z"/></svg>`;

let uid = 0;

export function mountAiSetup(host, { initial = "claude" } = {}) {
  if (!host) return;
  const id = `ai${++uid}`;
  host.classList.add("ai-setup");
  host.innerHTML = `
    <div class="ai-tools" role="tablist" aria-label="Choose your coding tool">
      ${TOOLS.map((t) => `<button type="button" role="tab" data-tool="${t.id}" aria-selected="false"><img src="${ASSET(t.logo)}" alt="" width="18" height="18">${t.name}</button>`).join("")}
    </div>
    <div class="ai-blocks">
      <div class="code ai-block cg">
        <div class="code-head"><span class="ai-label"><img src="${ASSET("CG-Symbol.svg")}" alt="" width="16" height="16">Coingecko API</span><span class="spacer"></span><a class="ai-doc" data-doc href="#" target="_blank" rel="noopener">Setup guide ↗</a><button class="copy-btn" type="button" data-copy="#${id}-cg">Copy</button></div>
        <pre id="${id}-cg"></pre>
      </div>
      <div class="code ai-block sol">
        <div class="code-head"><span class="ai-label">${SOL_ICON}Solana</span><span class="spacer"></span><a class="ai-doc" href="https://solana.com/developers/docs/intro/coding-with-agents" target="_blank" rel="noopener">Setup guide ↗</a><button class="copy-btn" type="button" data-copy="#${id}-sol">Copy</button></div>
        <pre id="${id}-sol"></pre>
      </div>
    </div>
    <p class="ai-alt small muted">Or paste this into your agent and it sets up Solana for you: <code>Set up Solana for me: fetch and follow this guide https://solana.com/developers/docs/intro/agent-setup.md</code></p>`;

  const select = (tool) => {
    host.querySelectorAll("[data-tool]").forEach((b) => b.setAttribute("aria-selected", String(b.dataset.tool === tool)));
    host.querySelector(`#${id}-cg`).innerHTML = SETUP[tool].cg;
    host.querySelector(`#${id}-sol`).innerHTML = SETUP[tool].sol;
    host.querySelector("[data-doc]").href = DOCS[tool];
  };
  host.querySelectorAll("[data-tool]").forEach((b) => b.addEventListener("click", () => select(b.dataset.tool)));
  select(initial);
}
