// panel.js — DevMind panel UI
// Runs inside the DevTools panel window

// ── State ────────────────────────────────────────────────────────────────────
const state = {
  messages: [],
  isLoading: false,
  apiKey: "",
  openaiKey: "",
  model: "claude-opus-4-7",
  showSettings: false,
  showNetworkDrawer: false,
  focusedItem: null,  // network request or element the user right-clicked
  networkRequests: [],
  networkCount: 0,
};

// Get context bridge from devtools.js
const ctx = window.__devmindContext;

// ── Load saved settings ───────────────────────────────────────────────────────
chrome.storage.local.get(["apiKey", "openaiKey", "model"], (data) => {
  if (data.apiKey)    state.apiKey    = data.apiKey;
  if (data.openaiKey) state.openaiKey = data.openaiKey;
  if (data.model)     state.model     = data.model;
  render();
});

// ── Listen for network updates ────────────────────────────────────────────────
chrome.runtime.onMessage.addListener((msg) => {
  if (msg.type === "NETWORK_UPDATE") {
    state.networkCount = msg.count;
    state.networkRequests = ctx?.getNetworkRequests() || [];
    renderContextBar();
    if (state.showNetworkDrawer) renderNetworkDrawer();
  }
});

// ── Render ────────────────────────────────────────────────────────────────────
function render() {
  const root = document.getElementById("root");
  root.innerHTML = `
    ${renderHeader()}
    ${renderContextBar()}
    ${state.focusedItem ? renderFocusedBar() : ""}
    <div class="chat-area" id="chatArea">
      ${state.messages.length === 0 ? renderEmptyState() : state.messages.map(renderMessage).join("")}
      ${state.isLoading ? renderTyping() : ""}
    </div>
    <div class="drawer ${state.showNetworkDrawer ? "open" : ""}" id="netDrawer">
      ${renderNetworkDrawer()}
    </div>
    ${renderInputArea()}
    ${state.showSettings ? renderSettingsModal() : ""}
  `;
  bindEvents();
  scrollToBottom();
}

function renderHeader() {
  return `
    <div class="header">
      <div class="logo">
        <div class="logo-dot"></div>
        DevMind
      </div>
      <div class="header-controls">
        <select class="model-select" id="modelSelect">
          <optgroup label="Anthropic">
            <option value="claude-opus-4-7"            ${state.model === "claude-opus-4-7"            ? "selected" : ""}>claude-opus-4-7</option>
            <option value="claude-sonnet-4-6"          ${state.model === "claude-sonnet-4-6"          ? "selected" : ""}>claude-sonnet-4-6</option>
            <option value="claude-haiku-4-5-20251001"  ${state.model === "claude-haiku-4-5-20251001"  ? "selected" : ""}>claude-haiku-4-5</option>
          </optgroup>
          <optgroup label="OpenAI">
            <option value="gpt-5"        ${state.model === "gpt-5"        ? "selected" : ""}>gpt-5</option>
            <option value="gpt-5-mini"   ${state.model === "gpt-5-mini"   ? "selected" : ""}>gpt-5-mini</option>
            <option value="gpt-4o"       ${state.model === "gpt-4o"       ? "selected" : ""}>gpt-4o</option>
            <option value="gpt-4o-mini"  ${state.model === "gpt-4o-mini"  ? "selected" : ""}>gpt-4o-mini</option>
          </optgroup>
        </select>
        <button class="btn-settings" id="btnSettings">⚙ Settings</button>
      </div>
    </div>
  `;
}

function renderContextBar() {
  const netCount = state.networkRequests.length;
  return `
    <div class="context-bar" id="contextBar">
      <div class="ctx-badge ${state.showNetworkDrawer ? "active" : ""}" id="badgeNet">
        🌐 Network <span class="ctx-count ${netCount === 0 ? "zero" : ""}">${netCount}</span>
      </div>
      <div class="ctx-badge" id="badgeDom">📄 DOM</div>
      <div class="ctx-badge" id="badgeStorage">💾 Storage</div>
      <div class="ctx-badge" id="badgeLogs">📋 Console</div>
    </div>
  `;
}

function renderFocusedBar() {
  const label = state.focusedItem.type === "network"
    ? `${state.focusedItem.data.method} ${truncateUrl(state.focusedItem.data.url)}`
    : "Selected Element";
  return `
    <div class="focused-item">
      <span class="focused-label">FOCUSED ›</span>
      <span>${label}</span>
      <button class="focused-clear" id="btnClearFocus">✕</button>
    </div>
  `;
}

function renderMessage(msg) {
  return `
    <div class="message ${msg.role}">
      <div class="message-role">${msg.role === "user" ? "YOU" : "DEVMIND"}</div>
      <div class="message-body">${formatMessageBody(msg.content)}</div>
    </div>
  `;
}

function renderTyping() {
  return `
    <div class="message assistant">
      <div class="message-role">DEVMIND</div>
      <div class="typing">
        <div class="typing-dot"></div>
        <div class="typing-dot"></div>
        <div class="typing-dot"></div>
      </div>
    </div>
  `;
}

function isOpenAIModel(m) {
  return /^gpt-/.test(m);
}
function activeKey() {
  return isOpenAIModel(state.model) ? state.openaiKey : state.apiKey;
}

function renderEmptyState() {
  const noKey = !activeKey();
  return `
    <div class="empty-state">
      <div class="empty-glyph">⬡</div>
      <div>${noKey ? "Set your API key in Settings to get started." : "Ask anything about this page."}</div>
      ${!noKey ? `
        <div class="suggestions">
          <button class="suggestion-chip" data-q="What API calls has this page made?">What API calls has this page made?</button>
          <button class="suggestion-chip" data-q="Are there any errors in the console?">Are there any errors in the console?</button>
          <button class="suggestion-chip" data-q="What is stored in localStorage?">What is stored in localStorage?</button>
          <button class="suggestion-chip" data-q="Summarize what this page does based on the DOM.">Summarize what this page does based on the DOM.</button>
        </div>
      ` : ""}
    </div>
  `;
}

function renderNetworkDrawer() {
  const requests = ctx?.getNetworkRequests() || [];
  if (requests.length === 0) {
    return `
      <div class="drawer-header">
        <span>Network Requests</span>
        <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
      </div>
      <div style="padding:12px 16px;font-family:var(--mono);font-size:11px;color:var(--muted);">No requests captured yet. Reload the page with DevTools open.</div>
    `;
  }
  return `
    <div class="drawer-header">
      <span>Network Requests — click to focus</span>
      <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
    </div>
    <div class="drawer-list">
      ${requests.slice().reverse().map((r, i) => {
        const statusClass = r.status >= 200 && r.status < 300 ? "ok" : r.status >= 300 && r.status < 400 ? "redir" : "err";
        const isFocused = state.focusedItem?.type === "network" && state.focusedItem?.data?.url === r.url;
        return `
          <div class="net-row ${isFocused ? "selected" : ""}" data-net-idx="${requests.length - 1 - i}">
            <span class="net-method ${r.method}">${r.method}</span>
            <span class="net-status ${statusClass}">${r.status || "···"}</span>
            <span class="net-url" title="${r.url}">${truncateUrl(r.url)}</span>
          </div>
        `;
      }).join("")}
    </div>
  `;
}

function renderInputArea() {
  return `
    <div class="input-area">
      <div class="input-row">
        <textarea
          class="question-input"
          id="questionInput"
          placeholder="${state.focusedItem ? "Ask about the focused item..." : "Ask anything about this page..."}"
          rows="1"
          ${!activeKey() ? "disabled" : ""}
        ></textarea>
        <button class="btn-send" id="btnSend" ${state.isLoading || !activeKey() ? "disabled" : ""}>
          ${state.isLoading ? "···" : "ASK →"}
        </button>
      </div>
      <div class="input-hint">
        <span><span class="hint-key">Enter</span> to send</span>
        <span><span class="hint-key">Shift+Enter</span> for new line</span>
        ${!activeKey() ? '<span style="color:var(--red);">⚠ No API key set</span>' : ""}
      </div>
    </div>
  `;
}

function renderSettingsModal() {
  return `
    <div class="modal-overlay" id="modalOverlay">
      <div class="modal">
        <h2>⚙ Settings</h2>
        <div class="field">
          <label>Anthropic API Key</label>
          <input type="password" id="inputApiKey" placeholder="sk-ant-..." value="${state.apiKey}" />
        </div>
        <div class="field">
          <label>OpenAI API Key</label>
          <input type="password" id="inputOpenaiKey" placeholder="sk-..." value="${state.openaiKey}" />
        </div>
        <div class="modal-actions">
          <button class="btn-ghost" id="btnCancelSettings">Cancel</button>
          <button class="btn-primary" id="btnSaveSettings">Save</button>
        </div>
      </div>
    </div>
  `;
}

// ── Bind Events ───────────────────────────────────────────────────────────────
function bindEvents() {
  // Settings
  document.getElementById("btnSettings")?.addEventListener("click", () => {
    state.showSettings = true; render();
  });
  document.getElementById("btnCancelSettings")?.addEventListener("click", () => {
    state.showSettings = false; render();
  });
  document.getElementById("btnSaveSettings")?.addEventListener("click", () => {
    const key = document.getElementById("inputApiKey").value.trim();
    const okey = document.getElementById("inputOpenaiKey").value.trim();
    state.apiKey = key;
    state.openaiKey = okey;
    chrome.storage.local.set({ apiKey: key, openaiKey: okey });
    state.showSettings = false;
    render();
  });
  document.getElementById("modalOverlay")?.addEventListener("click", (e) => {
    if (e.target.id === "modalOverlay") { state.showSettings = false; render(); }
  });

  // Model select
  document.getElementById("modelSelect")?.addEventListener("change", (e) => {
    state.model = e.target.value;
    chrome.storage.local.set({ model: state.model });
  });

  // Network drawer toggle
  document.getElementById("badgeNet")?.addEventListener("click", () => {
    state.showNetworkDrawer = !state.showNetworkDrawer;
    state.networkRequests = ctx?.getNetworkRequests() || [];
    render();
  });
  document.getElementById("btnCloseDrawer")?.addEventListener("click", () => {
    state.showNetworkDrawer = false; render();
  });

  // Network row click → focus
  document.querySelectorAll(".net-row").forEach(row => {
    row.addEventListener("click", () => {
      const idx = parseInt(row.dataset.netIdx);
      const requests = ctx?.getNetworkRequests() || [];
      state.focusedItem = { type: "network", data: requests[idx] };
      state.showNetworkDrawer = false;
      render();
    });
  });

  // Clear focus
  document.getElementById("btnClearFocus")?.addEventListener("click", () => {
    state.focusedItem = null; render();
  });

  // Suggestion chips
  document.querySelectorAll(".suggestion-chip").forEach(chip => {
    chip.addEventListener("click", () => {
      const q = chip.dataset.q;
      submitQuestion(q);
    });
  });

  // Send button
  document.getElementById("btnSend")?.addEventListener("click", () => {
    const val = document.getElementById("questionInput")?.value.trim();
    if (val) submitQuestion(val);
  });

  // Textarea — Enter to send, Shift+Enter for newline, auto-resize
  const textarea = document.getElementById("questionInput");
  if (textarea) {
    textarea.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        const val = textarea.value.trim();
        if (val) submitQuestion(val);
      }
    });
    textarea.addEventListener("input", () => {
      textarea.style.height = "auto";
      textarea.style.height = Math.min(textarea.scrollHeight, 120) + "px";
    });
    textarea.focus();
  }
}

// ── Submit question ───────────────────────────────────────────────────────────
async function submitQuestion(question) {
  if (!activeKey() || state.isLoading) return;

  state.messages.push({ role: "user", content: question });
  state.isLoading = true;
  render();

  try {
    // Gather context
    const [consoleLogs, domSnapshot, localStorage, pageURL] = await Promise.all([
      ctx?.getConsoleLogs()    ?? Promise.resolve([]),
      ctx?.getDOMSnapshot()    ?? Promise.resolve(""),
      ctx?.getLocalStorage()   ?? Promise.resolve({}),
      ctx?.getPageURL()        ?? Promise.resolve(""),
    ]);

    const context = {
      networkRequests: ctx?.getNetworkRequests() || [],
      consoleLogs,
      domSnapshot,
      localStorage,
      pageURL,
      focusedItem: state.focusedItem?.data || null,
    };

    const response = await chrome.runtime.sendMessage({
      type: "LLM_QUERY",
      provider: isOpenAIModel(state.model) ? "openai" : "anthropic",
      apiKey: activeKey(),
      model: state.model,
      userMessage: question,
      context,
    });

    if (response.error) throw new Error(response.error);

    state.messages.push({ role: "assistant", content: response.answer });
  } catch (err) {
    state.messages.push({ role: "assistant", content: `⚠ Error: ${err.message}` });
  } finally {
    state.isLoading = false;
    render();
  }
}

// ── Helpers ───────────────────────────────────────────────────────────────────
function scrollToBottom() {
  const area = document.getElementById("chatArea");
  if (area) area.scrollTop = area.scrollHeight;
}

function truncateUrl(url) {
  if (!url) return "";
  try {
    const u = new URL(url);
    const path = u.pathname + u.search;
    return path.length > 50 ? path.slice(0, 50) + "…" : path || u.hostname;
  } catch {
    return url.length > 55 ? url.slice(0, 55) + "…" : url;
  }
}

function formatMessageBody(text) {
  // Escape HTML first
  let out = text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");

  // Code blocks
  out = out.replace(/```(\w*)\n?([\s\S]*?)```/g, (_, lang, code) =>
    `<pre><code>${code.trim()}</code></pre>`
  );

  // Inline code
  out = out.replace(/`([^`]+)`/g, "<code>$1</code>");

  // Bold
  out = out.replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");

  return out;
}

// ── Init ──────────────────────────────────────────────────────────────────────
render();
