// popup.js — minimal settings popup (Anthropic + OpenAI keys)

const apiKeyInput    = document.getElementById("apiKey");
const openaiKeyInput = document.getElementById("openaiKey");
const saveBtn        = document.getElementById("save");
const statusEl       = document.getElementById("status");

chrome.storage.local.get(["apiKey", "openaiKey"], (data) => {
  if (data.apiKey)    apiKeyInput.value    = data.apiKey;
  if (data.openaiKey) openaiKeyInput.value = data.openaiKey;
});

saveBtn.addEventListener("click", () => {
  const key  = apiKeyInput.value.trim();
  const okey = openaiKeyInput.value.trim();
  chrome.storage.local.set({ apiKey: key, openaiKey: okey }, () => {
    statusEl.textContent = "Saved.";
    setTimeout(() => { statusEl.textContent = ""; }, 1500);
  });
});

[apiKeyInput, openaiKeyInput].forEach(el => {
  el.addEventListener("keydown", (e) => {
    if (e.key === "Enter") saveBtn.click();
  });
});
