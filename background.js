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

async function handleQuery({ provider, apiKey, model, userMessage, context, chatHistory }) {
  const normalizedContext = normalizeContext(context);
  const toolRunner = createContextToolRunner(normalizedContext);
  const fullSystem = buildAgentSystemPrompt(normalizedContext);

  const useOpenAI = provider === "openai" || /^gpt-/.test(model || "");

  return useOpenAI
    ? callOpenAI({ apiKey, model, system: fullSystem, userMessage, chatHistory, toolRunner })
    : callAnthropic({ apiKey, model, system: fullSystem, userMessage, chatHistory, toolRunner });
}

const MAX_AGENT_TURNS = 4;
const MAX_TOOL_RESULT_CHARS = 8000;

const AGENT_TOOLS = [
  {
    name: "get_page_overview",
    description: "Get a concise overview of the inspected page, available context counts, recent errors, storage keys, and recent network requests.",
    input_schema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "search_all_debug_context",
    description: "Search network calls, console logs, localStorage, DOM, and captured source files together for a term. Use this as a broad discovery tool before drilling into a specific resource.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive search term, such as an endpoint, error message, feature name, storage key, or response field." },
        limitPerSource: { type: "integer", description: "Maximum matches per context type. Defaults to 10." },
      },
      required: ["query"],
    },
  },
  {
    name: "build_debug_evidence_bundle",
    description: "Build a compact evidence bundle for a debugging question by combining page overview, cross-context search, storage timestamp analysis, failed requests, recent errors, and optional related source matches.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "The user's debugging target, feature name, endpoint, error, storage key, or suspicious term." },
        includeRelatedSource: { type: "boolean", description: "Whether to search source code related to matched or failed network requests. Defaults to false for speed." },
      },
      required: ["query"],
    },
  },
  {
    name: "list_network_requests",
    description: "List captured network requests with stable indexes that can be passed to get_network_request.",
    input_schema: {
      type: "object",
      properties: {
        urlContains: { type: "string", description: "Optional case-insensitive substring to match against request URLs." },
        method: { type: "string", description: "Optional HTTP method filter such as GET or POST." },
        statusMin: { type: "integer", description: "Optional minimum HTTP status code." },
        statusMax: { type: "integer", description: "Optional maximum HTTP status code." },
        limit: { type: "integer", description: "Maximum number of requests to return, newest first. Defaults to 30." },
      },
    },
  },
  {
    name: "get_network_request",
    description: "Inspect one captured network request, including headers, request body, and response body.",
    input_schema: {
      type: "object",
      properties: {
        index: { type: "integer", description: "The request index returned by list_network_requests or search_network." },
      },
      required: ["index"],
    },
  },
  {
    name: "search_network",
    description: "Search URLs, headers, request bodies, and response bodies across captured network calls.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive search text." },
        limit: { type: "integer", description: "Maximum number of matches to return. Defaults to 20." },
      },
      required: ["query"],
    },
  },
  {
    name: "search_console_logs",
    description: "Search or list captured console logs by level and text.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional case-insensitive search text. Omit to list recent logs." },
        levels: {
          type: "array",
          items: { type: "string", enum: ["log", "info", "warn", "error", "debug"] },
          description: "Optional console levels to include.",
        },
        limit: { type: "integer", description: "Maximum number of logs to return, newest first. Defaults to 30." },
      },
    },
  },
  {
    name: "list_storage_keys",
    description: "List localStorage keys with short value previews.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional case-insensitive substring to match against keys or values." },
        limit: { type: "integer", description: "Maximum number of entries to return. Defaults to 50." },
      },
    },
  },
  {
    name: "get_storage_value",
    description: "Read a complete localStorage value by key, including parsed JSON when possible.",
    input_schema: {
      type: "object",
      properties: {
        key: { type: "string", description: "The exact localStorage key to inspect." },
      },
      required: ["key"],
    },
  },
  {
    name: "analyze_storage_updates",
    description: "Search localStorage for entries related to a product or key term and extract likely last-updated timestamp fields or timestamp-like values.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive product/key term to search for, such as splitio, split, auth, or cache." },
        limit: { type: "integer", description: "Maximum number of matching storage entries to analyze. Defaults to 20." },
      },
    },
  },
  {
    name: "get_dom_outline",
    description: "Get a compact outline of important DOM elements such as title, forms, inputs, buttons, links, scripts, and meta tags.",
    input_schema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "search_dom",
    description: "Search the captured DOM HTML for text, selectors, IDs, classes, attributes, or visible copy.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive search text." },
        limit: { type: "integer", description: "Maximum number of snippets to return. Defaults to 20." },
      },
      required: ["query"],
    },
  },
  {
    name: "get_dom_chunk",
    description: "Read a raw chunk of the captured DOM HTML by character offset for deeper inspection after search_dom.",
    input_schema: {
      type: "object",
      properties: {
        offset: { type: "integer", description: "Character offset in the DOM snapshot." },
        length: { type: "integer", description: "Number of characters to return. Defaults to 4000, maximum 10000." },
      },
      required: ["offset"],
    },
  },
  {
    name: "list_source_files",
    description: "List captured source files from the inspected page, including scripts, stylesheets, documents, and source maps when available.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Optional case-insensitive substring to match against source file URLs or type." },
        type: { type: "string", description: "Optional resource type filter such as script, stylesheet, document, or map." },
        limit: { type: "integer", description: "Maximum number of files to return. Defaults to 50." },
      },
    },
  },
  {
    name: "get_source_file",
    description: "Read a captured source file by index. Use offset and length to navigate large or bundled files.",
    input_schema: {
      type: "object",
      properties: {
        index: { type: "integer", description: "The source file index returned by list_source_files or search_source_code." },
        offset: { type: "integer", description: "Character offset to start reading from. Defaults to 0." },
        length: { type: "integer", description: "Number of characters to return. Defaults to 8000, maximum 20000." },
      },
      required: ["index"],
    },
  },
  {
    name: "search_source_code",
    description: "Search captured source file URLs and source contents for function names, endpoint paths, payload keys, stack trace fragments, or error text.",
    input_schema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Case-insensitive source search text." },
        fileUrlContains: { type: "string", description: "Optional substring to restrict search to source file URLs." },
        limit: { type: "integer", description: "Maximum number of matches to return. Defaults to 30." },
      },
      required: ["query"],
    },
  },
  {
    name: "find_related_source_for_network",
    description: "Given a network request index, search captured source files for likely code references to that endpoint, URL path, request keys, or response keys.",
    input_schema: {
      type: "object",
      properties: {
        networkIndex: { type: "integer", description: "The network request index from list_network_requests." },
        limit: { type: "integer", description: "Maximum number of source matches to return. Defaults to 30." },
      },
      required: ["networkIndex"],
    },
  },
];

async function callAnthropic({ apiKey, model, system, userMessage, chatHistory, toolRunner }) {
  const messages = buildConversationMessages(userMessage, chatHistory);

  for (let turn = 0; turn < MAX_AGENT_TURNS; turn++) {
    const data = await postAnthropic({ apiKey, model, system, messages, tools: toAnthropicTools() });
    const content = Array.isArray(data.content) ? data.content : [];
    const toolUses = content.filter((block) => block.type === "tool_use");

    if (toolUses.length === 0) {
      return { answer: ensureAnswer(extractAnthropicText(content), userMessage) };
    }

    messages.push({ role: "assistant", content });
    messages.push({
      role: "user",
      content: toolUses.map((toolUse) => ({
        type: "tool_result",
        tool_use_id: toolUse.id,
        content: stringifyToolResult(runTool(toolRunner, toolUse.name, toolUse.input || {})),
      })),
    });
  }

  messages.push({
    role: "user",
    content: "You have reached the maximum inspection turns. Answer the user's question now using only the evidence you already gathered.",
  });

  const data = await postAnthropic({ apiKey, model, system, messages, tools: [] });
  return { answer: ensureAnswer(extractAnthropicText(data.content || []), userMessage) };
}

async function postAnthropic({ apiKey, model, system, messages, tools }) {
  const body = {
    model: model || "claude-opus-4-7",
    max_tokens: 1536,
    system,
    messages,
  };
  if (tools?.length) body.tools = tools;

  const response = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-api-key": apiKey,
      "anthropic-version": "2023-06-01",
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error?.message || `Anthropic API error ${response.status}`);
  }

  return response.json();
}

async function callOpenAI({ apiKey, model, system, userMessage, chatHistory, toolRunner }) {
  const messages = [
    { role: getOpenAIInstructionRole(model), content: system },
    ...buildConversationMessages(userMessage, chatHistory),
  ];

  for (let turn = 0; turn < MAX_AGENT_TURNS; turn++) {
    const data = await postOpenAI({ apiKey, model, messages, tools: toOpenAITools() });
    const assistantMessage = data.choices?.[0]?.message;
    const toolCalls = assistantMessage?.tool_calls || [];

    if (!assistantMessage) return { answer: buildEmptyAnswer(userMessage) };
    if (toolCalls.length === 0) {
      return { answer: ensureAnswer(extractOpenAIText(assistantMessage), userMessage) };
    }

    messages.push({
      role: "assistant",
      content: assistantMessage.content || null,
      tool_calls: toolCalls,
    });

    for (const toolCall of toolCalls) {
      if (toolCall.type !== "function") continue;
      const args = parseToolArgs(toolCall.function?.arguments);
      const result = runTool(toolRunner, toolCall.function?.name, args);
      messages.push({
        role: "tool",
        tool_call_id: toolCall.id,
        content: stringifyToolResult(result),
      });
    }
  }

  messages.push({
    role: "user",
    content: "You have reached the maximum inspection turns. Answer the user's question now using only the evidence you already gathered.",
  });

  const data = await postOpenAI({ apiKey, model, messages, tools: [] });
  return { answer: ensureAnswer(extractOpenAIText(data.choices?.[0]?.message), userMessage) };
}

async function postOpenAI({ apiKey, model, messages, tools }) {
  const body = {
    model: model || "gpt-4o",
    max_completion_tokens: 2048,
    messages,
  };
  if (tools?.length) body.tools = tools;

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "Authorization": `Bearer ${apiKey}`,
    },
    body: JSON.stringify(body),
  });

  if (!response.ok) {
    const err = await response.json().catch(() => ({}));
    throw new Error(err.error?.message || `OpenAI API error ${response.status}`);
  }

  return response.json();
}

function buildAgentSystemPrompt(context) {
  return `You are DevMind, an AI debugging agent embedded inside Chrome DevTools.
Your job is to investigate the inspected page like a senior engineer.

Use the available tools to inspect localStorage, console logs, DOM HTML, network calls, and captured page source files before answering any question that depends on page evidence. Start with get_page_overview or build_debug_evidence_bundle unless the user's question clearly points to a specific tool. Prefer broad discovery with search_all_debug_context, then targeted exact request/storage/source inspection over guessing from summaries. Keep the investigation efficient: use one broad discovery step, then inspect only the most relevant resources.

For bugs involving network data, inspect the relevant request and response first, then use find_related_source_for_network or search_source_code to locate the frontend code that calls or consumes that endpoint. Captured source may be bundled or minified; if source maps are present, inspect them too.

For localStorage update-time questions, search likely key variants first. For example, "Splitio" should trigger searches for "splitio", "split", and "SPLITIO". Use analyze_storage_updates before answering. If that finds no matches, call list_storage_keys to inspect available key names before asking the user for clarification. If matching keys exist but no timestamp-like field exists, say that explicitly and ask which field should be treated as the update marker.

When you answer:
- Be concise and concrete.
- Cite the evidence you inspected by source, such as network request index, console log index, localStorage key, DOM snippet offset, or source file index and offset.
- When citing source files, include a clickable source token immediately after the file/line text: [[source:<index>:<line>]]. Example: app.js:42 [[source:3:42]]. If a source map is available, also mention the source map file/index and include its token, for example app.js.map [[source:4:1]].
- Separate confirmed facts from likely causes.
- If the captured context is insufficient, say what is missing and what the user should do next.
- Do not claim you navigated outside the captured DevTools context.
- Never return an empty response. If you cannot determine the answer, ask one focused follow-up question or state the exact missing evidence.

Current inspected page:
${JSON.stringify(buildPageOverview(context), null, 2)}`;
}

function normalizeContext(context = {}) {
  return {
    networkRequests: Array.isArray(context.networkRequests) ? context.networkRequests : [],
    consoleLogs: Array.isArray(context.consoleLogs) ? context.consoleLogs : [],
    domSnapshot: typeof context.domSnapshot === "string" ? context.domSnapshot : "",
    localStorage: context.localStorage && typeof context.localStorage === "object" ? context.localStorage : {},
    sourceFiles: normalizeSourceFiles(context.sourceFiles),
    sourceManifest: normalizeSourceManifest(context.sourceManifest),
    sourceFilesAvailable: Number(context.sourceFilesAvailable) || 0,
    pageURL: context.pageURL || "",
    focusedItem: context.focusedItem || null,
  };
}

function normalizeSourceFiles(sourceFiles) {
  if (!Array.isArray(sourceFiles)) return [];

  const seen = new Set();
  const files = sourceFiles
    .filter((file) => file && typeof file.url === "string")
    .map((file) => ({
      url: file.url,
      type: String(file.type || inferSourceType(file.url)),
      encoding: String(file.encoding || ""),
      content: typeof file.content === "string" ? file.content : "",
      contentLength: Number(file.contentLength) || String(file.content || "").length,
      truncated: Boolean(file.truncated),
    }))
    .filter((file) => {
      if (seen.has(file.url)) return false;
      seen.add(file.url);
      return true;
    });

  return files.map((file, index) => ({
    ...file,
    sourceMap: findSourceMapForFile(file, files, index),
  }));
}

function normalizeSourceManifest(sourceManifest) {
  if (!Array.isArray(sourceManifest)) return [];
  return sourceManifest
    .filter((file) => file && typeof file.url === "string")
    .map((file) => ({
      url: file.url,
      type: String(file.type || inferSourceType(file.url)),
    }));
}

function buildConversationMessages(userMessage, chatHistory) {
  const messages = (Array.isArray(chatHistory) ? chatHistory : [])
    .filter((message) => ["user", "assistant"].includes(message?.role))
    .filter((message) => typeof message.content === "string" && message.content.trim())
    .slice(-12)
    .map((message) => ({
      role: message.role,
      content: message.content,
    }));

  const lastMessage = messages[messages.length - 1];
  if (!lastMessage || lastMessage.role !== "user" || lastMessage.content !== userMessage) {
    messages.push({ role: "user", content: userMessage });
  }

  return messages;
}

function createContextToolRunner(context) {
  return (name, args = {}) => {
    switch (name) {
      case "get_page_overview":
        return buildPageOverview(context);
      case "search_all_debug_context":
        return searchAllDebugContext(context, args);
      case "build_debug_evidence_bundle":
        return buildDebugEvidenceBundle(context, args);
      case "list_network_requests":
        return listNetworkRequests(context.networkRequests, args);
      case "get_network_request":
        return getNetworkRequest(context.networkRequests, args);
      case "search_network":
        return searchNetwork(context.networkRequests, args);
      case "search_console_logs":
        return searchConsoleLogs(context.consoleLogs, args);
      case "list_storage_keys":
        return listStorageKeys(context.localStorage, args);
      case "get_storage_value":
        return getStorageValue(context.localStorage, args);
      case "analyze_storage_updates":
        return analyzeStorageUpdates(context.localStorage, args);
      case "get_dom_outline":
        return buildDomOutline(context.domSnapshot);
      case "search_dom":
        return searchDom(context.domSnapshot, args);
      case "get_dom_chunk":
        return getDomChunk(context.domSnapshot, args);
      case "list_source_files":
        return listSourceFiles(context.sourceFiles, args);
      case "get_source_file":
        return getSourceFile(context.sourceFiles, args);
      case "search_source_code":
        return searchSourceCode(context.sourceFiles, args);
      case "find_related_source_for_network":
        return findRelatedSourceForNetwork(context.networkRequests, context.sourceFiles, args);
      default:
        return { error: `Unknown tool: ${name}` };
    }
  };
}

function buildPageOverview(context) {
  const errors = context.consoleLogs.filter((log) => log.level === "error").length;
  const warnings = context.consoleLogs.filter((log) => log.level === "warn").length;
  const failedRequests = context.networkRequests.filter((request) => Number(request.status) >= 400).length;

  return {
    pageURL: context.pageURL,
    counts: {
      networkRequests: context.networkRequests.length,
      failedRequests,
      consoleLogs: context.consoleLogs.length,
      consoleErrors: errors,
      consoleWarnings: warnings,
      localStorageKeys: Object.keys(context.localStorage).length,
      domCharacters: context.domSnapshot.length,
      sourceFiles: context.sourceFiles.length,
      sourceFilesAvailable: context.sourceFilesAvailable || context.sourceManifest.length || context.sourceFiles.length,
      sourceCharacters: context.sourceFiles.reduce((sum, file) => sum + file.content.length, 0),
    },
    focusedItem: summarizeFocusedItem(context.focusedItem),
    storageKeys: Object.keys(context.localStorage).slice(0, 80),
    recentNetworkRequests: summarizeRequests(context.networkRequests.slice(-10), context.networkRequests.length - 10),
    recentConsoleLogs: summarizeLogs(context.consoleLogs.slice(-10), context.consoleLogs.length - 10),
    sourceFiles: context.sourceFiles.slice(0, 20).map((file, index) => summarizeSourceFile(file, index)),
    sourceManifest: context.sourceFiles.length > 0 ? [] : context.sourceManifest.slice(0, 20),
    domOutline: buildDomOutline(context.domSnapshot, { compact: true }),
  };
}

function summarizeFocusedItem(item) {
  if (!item) return null;
  if (item.url || item.method || item.status) {
    return {
      type: "network",
      method: item.method || "",
      url: item.url || "",
      status: item.status || "",
      requestBodyPreview: truncate(item.requestBody, 500),
      responseBodyPreview: truncate(item.responseBody, 800),
    };
  }
  return item;
}

function searchAllDebugContext(context, args) {
  const query = String(args.query || "").trim();
  const limit = clampInt(args.limitPerSource, 1, 50, 10);
  if (!query) return { error: "query is required" };

  const storage = listStorageKeys(context.localStorage, { query, limit });
  const network = searchNetwork(context.networkRequests, { query, limit });
  const consoleLogs = searchConsoleLogs(context.consoleLogs, { query, limit });
  const dom = searchDom(context.domSnapshot, { query, limit });
  const source = searchSourceCode(context.sourceFiles, { query, limit });

  return {
    query,
    counts: {
      networkMatches: network.matches?.length || 0,
      consoleMatches: consoleLogs.logs?.length || 0,
      storageMatches: storage.entries?.length || 0,
      domMatches: dom.matches?.length || 0,
      sourceMatches: source.matches?.length || 0,
    },
    network,
    consoleLogs,
    storage,
    dom,
    source,
  };
}

function buildDebugEvidenceBundle(context, args) {
  const query = String(args.query || "").trim();
  if (!query) return { error: "query is required" };

  const includeRelatedSource = args.includeRelatedSource === true;
  const variants = buildSearchVariants(query);
  const terms = variants.length > 0 ? variants.slice(0, 6) : [query];
  const searches = terms.map((term) => searchAllDebugContext(context, { query: term, limitPerSource: 6 }));
  const failedRequests = listNetworkRequests(context.networkRequests, { statusMin: 400, limit: 10 });
  const recentErrors = searchConsoleLogs(context.consoleLogs, { levels: ["error", "warn"], limit: 15 });
  const storageUpdates = analyzeStorageUpdates(context.localStorage, { query, limit: 20 });
  const relatedSource = includeRelatedSource
    ? buildRelatedSourceCandidates(context, searches, failedRequests)
    : [];

  return {
    query,
    searchTerms: terms,
    overview: buildPageOverview(context),
    searches,
    failedRequests,
    recentErrors,
    storageUpdates,
    relatedSource,
    nextBestInspections: suggestNextInspections({ searches, failedRequests, storageUpdates, relatedSource }),
  };
}

function buildRelatedSourceCandidates(context, searches, failedRequests) {
  const indexes = new Set();

  for (const search of searches) {
    for (const match of search.network?.matches || []) {
      if (Number.isInteger(match.index)) indexes.add(match.index);
    }
  }

  for (const request of failedRequests.requests || []) {
    if (Number.isInteger(request.index)) indexes.add(request.index);
  }

  return Array.from(indexes).slice(0, 5).map((index) => (
    findRelatedSourceForNetwork(context.networkRequests, context.sourceFiles, { networkIndex: index, limit: 8 })
  ));
}

function suggestNextInspections({ searches, failedRequests, storageUpdates, relatedSource }) {
  const suggestions = [];
  const firstNetworkMatch = searches.flatMap((search) => search.network?.matches || [])[0];
  const firstSourceMatch = searches.flatMap((search) => search.source?.matches || [])[0];
  const firstStorageMatch = searches.flatMap((search) => search.storage?.entries || [])[0];

  if (firstNetworkMatch) suggestions.push(`Inspect network request index ${firstNetworkMatch.index}.`);
  if (!firstNetworkMatch && failedRequests.requests?.[0]) suggestions.push(`Inspect failed network request index ${failedRequests.requests[0].index}.`);
  if (firstSourceMatch) suggestions.push(`Read source file index ${firstSourceMatch.index} near offset ${firstSourceMatch.offset}.`);
  if (firstStorageMatch) suggestions.push(`Read localStorage key ${firstStorageMatch.key}.`);
  if (storageUpdates.likelyLastUpdated) suggestions.push(`Use timestamp candidate ${storageUpdates.likelyLastUpdated.path} from localStorage key ${storageUpdates.likelyLastUpdated.storageKey}.`);
  if (relatedSource.some((entry) => entry.matches?.length > 0)) suggestions.push("Compare related source matches against the matched network request payload/response.");

  return suggestions;
}

function listNetworkRequests(requests, args) {
  const limit = clampInt(args.limit, 1, 100, 30);
  const method = typeof args.method === "string" ? args.method.toUpperCase() : "";
  const urlContains = typeof args.urlContains === "string" ? args.urlContains.toLowerCase() : "";
  const statusMin = Number.isFinite(Number(args.statusMin)) ? Number(args.statusMin) : null;
  const statusMax = Number.isFinite(Number(args.statusMax)) ? Number(args.statusMax) : null;

  const filtered = requests
    .map((request, index) => ({ request, index }))
    .filter(({ request }) => !method || String(request.method || "").toUpperCase() === method)
    .filter(({ request }) => !urlContains || String(request.url || "").toLowerCase().includes(urlContains))
    .filter(({ request }) => statusMin === null || Number(request.status) >= statusMin)
    .filter(({ request }) => statusMax === null || Number(request.status) <= statusMax);

  const returned = filtered
    .slice(-limit)
    .reverse();

  return {
    totalMatches: filtered.length,
    requests: returned.map(({ request, index }) => summarizeRequest(request, index)),
  };
}

function getNetworkRequest(requests, args) {
  const index = Number(args.index);
  if (!Number.isInteger(index) || index < 0 || index >= requests.length) {
    return { error: `Invalid network request index ${args.index}.`, availableIndexes: [0, Math.max(0, requests.length - 1)] };
  }

  const request = requests[index];
  return {
    index,
    method: request.method,
    url: request.url,
    status: request.status,
    timestamp: request.timestamp,
    requestHeaders: request.requestHeaders || [],
    responseHeaders: request.responseHeaders || [],
    requestBody: truncate(request.requestBody, 6000),
    responseBody: truncate(request.responseBody, 10000),
  };
}

function searchNetwork(requests, args) {
  const query = String(args.query || "").toLowerCase();
  const limit = clampInt(args.limit, 1, 100, 20);
  if (!query) return { error: "query is required" };

  const matches = [];
  for (let index = 0; index < requests.length; index++) {
    const request = requests[index];
    const fields = {
      url: request.url,
      method: request.method,
      status: request.status,
      requestHeaders: JSON.stringify(request.requestHeaders || []),
      responseHeaders: JSON.stringify(request.responseHeaders || []),
      requestBody: request.requestBody,
      responseBody: request.responseBody,
    };

    for (const [field, value] of Object.entries(fields)) {
      const text = String(value ?? "");
      const foundAt = text.toLowerCase().indexOf(query);
      if (foundAt >= 0) {
        matches.push({
          ...summarizeRequest(request, index),
          matchedField: field,
          offset: foundAt,
          snippet: snippetAt(text, foundAt, query.length),
        });
        break;
      }
    }
    if (matches.length >= limit) break;
  }

  return { query: args.query, matches };
}

function searchConsoleLogs(logs, args) {
  const query = typeof args.query === "string" ? args.query.toLowerCase() : "";
  const levels = Array.isArray(args.levels) ? args.levels.map((level) => String(level).toLowerCase()) : [];
  const limit = clampInt(args.limit, 1, 100, 30);

  const filtered = logs
    .map((log, index) => ({ log, index }))
    .filter(({ log }) => levels.length === 0 || levels.includes(String(log.level || "log").toLowerCase()))
    .filter(({ log }) => {
      if (!query) return true;
      return formatConsoleArgs(log).toLowerCase().includes(query);
    });

  const matches = filtered
    .slice(-limit)
    .reverse()
    .map(({ log, index }) => ({
      index,
      level: log.level || "log",
      timestamp: log.timestamp,
      message: truncate(formatConsoleArgs(log), 2000),
    }));

  return { totalMatches: filtered.length, logs: matches };
}

function listStorageKeys(storage, args) {
  const query = typeof args.query === "string" ? args.query.toLowerCase() : "";
  const limit = clampInt(args.limit, 1, 200, 50);
  const filtered = Object.entries(storage)
    .filter(([key, value]) => {
      if (!query) return true;
      return key.toLowerCase().includes(query) || String(value ?? "").toLowerCase().includes(query);
    });

  const entries = filtered
    .slice(0, limit)
    .map(([key, value]) => ({
      key,
      valueLength: String(value ?? "").length,
      preview: truncate(value, 500),
    }));

  return { totalMatches: filtered.length, entries };
}

function getStorageValue(storage, args) {
  const key = String(args.key || "");
  if (!Object.prototype.hasOwnProperty.call(storage, key)) {
    return { error: `localStorage key not found: ${key}`, availableKeys: Object.keys(storage).slice(0, 100) };
  }

  const value = String(storage[key] ?? "");
  return {
    key,
    valueLength: value.length,
    value: truncate(value, 10000),
    parsedJson: tryParseJson(value),
  };
}

function analyzeStorageUpdates(storage, args) {
  const rawQuery = String(args.query || "").trim();
  const queryVariants = buildSearchVariants(rawQuery);
  const limit = clampInt(args.limit, 1, 100, 20);
  const allEntries = Object.entries(storage);
  const matchingEntries = allEntries
    .filter(([key, value]) => {
      if (queryVariants.length === 0) return true;
      const haystack = `${key}\n${String(value ?? "")}`.toLowerCase();
      return queryVariants.some((query) => haystack.includes(query));
    })
    .slice(0, limit);

  const entries = matchingEntries.map(([key, value]) => {
    const text = String(value ?? "");
    return {
      key,
      valueLength: text.length,
      preview: truncate(text, 800),
      timestampCandidates: findTimestampCandidates(text, key),
    };
  });

  const allCandidates = entries
    .flatMap((entry) => entry.timestampCandidates.map((candidate) => ({
      storageKey: entry.key,
      ...candidate,
    })))
    .sort((a, b) => (b.confidence - a.confidence) || ((b.epochMs || 0) - (a.epochMs || 0)));

  return {
    query: rawQuery,
    queryVariants,
    totalStorageKeys: allEntries.length,
    totalMatchingEntries: matchingEntries.length,
    entries,
    likelyLastUpdated: allCandidates[0] || null,
    timestampCandidates: allCandidates.slice(0, 20),
  };
}

function buildDomOutline(domSnapshot, options = {}) {
  if (!domSnapshot) return { title: "", forms: [], inputs: [], buttons: [], links: [], scripts: [], meta: [] };

  const compact = Boolean(options.compact);
  return {
    title: htmlText(firstMatch(domSnapshot, /<title[^>]*>([\s\S]*?)<\/title>/i)),
    forms: collectTags(domSnapshot, "form", compact ? 5 : 20).map(({ attrs }) => pickAttrs(attrs, ["id", "class", "name", "action", "method"])),
    inputs: collectTags(domSnapshot, "input", compact ? 12 : 60).map(({ attrs }) => pickAttrs(attrs, ["id", "class", "name", "type", "placeholder", "aria-label"])),
    buttons: collectPairedTags(domSnapshot, "button", compact ? 12 : 60).map(({ attrs, text }) => ({
      ...pickAttrs(attrs, ["id", "class", "type", "aria-label"]),
      text: truncate(htmlText(text), 120),
    })),
    links: collectPairedTags(domSnapshot, "a", compact ? 12 : 80).map(({ attrs, text }) => ({
      ...pickAttrs(attrs, ["id", "class", "href", "aria-label"]),
      text: truncate(htmlText(text), 120),
    })),
    scripts: collectTags(domSnapshot, "script", compact ? 8 : 40).map(({ attrs }) => pickAttrs(attrs, ["id", "src", "type"])),
    meta: collectTags(domSnapshot, "meta", compact ? 8 : 40).map(({ attrs }) => pickAttrs(attrs, ["name", "property", "content"])),
  };
}

function searchDom(domSnapshot, args) {
  const query = String(args.query || "");
  const limit = clampInt(args.limit, 1, 100, 20);
  if (!query) return { error: "query is required" };

  return {
    query,
    domCharacters: domSnapshot.length,
    matches: searchText(domSnapshot, query, limit, 220),
  };
}

function getDomChunk(domSnapshot, args) {
  const offset = clampInt(args.offset, 0, Math.max(0, domSnapshot.length), 0);
  const length = clampInt(args.length, 1, 10000, 4000);
  return {
    offset,
    length,
    domCharacters: domSnapshot.length,
    chunk: domSnapshot.slice(offset, offset + length),
  };
}

function listSourceFiles(sourceFiles, args) {
  const query = typeof args.query === "string" ? args.query.toLowerCase() : "";
  const type = typeof args.type === "string" ? args.type.toLowerCase() : "";
  const limit = clampInt(args.limit, 1, 200, 50);

  const filtered = sourceFiles
    .map((file, index) => ({ file, index }))
    .filter(({ file }) => !query || file.url.toLowerCase().includes(query) || file.type.toLowerCase().includes(query))
    .filter(({ file }) => !type || file.type.toLowerCase() === type || inferSourceType(file.url).toLowerCase() === type);

  return {
    totalMatches: filtered.length,
    files: filtered.slice(0, limit).map(({ file, index }) => summarizeSourceFile(file, index)),
  };
}

function getSourceFile(sourceFiles, args) {
  const index = Number(args.index);
  if (!Number.isInteger(index) || index < 0 || index >= sourceFiles.length) {
    return { error: `Invalid source file index ${args.index}.`, availableIndexes: [0, Math.max(0, sourceFiles.length - 1)] };
  }

  const file = sourceFiles[index];
  const offset = clampInt(args.offset, 0, Math.max(0, file.content.length), 0);
  const length = clampInt(args.length, 1, 20000, 8000);
  const location = lineColumnAt(file.content, offset);

  return {
    ...summarizeSourceFile(file, index),
    offset,
    line: location.line,
    column: location.column,
    parsedSourceMap: parseSourceMapSummary(file),
    chunk: file.content.slice(offset, offset + length),
  };
}

function searchSourceCode(sourceFiles, args) {
  const query = String(args.query || "");
  const fileUrlContains = typeof args.fileUrlContains === "string" ? args.fileUrlContains.toLowerCase() : "";
  const limit = clampInt(args.limit, 1, 100, 30);
  if (!query) return { error: "query is required" };

  const matches = [];
  for (let index = 0; index < sourceFiles.length; index++) {
    const file = sourceFiles[index];
    if (fileUrlContains && !file.url.toLowerCase().includes(fileUrlContains)) continue;

    if (file.url.toLowerCase().includes(query.toLowerCase())) {
      matches.push({
        ...summarizeSourceFile(file, index),
        matchedField: "url",
        offset: 0,
        line: 1,
        column: 1,
        snippet: file.url,
      });
    }

    for (const match of searchText(file.content, query, limit - matches.length, 220)) {
      const location = lineColumnAt(file.content, match.offset);
      matches.push({
        ...summarizeSourceFile(file, index),
        matchedField: "content",
        offset: match.offset,
        line: location.line,
        column: location.column,
        snippet: match.snippet,
      });
      if (matches.length >= limit) break;
    }

    if (matches.length >= limit) break;
  }

  return { query, totalMatches: matches.length, matches };
}

function findRelatedSourceForNetwork(requests, sourceFiles, args) {
  const networkIndex = Number(args.networkIndex);
  if (!Number.isInteger(networkIndex) || networkIndex < 0 || networkIndex >= requests.length) {
    return { error: `Invalid network request index ${args.networkIndex}.`, availableIndexes: [0, Math.max(0, requests.length - 1)] };
  }

  const request = requests[networkIndex];
  const limit = clampInt(args.limit, 1, 100, 30);
  const terms = deriveNetworkSourceTerms(request);
  const matches = [];
  const seen = new Set();

  for (const term of terms) {
    const result = searchSourceCode(sourceFiles, { query: term, limit });
    for (const match of result.matches || []) {
      const key = `${match.index}:${match.offset}:${term}`;
      if (seen.has(key)) continue;
      seen.add(key);
      matches.push({ ...match, searchTerm: term });
      if (matches.length >= limit) {
        return {
          networkRequest: summarizeRequest(request, networkIndex),
          searchTerms: terms,
          matches,
        };
      }
    }
  }

  return {
    networkRequest: summarizeRequest(request, networkIndex),
    searchTerms: terms,
    matches,
  };
}

function runTool(toolRunner, name, args) {
  try {
    return toolRunner(name, args);
  } catch (err) {
    return { error: err?.message || String(err) };
  }
}

function toOpenAITools() {
  return AGENT_TOOLS.map((tool) => ({
    type: "function",
    function: {
      name: tool.name,
      description: tool.description,
      parameters: tool.input_schema,
    },
  }));
}

function toAnthropicTools() {
  return AGENT_TOOLS.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema,
  }));
}

function getOpenAIInstructionRole(model) {
  return /^(gpt-5|o\d|o-series)/.test(model || "") ? "developer" : "system";
}

function extractAnthropicText(content) {
  return (Array.isArray(content) ? content : [])
    .filter((block) => block.type === "text")
    .map((block) => block.text || "")
    .join("\n")
    .trim();
}

function extractOpenAIText(message) {
  const content = message?.content;
  if (typeof content === "string") return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === "string") return part;
        if (typeof part?.text === "string") return part.text;
        if (typeof part?.content === "string") return part.content;
        return "";
      })
      .join("\n")
      .trim();
  }
  return "";
}

function ensureAnswer(answer, userMessage) {
  const text = String(answer || "").trim();
  return text || buildEmptyAnswer(userMessage);
}

function buildEmptyAnswer(userMessage) {
  const mentionsStorage = /local\s*storage|localstorage|storage|split/i.test(userMessage || "");
  if (mentionsStorage) {
    return "I could not determine that from the captured localStorage data. Please open the `Storage` tab and confirm whether keys containing `split`, `splitio`, or `SPLITIO` are present, then ask again with the exact key if you see one.";
  }
  return "I could not determine that from the captured DevTools context. Please provide a more specific target, or reload the page with DevTools open so I can inspect fresh network, console, storage, DOM, and source data.";
}

function parseToolArgs(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

function stringifyToolResult(result) {
  return truncate(JSON.stringify(result, null, 2), MAX_TOOL_RESULT_CHARS);
}

function summarizeRequests(requests, offset = 0) {
  return requests.map((request, i) => summarizeRequest(request, Math.max(0, offset) + i));
}

function summarizeRequest(request, index) {
  return {
    index,
    method: request.method || "",
    url: request.url || "",
    status: request.status || "",
    timestamp: request.timestamp || null,
    requestBodyLength: String(request.requestBody ?? "").length,
    responseBodyLength: String(request.responseBody ?? "").length,
  };
}

function summarizeSourceFile(file, index) {
  return {
    index,
    url: file.url,
    type: file.type || inferSourceType(file.url),
    contentLength: file.contentLength || file.content.length,
    capturedLength: file.content.length,
    truncated: file.truncated,
    sourceMap: file.sourceMap || null,
  };
}

function summarizeLogs(logs, offset = 0) {
  return logs.map((log, i) => ({
    index: Math.max(0, offset) + i,
    level: log.level || "log",
    timestamp: log.timestamp || null,
    message: truncate(formatConsoleArgs(log), 400),
  }));
}

function formatConsoleArgs(log) {
  return (Array.isArray(log.args) ? log.args : [log.args])
    .filter((arg) => arg !== undefined && arg !== null)
    .map((arg) => typeof arg === "string" ? arg : JSON.stringify(arg))
    .join(" ");
}

function searchText(text, query, limit, radius) {
  const lowerText = String(text || "").toLowerCase();
  const lowerQuery = String(query || "").toLowerCase();
  const matches = [];
  let fromIndex = 0;

  while (matches.length < limit) {
    const offset = lowerText.indexOf(lowerQuery, fromIndex);
    if (offset === -1) break;
    matches.push({
      offset,
      snippet: snippetAt(text, offset, lowerQuery.length, radius),
    });
    fromIndex = offset + Math.max(1, lowerQuery.length);
  }

  return matches;
}

function buildSearchVariants(query) {
  const normalized = String(query || "").toLowerCase().trim();
  if (!normalized) return [];

  const variants = new Set([normalized]);
  normalized.split(/[^a-z0-9]+/).filter(Boolean).forEach((part) => variants.add(part));

  if (normalized.includes("split")) {
    variants.add("split");
    variants.add("splitio");
    variants.add("split.io");
    variants.add("split_io");
    variants.add("split-io");
  }

  return Array.from(variants).filter((part) => part.length >= 3);
}

function findTimestampCandidates(text, storageKey) {
  const candidates = [];
  const parsed = tryParseJson(text);

  if (parsed && typeof parsed === "object") {
    collectTimestampCandidates(parsed, "", candidates);
  }

  collectRawTimestampCandidates(text, candidates);

  return dedupeTimestampCandidates(candidates)
    .map((candidate) => ({
      ...candidate,
      storageKeyHint: storageKey,
    }))
    .slice(0, 20);
}

function collectTimestampCandidates(value, path, candidates) {
  if (!value || typeof value !== "object") return;

  if (Array.isArray(value)) {
    value.slice(0, 20).forEach((item, index) => {
      collectTimestampCandidates(item, `${path}[${index}]`, candidates);
    });
    return;
  }

  for (const [key, nested] of Object.entries(value).slice(0, 200)) {
    const nextPath = path ? `${path}.${key}` : key;
    const parsed = parseTimestampValue(nested, nextPath);
    if (parsed) candidates.push(parsed);
    collectTimestampCandidates(nested, nextPath, candidates);
  }
}

function collectRawTimestampCandidates(text, candidates) {
  const source = String(text || "");

  const isoRegex = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:?\d{2})?\b/g;
  for (const match of source.matchAll(isoRegex)) {
    const parsed = parseTimestampValue(match[0], "rawText");
    if (parsed) candidates.push({ ...parsed, offset: match.index });
  }

  const numberRegex = /\b\d{10,13}\b/g;
  for (const match of source.matchAll(numberRegex)) {
    const parsed = parseTimestampValue(match[0], "rawText");
    if (parsed) candidates.push({ ...parsed, offset: match.index, confidence: Math.max(1, parsed.confidence - 1) });
  }
}

function parseTimestampValue(value, path) {
  const keyHint = String(path || "");
  const hasTimestampKey = /(updated|update|last|time|timestamp|till|since|sync|refresh|fetched|expires|expiration)/i.test(keyHint);
  let epochMs = null;
  let kind = "";

  if (typeof value === "number" && Number.isFinite(value)) {
    const parsed = parseEpochNumber(value);
    if (parsed) {
      epochMs = parsed.epochMs;
      kind = parsed.kind;
    }
  } else if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^\d{10,13}$/.test(trimmed)) {
      const parsed = parseEpochNumber(Number(trimmed));
      if (parsed) {
        epochMs = parsed.epochMs;
        kind = parsed.kind;
      }
    } else if (hasTimestampKey || /\d{4}-\d{2}-\d{2}T/.test(trimmed)) {
      const parsedDate = Date.parse(trimmed);
      if (Number.isFinite(parsedDate)) {
        epochMs = parsedDate;
        kind = "date-string";
      }
    }
  }

  if (!epochMs || !isReasonableTimestamp(epochMs)) return null;

  return {
    path: keyHint,
    rawValue: String(value),
    epochMs,
    iso: new Date(epochMs).toISOString(),
    kind,
    confidence: hasTimestampKey ? 3 : 1,
  };
}

function parseEpochNumber(number) {
  if (number >= 1000000000000 && number <= 4102444800000) {
    return { epochMs: number, kind: "epoch-ms" };
  }
  if (number >= 1000000000 && number <= 4102444800) {
    return { epochMs: number * 1000, kind: "epoch-seconds" };
  }
  return null;
}

function isReasonableTimestamp(epochMs) {
  const min = Date.UTC(2000, 0, 1);
  const max = Date.UTC(2100, 0, 1);
  return epochMs >= min && epochMs <= max;
}

function dedupeTimestampCandidates(candidates) {
  const seen = new Set();
  return candidates.filter((candidate) => {
    const key = `${candidate.path}:${candidate.epochMs}:${candidate.rawValue}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function deriveNetworkSourceTerms(request) {
  const terms = new Set();
  const url = String(request.url || "");

  try {
    const parsed = new URL(url);
    addTerm(terms, parsed.pathname);
    const pathParts = parsed.pathname.split("/").filter(Boolean);
    for (const part of pathParts) addTerm(terms, part);
    if (pathParts.length > 1) addTerm(terms, `/${pathParts.slice(-2).join("/")}`);
    for (const [key, value] of parsed.searchParams.entries()) {
      addTerm(terms, key);
      addTerm(terms, value);
    }
  } catch {
    addTerm(terms, url);
  }

  addJsonTerms(terms, request.requestBody);
  addJsonTerms(terms, request.responseBody);
  return Array.from(terms).slice(0, 20);
}

function addJsonTerms(terms, value) {
  if (!value) return;
  const parsed = tryParseJson(String(value));
  if (!parsed || typeof parsed !== "object") return;
  collectJsonKeys(parsed, terms, 0);
}

function collectJsonKeys(value, terms, depth) {
  if (depth > 2 || !value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    value.slice(0, 5).forEach((item) => collectJsonKeys(item, terms, depth + 1));
    return;
  }
  Object.entries(value).slice(0, 30).forEach(([key, nested]) => {
    addTerm(terms, key);
    if (typeof nested === "string" || typeof nested === "number") addTerm(terms, String(nested));
    collectJsonKeys(nested, terms, depth + 1);
  });
}

function addTerm(terms, value) {
  const term = String(value || "").trim();
  if (term.length >= 3 && term.length <= 160) terms.add(term);
}

function lineColumnAt(text, offset) {
  const prefix = String(text || "").slice(0, Math.max(0, offset));
  const lines = prefix.split("\n");
  return {
    line: lines.length,
    column: lines[lines.length - 1].length + 1,
  };
}

function inferSourceType(url) {
  const lower = String(url || "").toLowerCase();
  if (lower.endsWith(".map")) return "map";
  if (/\.(mjs|cjs|js|jsx|ts|tsx)(\?|#|$)/.test(lower)) return "script";
  if (/\.css(\?|#|$)/.test(lower)) return "stylesheet";
  if (/\.(html|htm)(\?|#|$)/.test(lower)) return "document";
  return "source";
}

function findSourceMapForFile(file, files, currentIndex) {
  if (inferSourceType(file.url) === "map") return null;

  const explicitUrl = extractSourceMapUrl(file);
  const candidateUrls = [
    explicitUrl,
    `${file.url}.map`,
  ].filter(Boolean);

  for (const candidateUrl of candidateUrls) {
    const index = files.findIndex((candidate) => candidate.url === candidateUrl);
    if (index >= 0 && index !== currentIndex) {
      return {
        url: files[index].url,
        index,
        from: explicitUrl === candidateUrl ? "sourceMappingURL" : "url-convention",
      };
    }
  }

  return explicitUrl ? { url: explicitUrl, index: null, from: "sourceMappingURL" } : null;
}

function extractSourceMapUrl(file) {
  const content = String(file.content || "");
  const matches = Array.from(content.matchAll(/[#@]\s*sourceMappingURL=([^\s*]+)/g));
  const last = matches[matches.length - 1];
  if (!last) return null;

  try {
    return new URL(last[1], file.url).href;
  } catch {
    return last[1];
  }
}

function parseSourceMapSummary(file) {
  if (inferSourceType(file.url) !== "map") return null;
  const parsed = tryParseJson(file.content);
  if (!parsed || typeof parsed !== "object") return null;

  return {
    version: parsed.version || null,
    file: parsed.file || null,
    sourceRoot: parsed.sourceRoot || "",
    sourcesCount: Array.isArray(parsed.sources) ? parsed.sources.length : 0,
    sourcesPreview: Array.isArray(parsed.sources) ? parsed.sources.slice(0, 30) : [],
    namesCount: Array.isArray(parsed.names) ? parsed.names.length : 0,
  };
}

function snippetAt(text, offset, matchLength, radius = 180) {
  const source = String(text || "");
  const start = Math.max(0, offset - radius);
  const end = Math.min(source.length, offset + matchLength + radius);
  return `${start > 0 ? "..." : ""}${source.slice(start, end)}${end < source.length ? "..." : ""}`;
}

function collectTags(html, tagName, limit) {
  const regex = new RegExp(`<${tagName}\\b[^>]*>`, "gi");
  const tags = [];
  let match;
  while ((match = regex.exec(html)) && tags.length < limit) {
    tags.push({ attrs: parseAttrs(match[0]) });
  }
  return tags;
}

function collectPairedTags(html, tagName, limit) {
  const regex = new RegExp(`<${tagName}\\b([^>]*)>([\\s\\S]*?)<\\/${tagName}>`, "gi");
  const tags = [];
  let match;
  while ((match = regex.exec(html)) && tags.length < limit) {
    tags.push({ attrs: parseAttrs(`<${tagName}${match[1]}>`), text: match[2] || "" });
  }
  return tags;
}

function parseAttrs(tag) {
  const attrs = {};
  const attrSource = String(tag || "").replace(/^<\s*\/?\s*[\w:-]+/, "").replace(/\/?>$/, "");
  const attrRegex = /([\w:-]+)(?:\s*=\s*("([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g;
  let match;
  while ((match = attrRegex.exec(attrSource))) {
    attrs[match[1]] = match[3] ?? match[4] ?? match[5] ?? true;
  }
  return attrs;
}

function pickAttrs(attrs, names) {
  const picked = {};
  for (const name of names) {
    if (attrs[name] !== undefined) picked[name] = truncate(String(attrs[name]), 240);
  }
  return picked;
}

function firstMatch(text, regex) {
  const match = String(text || "").match(regex);
  return match?.[1] || "";
}

function htmlText(value) {
  return String(value || "")
    .replace(/<[^>]*>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, "\"")
    .replace(/&#039;/g, "'")
    .replace(/\s+/g, " ")
    .trim();
}

function tryParseJson(value) {
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function clampInt(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(number)));
}

function truncate(str, maxLen) {
  if (!str) return "";
  const s = typeof str === "string" ? str : JSON.stringify(str);
  if (s.length <= maxLen) return s;
  return s.slice(0, maxLen) + `\n...[truncated ${s.length - maxLen} chars]`;
}
