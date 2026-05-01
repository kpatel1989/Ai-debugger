// devtools.js — runs in the DevTools context
// Creates the panel and collects all page context silently

const networkRequests = [];
const consoleLogs = [];
const MAX_SOURCE_FILES = 120;
const MAX_SOURCE_FILE_CHARS = 300000;
const MAX_TOTAL_SOURCE_CHARS = 2000000;

// ── Network capture ──────────────────────────────────────────────────────────
chrome.devtools.network.onRequestFinished.addListener((request) => {
  request.getContent((body) => {
    networkRequests.push({
      url: request.request.url,
      method: request.request.method,
      status: request.response.status,
      requestHeaders: request.request.headers,
      requestBody: request.request.postData?.text ?? null,
      responseBody: body,
      responseHeaders: request.response.headers,
      timestamp: Date.now(),
    });

    // Keep last 200 requests to avoid memory bloat
    if (networkRequests.length > 200) networkRequests.shift();

    // Notify panel if open. Guard against extension-context-invalidated
    // (happens when extension is reloaded while DevTools is still attached).
    safeSendMessage({
      type: "NETWORK_UPDATE",
      count: networkRequests.length,
    });
  });
});

function safeSendMessage(msg) {
  try {
    if (!chrome.runtime?.id) return; // context invalidated
    const p = chrome.runtime.sendMessage(msg);
    if (p && typeof p.catch === "function") p.catch(() => {});
  } catch (_) {
    // swallow — extension context torn down
  }
}

// ── Console capture (injected into page via eval) ────────────────────────────
// We inject a script at DevTools open time to intercept console methods.
// Using chrome.devtools.inspectedWindow.eval keeps it in page scope.
chrome.devtools.inspectedWindow.eval(`
  (function() {
    if (window.__devmindInjected) return;
    window.__devmindInjected = true;
    window.__devmindLogs = [];

    const _methods = ['log', 'warn', 'error', 'info', 'debug'];
    _methods.forEach(method => {
      const original = console[method].bind(console);
      console[method] = function(...args) {
        window.__devmindLogs.push({
          level: method,
          args: args.map(a => {
            try { return JSON.stringify(a); } catch { return String(a); }
          }),
          timestamp: Date.now(),
        });
        if (window.__devmindLogs.length > 500) window.__devmindLogs.shift();
        original(...args);
      };
    });
  })();
`);

// ── Create the DevTools panel ─────────────────────────────────────────────────
chrome.devtools.panels.create(
  "DevMind",
  "icons/icon16.png",
  "panel.html",
  (panel) => {
    panel.onShown.addListener((panelWindow) => {
      // Expose collected context to the panel
      panelWindow.__devmindContext = {
        getNetworkRequests: () => networkRequests,
        getConsoleLogs: () => {
          // Pull latest logs from the page
          return new Promise((resolve) => {
            chrome.devtools.inspectedWindow.eval(
              "JSON.stringify(window.__devmindLogs || [])",
              (result) => resolve(JSON.parse(result || "[]"))
            );
          });
        },
        getDOMSnapshot: () => {
          return new Promise((resolve) => {
            chrome.devtools.inspectedWindow.eval(
              "document.documentElement.outerHTML",
              (result) => resolve(result || "")
            );
          });
        },
        getLocalStorage: () => {
          return new Promise((resolve) => {
            chrome.devtools.inspectedWindow.eval(
              "JSON.stringify(Object.fromEntries(Object.entries(localStorage)))",
              (result) => resolve(JSON.parse(result || "{}"))
            );
          });
        },
        getPageURL: () => {
          return new Promise((resolve) => {
            chrome.devtools.inspectedWindow.eval(
              "window.location.href",
              (result) => resolve(result || "")
            );
          });
        },
        getSourceFiles: () => {
          return new Promise((resolve) => {
            chrome.devtools.inspectedWindow.getResources((resources) => {
              const candidates = resources
                .filter(isTextSourceResource)
                .slice(0, MAX_SOURCE_FILES);
              const files = [];
              let totalChars = 0;

              if (candidates.length === 0) {
                resolve(files);
                return;
              }

              let pending = candidates.length;
              candidates.forEach((resource) => {
                resource.getContent((content, encoding) => {
                  try {
                    const text = typeof content === "string" ? content : "";
                    const remaining = Math.max(0, MAX_TOTAL_SOURCE_CHARS - totalChars);
                    const maxChars = Math.min(MAX_SOURCE_FILE_CHARS, remaining);
                    const captured = text.slice(0, maxChars);
                    totalChars += captured.length;

                    files.push({
                      url: resource.url,
                      type: resource.type,
                      encoding: encoding || "",
                      content: captured,
                      contentLength: text.length,
                      truncated: captured.length < text.length,
                    });
                  } finally {
                    pending -= 1;
                    if (pending === 0) resolve(files);
                  }
                });
              });
            });
          });
        },
        getSourceManifest: () => {
          return new Promise((resolve) => {
            chrome.devtools.inspectedWindow.getResources((resources) => {
              resolve(resources
                .filter(isTextSourceResource)
                .slice(0, MAX_SOURCE_FILES)
                .map((resource) => ({
                  url: resource.url,
                  type: resource.type,
                })));
            });
          });
        },
        openSourceResource: (url, lineNumber = 1) => {
          return new Promise((resolve) => {
            const zeroBasedLine = Math.max(0, Number(lineNumber || 1) - 1);
            chrome.devtools.panels.openResource(url, zeroBasedLine, (result) => {
              resolve(result || null);
            });
          });
        },
        evalInPage: (code) => {
          return new Promise((resolve, reject) => {
            chrome.devtools.inspectedWindow.eval(code, (result, error) => {
              if (error) reject(error);
              else resolve(result);
            });
          });
        },
      };
    });
  }
);

function isTextSourceResource(resource) {
  const type = String(resource.type || "").toLowerCase();
  const url = String(resource.url || "").toLowerCase();
  if (["document", "script", "stylesheet"].includes(type)) return true;
  return /\.(js|mjs|cjs|ts|tsx|jsx|css|html|map)(\?|#|$)/.test(url);
}
