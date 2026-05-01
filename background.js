// background.js — service worker
// Handles all LLM API communication (Anthropic + OpenAI)

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (message.type === "LLM_QUERY" || message.type === "CLAUDE_QUERY") {
    handleQuery(message).then(sendResponse).catch((err) => {
      sendResponse({ error: err.message });
    });
    return true; // keep channel open for async
  }
});

async function handleQuery({ provider, apiKey, model, userMessage, context }) {
  const { networkRequests, consoleLogs, domSnapshot, localStorage, pageURL, focusedItem } = context;

  const networkSummary = networkRequests.slice(-20).map(r =>
    `[${r.method}] ${r.url} → ${r.status}\nRequest: ${truncate(r.requestBody, 300)}\nResponse: ${truncate(r.responseBody, 500)}`
  ).join("\n---\n");

  const logSummary = consoleLogs.slice(-50).map(l =>
    `[${l.level.toUpperCase()}] ${l.args.join(" ")}`
  ).join("\n");

  const domTruncated = truncate(domSnapshot, 8000);
  const localStorageSummary = truncate(JSON.stringify(localStorage, null, 2), 1000);

  const focusedBlock = focusedItem
    ? `\n\n## USER FOCUSED ON:\n${JSON.stringify(focusedItem, null, 2)}`
    : "";

  const fullSystem = `You are DevMind, an expert AI debugging assistant embedded inside Chrome DevTools.
You have full access to the page context below and answer questions about it like a senior engineer.
Be precise, concise, and reference specific parts of the context in your answers.
When relevant, suggest code fixes or explain what is happening in the network or console.

## PAGE URL
${pageURL}

## DOM SNAPSHOT (truncated)
${domTruncated}

## RECENT NETWORK REQUESTS (last 20)
${networkSummary || "No requests captured yet."}

## CONSOLE LOGS (last 50)
${logSummary || "No logs captured yet."}

## LOCAL STORAGE
${localStorageSummary || "{}"}
${focusedBlock}`;

  const useOpenAI = provider === "openai" || /^gpt-/.test(model || "");

  return useOpenAI
    ? callOpenAI({ apiKey, model, system: fullSystem, userMessage })
    : callAnthropic({ apiKey, model, system: fullSystem, userMessage });
}

async function callAnthropic({ apiKey, model, system, userMessage }) {
  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify({
      model: model || "claude-opus-4-7",
      max_tokens: 2048,
      system,
      messages: [{ role: "user", content: userMessage }],
    }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error?.message || `Anthropic API error ${response.status}`);
  }

  const data = await response.json();
  return { answer: data.content[0].text };
}

async function callOpenAI({ apiKey, model, system, userMessage }) {
  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify({
      model: model || "gpt-4o",
      max_tokens: 2048,
      messages: [
        { role: "system", content: system },
        { role: "user",   content: userMessage },
      ],
    }),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error?.message || `OpenAI API error ${response.status}`);
  }

  const data = await response.json();
  return { answer: data.choices?.[0]?.message?.content ?? "" };
}

function truncate(str, maxLen) {
  if (!str) return "";
  const s = typeof str === "string" ? str : JSON.stringify(str);
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + `\n...[truncated ${s.length - maxLen} chars]`;
}
