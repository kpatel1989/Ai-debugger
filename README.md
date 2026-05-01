# DevMind — AI DevTools Chrome Extension

An AI-powered Chrome DevTools panel with full access to page context:
network requests, console logs, DOM, and localStorage.

## File Structure

```
devtools-ai-extension/
├── manifest.json       — Extension manifest (MV3)
├── devtools.html       — DevTools entry point
├── devtools.js         — Panel creation + context collectors
├── panel.html          — Panel UI entry point
├── panel.css           — Panel styles
├── panel.js            — Panel UI logic + chat
├── background.js       — Service worker + Claude API calls
├── popup.html          — Settings popup
└── icons/              — icon16.png, icon48.png, icon128.png
```

## Setup

1. Add placeholder icons to `icons/` (16x16, 48x48, 128x128 PNGs)
2. Open Chrome → `chrome://extensions`
3. Enable **Developer mode** (top right toggle)
4. Click **Load unpacked** → select this folder
5. Open any page → open DevTools (F12) → click **DevMind** tab
6. Click ⚙ Settings → enter your Anthropic API key

## How It Works

- `devtools.js` runs persistently alongside the page, buffering all network
  requests via `chrome.devtools.network.onRequestFinished`
- Console logs are captured by injecting an override at page load time
- When you ask a question, `panel.js` collects all context asynchronously
  and sends it to `background.js`
- `background.js` calls the Claude API with full context in the system prompt
- The answer streams back to the panel

## Focusing on a specific network request

1. Open the Network drawer (click the 🌐 Network badge in the context bar)
2. Click any request row to focus it
3. The focused request is highlighted in purple and injected as priority
   context in the next Claude query

## Extending

- Add `chrome.devtools.elements` panel integration for DOM element selection
- Add streaming responses via SSE for faster UX
- Add conversation history for multi-turn debugging sessions
- Support OpenAI / Codex models by swapping the API call in background.js
