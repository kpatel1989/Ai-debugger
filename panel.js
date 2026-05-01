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
  activeContextView: null,
  contextViewData: null,
  contextViewLoading: false,
  contextViewError: "",
  focusedItem: null,  // network request or element the user right-clicked
  networkRequests: [],
  networkCount: 0,
  sourceFiles: [],
  sourceManifest: [],
  sourceCount: 0,
  loadingHint: "",
};

// Get context bridge from devtools.js. The DevTools panel can attach this
// after panel.js loads, so resolve it at call time instead of caching it.
function getContextBridge() {
  return window.__devmindContext;
}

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
    state.networkRequests = getContextBridge()?.getNetworkRequests() || [];
    if (state.activeContextView === "network") {
      state.contextViewData = state.networkRequests;
      render();
    } else {
      refreshContextBar();
    }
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
    <div class="drawer ${state.activeContextView ? "open" : ""}" id="contextDrawer">
      ${renderContextDrawer()}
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
  const sourceCount = state.sourceFiles.length || state.sourceManifest.length || state.sourceCount;
  const isActive = (view) => state.activeContextView === view;
  return `
    <div class="context-bar" id="contextBar">
      <div class="ctx-badge ${isActive("network") ? "active" : ""}" id="badgeNet">
        🌐 Network <span class="ctx-count ${netCount === 0 ? "zero" : ""}">${netCount}</span>
      </div>
      <div class="ctx-badge ${isActive("dom") ? "active" : ""}" id="badgeDom">📄 DOM</div>
      <div class="ctx-badge ${isActive("storage") ? "active" : ""}" id="badgeStorage">💾 Storage</div>
      <div class="ctx-badge ${isActive("console") ? "active" : ""}" id="badgeLogs">📋 Console</div>
      <div class="ctx-badge ${isActive("source") ? "active" : ""}" id="badgeSource">
        &lt;/&gt; Source <span class="ctx-count ${sourceCount === 0 ? "zero" : ""}">${sourceCount}</span>
      </div>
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
      ${state.loadingHint ? `<div class="typing-hint">${escapeHtml(state.loadingHint)}</div>` : ""}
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

function renderContextDrawer() {
  if (!state.activeContextView) return "";

  const titleByView = {
    network: "Network Requests",
    dom: "DOM Snapshot",
    storage: "Local Storage",
    console: "Console Logs",
    source: "Source Files",
  };

  if (state.contextViewLoading) {
    return `
      <div class="drawer-header">
        <span>${titleByView[state.activeContextView]}</span>
        <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
      </div>
      <div class="drawer-empty">Loading...</div>
    `;
  }

  if (state.contextViewError) {
    return `
      <div class="drawer-header">
        <span>${titleByView[state.activeContextView]}</span>
        <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
      </div>
      <div class="drawer-empty error">${escapeHtml(state.contextViewError)}</div>
    `;
  }

  if (state.activeContextView === "network") return renderNetworkDrawer(state.contextViewData || []);
  if (state.activeContextView === "dom") return renderDomDrawer(state.contextViewData || "");
  if (state.activeContextView === "storage") return renderStorageDrawer(state.contextViewData || {});
  if (state.activeContextView === "console") return renderConsoleDrawer(state.contextViewData || []);
  if (state.activeContextView === "source") return renderSourceDrawer(state.contextViewData || []);
  return "";
}

function renderNetworkDrawer(requests) {
  if (requests.length === 0) {
    return `
      <div class="drawer-header">
        <span>Network Requests</span>
        <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
      </div>
      <div class="drawer-empty">No requests captured yet. Reload the page with DevTools open.</div>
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

function renderDomDrawer(domSnapshot) {
  return `
    <div class="drawer-header">
      <span>DOM Snapshot</span>
      <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
    </div>
    <pre class="drawer-code">${escapeHtml(truncateText(domSnapshot || "No DOM snapshot available.", 12000))}</pre>
  `;
}

function renderStorageDrawer(storage) {
  const entries = Object.entries(storage);
  if (entries.length === 0) {
    return `
      <div class="drawer-header">
        <span>Local Storage</span>
        <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
      </div>
      <div class="drawer-empty">No localStorage entries found.</div>
    `;
  }

  return `
    <div class="drawer-header">
      <span>Local Storage</span>
      <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
    </div>
    <div class="kv-list">
      ${entries.map(([key, value]) => `
        <div class="kv-row">
          <div class="kv-key">${escapeHtml(key)}</div>
          <div class="kv-value">${escapeHtml(truncateText(value, 1000))}</div>
        </div>
      `).join("")}
    </div>
  `;
}

function renderConsoleDrawer(logs) {
  if (logs.length === 0) {
    return `
      <div class="drawer-header">
        <span>Console Logs</span>
        <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
      </div>
      <div class="drawer-empty">No console logs captured yet.</div>
    `;
  }

  return `
    <div class="drawer-header">
      <span>Console Logs</span>
      <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
    </div>
    <div class="log-list">
      ${logs.slice().reverse().map((log) => `
        <div class="log-row ${logLevelClass(log.level)}">
          <span class="log-level">${escapeHtml((log.level || "log").toUpperCase())}</span>
          <span class="log-message">${escapeHtml(truncateText((log.args || []).join(" "), 1200))}</span>
        </div>
      `).join("")}
    </div>
  `;
}

function renderSourceDrawer(files) {
  if (files.length === 0) {
    return `
      <div class="drawer-header">
        <span>Source Files</span>
        <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
      </div>
      <div class="drawer-empty">No source files captured yet. Reload the page with DevTools open.</div>
    `;
  }

  return `
    <div class="drawer-header">
      <span>Source Files — available to the agent</span>
      <button class="btn-ghost" id="btnCloseDrawer" style="padding:2px 8px;font-size:10px;">✕</button>
    </div>
    <div class="source-list">
      ${files.map((file, index) => `
        <div class="source-row" data-source-idx="${index}">
          <span class="source-type">${escapeHtml(file.type || fileExtension(file.url))}</span>
          <span class="source-url" title="${escapeHtml(file.url)}">${escapeHtml(truncateUrl(file.url))}</span>
          <span class="source-size">${formatByteCount(file.contentLength || file.content?.length || 0)}${file.truncated ? "+" : ""}</span>
        </div>
      `).join("")}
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
  bindContextBarEvents();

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

  document.getElementById("btnCloseDrawer")?.addEventListener("click", () => {
    closeContextView();
    render();
  });

  // Network row click → focus
  document.querySelectorAll(".net-row").forEach(row => {
    row.addEventListener("click", () => {
      const idx = parseInt(row.dataset.netIdx);
      const requests = getContextBridge()?.getNetworkRequests() || [];
      state.focusedItem = { type: "network", data: requests[idx] };
      closeContextView();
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

  document.querySelectorAll(".source-ref").forEach(link => {
    link.addEventListener("click", (e) => {
      e.preventDefault();
      const index = parseInt(link.dataset.sourceIndex, 10);
      const line = parseInt(link.dataset.sourceLine, 10) || 1;
      openSourceReference(index, line);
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

function bindContextBarEvents() {
  document.getElementById("badgeNet")?.addEventListener("click", () => {
    openContextView("network");
  });
  document.getElementById("badgeDom")?.addEventListener("click", () => {
    openContextView("dom");
  });
  document.getElementById("badgeStorage")?.addEventListener("click", () => {
    openContextView("storage");
  });
  document.getElementById("badgeLogs")?.addEventListener("click", () => {
    openContextView("console");
  });
  document.getElementById("badgeSource")?.addEventListener("click", () => {
    openContextView("source");
  });
}

function refreshContextBar() {
  const contextBar = document.getElementById("contextBar");
  if (!contextBar) return;
  contextBar.outerHTML = renderContextBar();
  bindContextBarEvents();
}

async function openContextView(view) {
  if (state.activeContextView === view) {
    closeContextView();
    render();
    return;
  }

  state.activeContextView = view;
  state.contextViewData = null;
  state.contextViewError = "";
  const requestedView = view;

  if (view === "network") {
    state.networkRequests = getContextBridge()?.getNetworkRequests() || [];
    state.contextViewData = state.networkRequests;
    state.contextViewLoading = false;
    render();
    return;
  }

  state.contextViewLoading = true;
  render();

  let nextData = null;
  let nextError = "";
  try {
    if (view === "dom") {
      nextData = await (getContextBridge()?.getDOMSnapshot() ?? Promise.resolve(""));
    } else if (view === "storage") {
      nextData = await (getContextBridge()?.getLocalStorage() ?? Promise.resolve({}));
    } else if (view === "console") {
      nextData = await (getContextBridge()?.getConsoleLogs() ?? Promise.resolve([]));
    } else if (view === "source") {
      nextData = await (getContextBridge()?.getSourceFiles() ?? Promise.resolve([]));
      state.sourceFiles = nextData;
      state.sourceCount = nextData.length;
    }
  } catch (err) {
    nextError = err?.message || `Unable to load ${view} context.`;
  } finally {
    if (state.activeContextView !== requestedView) return;
    state.contextViewData = nextData;
    state.contextViewError = nextError;
    state.contextViewLoading = false;
    render();
  }
}

function closeContextView() {
  state.activeContextView = null;
  state.contextViewData = null;
  state.contextViewLoading = false;
  state.contextViewError = "";
}

async function openSourceReference(index, line) {
  const file = state.sourceFiles[index] || state.sourceManifest[index];
  if (!file?.url) {
    state.messages.push({
      role: "assistant",
      content: `⚠ Source reference ${index} is not loaded. Open the Source tab, then try the link again.`,
    });
    render();
    return;
  }

  try {
    await getContextBridge()?.openSourceResource(file.url, line);
  } catch (err) {
    state.messages.push({
      role: "assistant",
      content: `⚠ Could not open source file: ${err?.message || "unknown error"}`,
    });
    render();
  }
}

function shouldLoadSourceForQuestion(question) {
  if (state.sourceFiles.length > 0) return true;
  return /\b(source|code|file|function|component|script|bundle|map|where|calls?|called|endpoint|api|request|response|payload|stack|trace)\b/i.test(question);
}

function shouldIncludeFullDom(question) {
  return /\b(dom|element|selector|button|input|form|html|markup|render|visible|text)\b/i.test(question);
}

function trimContextText(value, maxLen) {
  const text = String(value ?? "");
  return text.length <= maxLen ? text : text.slice(0, maxLen);
}

async function getCachedSourceFiles() {
  if (state.sourceFiles.length > 0) return state.sourceFiles;
  const files = await (getContextBridge()?.getSourceFiles() ?? Promise.resolve([]));
  state.sourceFiles = files;
  state.sourceCount = files.length;
  return files;
}

async function getCachedSourceManifest() {
  if (state.sourceManifest.length > 0) return state.sourceManifest;
  if (state.sourceFiles.length > 0) {
    state.sourceManifest = state.sourceFiles.map(({ url, type }) => ({ url, type }));
    return state.sourceManifest;
  }
  const manifest = await (getContextBridge()?.getSourceManifest() ?? Promise.resolve([]));
  state.sourceManifest = manifest;
  state.sourceCount = manifest.length;
  return manifest;
}

// ── Submit question ───────────────────────────────────────────────────────────
async function submitQuestion(question) {
  if (!activeKey() || state.isLoading) return;

  state.messages.push({ role: "user", content: question });
  state.isLoading = true;
  state.loadingHint = shouldLoadSourceForQuestion(question)
    ? "Scanning source-aware context..."
    : "Scanning page context...";
  render();

  try {
    const shouldIncludeSource = shouldLoadSourceForQuestion(question);

    // Gather context
    const [consoleLogs, domSnapshot, localStorage, pageURL, sourceFiles, sourceManifest] = await Promise.all([
      getContextBridge()?.getConsoleLogs()    ?? Promise.resolve([]),
      getContextBridge()?.getDOMSnapshot()    ?? Promise.resolve(""),
      getContextBridge()?.getLocalStorage()   ?? Promise.resolve({}),
      getContextBridge()?.getPageURL()        ?? Promise.resolve(""),
      shouldIncludeSource
        ? getCachedSourceFiles()
        : Promise.resolve([]),
      getCachedSourceManifest(),
    ]);

    if (sourceFiles.length > 0) state.sourceFiles = sourceFiles;
    state.sourceManifest = sourceManifest;
    state.sourceCount = state.sourceFiles.length || sourceManifest.length;

    const context = {
      networkRequests: getContextBridge()?.getNetworkRequests() || [],
      consoleLogs,
      domSnapshot: trimContextText(domSnapshot, shouldIncludeFullDom(question) ? 50000 : 12000),
      localStorage,
      sourceFiles,
      sourceManifest,
      sourceFilesAvailable: state.sourceCount,
      pageURL,
      focusedItem: state.focusedItem?.data || null,
    };

    const response = await chrome.runtime.sendMessage({
      type: "LLM_QUERY",
      provider: isOpenAIModel(state.model) ? "openai" : "anthropic",
      apiKey: activeKey(),
      model: state.model,
      userMessage: question,
      chatHistory: state.messages.slice(-12).map(({ role, content }) => ({ role, content })),
      context,
    });

    if (response.error) throw new Error(response.error);

    state.messages.push({ role: "assistant", content: response.answer });
  } catch (err) {
    state.messages.push({ role: "assistant", content: `⚠ Error: ${err.message}` });
  } finally {
    state.isLoading = false;
    state.loadingHint = "";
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

  out = out.replace(/\[\[source:(\d+)(?::(\d+))?(?::(\d+))?\]\]/g, (_, index, line) => {
    const file = state.sourceFiles[Number(index)] || state.sourceManifest[Number(index)];
    const label = file?.url ? `${shortFileName(file.url)}:${line || 1}` : `source ${index}:${line || 1}`;
    return `<a href="#" class="source-ref" data-source-index="${index}" data-source-line="${line || 1}">${escapeHtml(label)}</a>`;
  });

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

function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

function truncateText(value, maxLen) {
  const text = String(value ?? "");
  if (text.length <= maxLen) return text;
  return text.slice(0, maxLen) + `\n...[truncated ${text.length - maxLen} chars]`;
}

function logLevelClass(level) {
  const normalized = String(level || "log").toLowerCase();
  return ["log", "warn", "error", "info", "debug"].includes(normalized)
    ? normalized
    : "log";
}

function fileExtension(url) {
  try {
    const pathname = new URL(url).pathname;
    const name = pathname.split("/").pop() || "";
    const ext = name.includes(".") ? name.split(".").pop() : "";
    return ext || "file";
  } catch {
    const name = String(url || "").split("/").pop() || "";
    return name.includes(".") ? name.split(".").pop() : "file";
  }
}

function shortFileName(url) {
  try {
    const pathname = new URL(url).pathname;
    return pathname.split("/").pop() || url;
  } catch {
    return String(url || "").split("/").pop() || "source";
  }
}

function formatByteCount(bytes) {
  const count = Number(bytes) || 0;
  if (count < 1024) return `${count} B`;
  if (count < 1024 * 1024) return `${Math.round(count / 1024)} KB`;
  return `${(count / 1024 / 1024).toFixed(1)} MB`;
}

// ── Init ──────────────────────────────────────────────────────────────────────
render();
