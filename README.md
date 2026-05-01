# DevMind — AI DevTools Chrome Extension

An AI-powered Chrome DevTools panel with full access to page context:
network requests, console logs, DOM, and localStorage.
It can also inspect captured page source files such as scripts, stylesheets,
documents, and source maps when Chrome exposes them to DevTools.

## File Structure

```
devtools-ai-extension/
├── manifest.json       — Extension manifest (MV3)
├── devtools.html       — DevTools entry point
├── devtools.js         — Panel creation + context collectors
├── panel.html          — Panel UI entry point
├── panel.css           — Panel styles
├── panel.js            — Panel UI logic + chat
├── background.js       — Service worker + agent loop + LLM API calls
├── popup.html          — Settings popup
└── icons/              — icon16.png, icon48.png, icon128.png
```

## Setup

1. Add placeholder icons to `icons/` (16x16, 48x48, 128x128 PNGs)
2. Open Chrome → `chrome://extensions`
3. Enable **Developer mode** (top right toggle)
4. Click **Load unpacked** → select this folder
5. Open any page → open DevTools (F12) → click **DevMind** tab
6. Click ⚙ Settings → enter your Anthropic or OpenAI API key

## How It Works

- `devtools.js` runs persistently alongside the page, buffering all network
  requests via `chrome.devtools.network.onRequestFinished`
- Console logs are captured by injecting an override at page load time
- Source files are read from `chrome.devtools.inspectedWindow.getResources`
  with size caps to avoid sending unbounded bundles to the model
- For speed, each question sends a lightweight source manifest by default and
  loads full source contents only for source/code/network-correlation questions
  or after the Source tab has been opened
- When you ask a question, `panel.js` collects context asynchronously and
  sends it to `background.js`
- `background.js` runs a bounded agent loop. The model can call local tools to
  inspect network requests, console logs, DOM snippets, localStorage values,
  and source files before producing its answer
- The agent has broad discovery tools that search all captured debugging
  resources together, then drill into specific network requests, storage keys,
  DOM chunks, console entries, or source offsets for evidence
- For network-related bugs, the agent can inspect a request/response and then
  search captured source for matching endpoint paths, payload keys, or response
  fields
- For localStorage update-time questions, the agent searches key/value variants
  and extracts timestamp-like fields before answering; if the evidence is
  missing, it asks a focused follow-up instead of returning an empty message
- Recent chat history is included so follow-up questions stay grounded in the
  current debugging session
- The final answer is returned to the panel

## Focusing on a specific network request

1. Open the Network drawer (click the 🌐 Network badge in the context bar)
2. Click any request row to focus it
3. The focused request is highlighted in purple and injected as priority
   context in the next agent query

## Source inspection

Click the `</> Source` context tab to see the captured source files available
to the agent. Ask questions like "Which code calls this failed endpoint?" or
"Find where this response field is rendered" and DevMind will search the
network data and source files together.

When DevMind references source code, it emits clickable source links that open
the matching DevTools resource at the cited line. If a `sourceMappingURL` or
`.map` resource is available, source-map metadata is included in source tool
results so the agent can cite the map as supporting context.

## Extending

- Add `chrome.devtools.elements` panel integration for DOM element selection
- Add streaming responses via SSE for faster UX
- Add visible agent trace output for tool calls
