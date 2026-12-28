const MENU_ID = "save-to-google-docs";
const SELECTION_TIMEOUT_MS = 400;
// The toolbar and shortcut have no menu text to fall back to.
const SELECTION_WAIT_MS = 10 * 1000;
const PENDING_TTL_MS = 2 * 60 * 1000;
const STORAGE_KEY_PREFIX = "pendingDoc:";
const MAX_TITLE_CHARS = 250;
const MAX_TITLE_SCAN_CHARS = 2048;

// Matches Google Docs editor URLs (single-account, multi-account /u/N/, and
// legacy Workspace /a/<domain>/), while excluding /document/create and auth pages.
const DOC_EDITOR_URL_RE =
  /^https:\/\/docs\.google\.com\/(?:a\/[^/?#]+\/)?document\/(?:u\/\d+\/)?d\/[^/?#]+/;

const BAZQUX_URL_RE = /^https?:\/\/(?:[\w-]+\.)*bazqux\.com(?=[:/]|$)/i;

const NON_SCRIPTABLE_PREFIXES = [
  "chrome://",
  "chrome-extension://",
  "edge://",
  "brave://",
  "vivaldi://",
  "opera://",
  "devtools://",
  "view-source:",
];

// Map<tabId, { text: string, expiresAt: number, timerId: number }>
const pendingTabs = new Map();
// Prevents concurrent onUpdated events from double-injecting during async reads.
const inFlightTabs = new Set();
// Tracks whether chrome.storage.session may hold entries from before a SW restart.
let sessionMightHaveOtherKeys = true;
let knownEmptySession = false;
let sweptSession = false;

function ensureContextMenu() {
  // Static content scripts only run on navigation. Cover open tabs on update.
  chrome.tabs.query({ url: "https://bazqux.com/*" }).then((tabs) => {
    for (const tab of tabs) {
      if (tab.discarded || typeof tab.id !== "number") continue;
      chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["bazqux.js"],
      }).catch(() => {});
    }
  }).catch(() => {});

  chrome.contextMenus.removeAll(() => {
    void chrome.runtime.lastError;
    chrome.contextMenus.create(
      {
        id: MENU_ID,
        title: "Save to Google Docs",
        contexts: ["selection"],
      },
      () => {
        void chrome.runtime.lastError;
      }
    );
  });
}

chrome.runtime.onInstalled.addListener(ensureContextMenu);
chrome.runtime.onStartup.addListener(() => {
  sessionMightHaveOtherKeys = false;
  knownEmptySession = pendingTabs.size === 0;
});

function hasSessionStorage() {
  return Boolean(chrome.storage && chrome.storage.session);
}

function storageKey(tabId) {
  return STORAGE_KEY_PREFIX + tabId;
}

function removeSessionEntry(tabId) {
  if (!hasSessionStorage()) return;
  try {
    chrome.storage.session.remove(storageKey(tabId)).catch(() => {});
  } catch (_) {
    // Ignore storage cleanup errors.
  }
}

// Expiry timers die with the service worker, so a later save removes leftovers.
async function sweepExpiredSessionEntries() {
  sweptSession = true;
  try {
    const stored = await chrome.storage.session.get(null);
    const now = Date.now();
    const expired = Object.keys(stored).filter(
      (key) => key.startsWith(STORAGE_KEY_PREFIX) && stored[key].expiresAt < now
    );
    if (expired.length) await chrome.storage.session.remove(expired);
  } catch (_) {
    // Ignore storage cleanup errors.
  }
}

function updateEmptySessionFlag() {
  if (pendingTabs.size === 0 && !sessionMightHaveOtherKeys) {
    knownEmptySession = true;
  }
}

function clearPending(tabId) {
  const entry = pendingTabs.get(tabId);
  if (entry) {
    clearTimeout(entry.timerId);
    pendingTabs.delete(tabId);
    removeSessionEntry(tabId);
    updateEmptySessionFlag();
  } else if (!knownEmptySession) {
    removeSessionEntry(tabId);
  }
}

function savePending(tabId, text) {
  const existing = pendingTabs.get(tabId);
  if (existing) {
    clearTimeout(existing.timerId);
    pendingTabs.delete(tabId);
  }

  const expiresAt = Date.now() + PENDING_TTL_MS;
  const timerId = setTimeout(() => {
    clearPending(tabId);
  }, PENDING_TTL_MS);

  pendingTabs.set(tabId, { text, expiresAt, timerId });
  knownEmptySession = false;

  if (hasSessionStorage()) {
    if (!sweptSession && sessionMightHaveOtherKeys) sweepExpiredSessionEntries();
    try {
      chrome.storage.session
        .set({ [storageKey(tabId)]: { text, expiresAt } })
        .catch(() => {});
    } catch (_) {
      // Quota exceeded or unavailable; in-memory Map still serves the tab.
    }
  }
}

async function consumePending(tabId) {
  const mem = pendingTabs.get(tabId);
  if (mem) {
    clearTimeout(mem.timerId);
    pendingTabs.delete(tabId);
    removeSessionEntry(tabId);
    updateEmptySessionFlag();
    return Date.now() <= mem.expiresAt ? mem.text : null;
  }

  if (knownEmptySession || !hasSessionStorage()) return null;

  const key = storageKey(tabId);
  try {
    const stored = await chrome.storage.session.get(key);
    const entry = stored && stored[key];
    if (!entry) return null;
    removeSessionEntry(tabId);
    return Date.now() <= entry.expiresAt ? entry.text : null;
  } catch (_) {
    return null;
  }
}

function withTimeout(promise, ms) {
  // An unavailable or late selection uses the same fallback as an empty one.
  return new Promise(resolve => {
    const timerId = setTimeout(resolve, ms);
    function finish(results) {
      clearTimeout(timerId);
      resolve(results);
    }
    promise.then(finish, () => finish());
  });
}

function isScriptableUrl(url) {
  if (typeof url !== "string" || !url) return true;
  if (url.startsWith("https://")) {
    return (
      !url.startsWith("https://chrome.google.com/webstore") &&
      !url.startsWith("https://chromewebstore.google.com")
    );
  }
  for (let i = 0; i < NON_SCRIPTABLE_PREFIXES.length; i++) {
    if (url.startsWith(NON_SCRIPTABLE_PREFIXES[i])) return false;
  }
  return true;
}

function isGoogleDocEditorUrl(url) {
  return typeof url === "string" && DOC_EDITOR_URL_RE.test(url);
}

function buildTitle(text) {
  const cleaned = text
    .trimStart()
    .slice(0, MAX_TITLE_SCAN_CHARS)
    .replace(/\s+/g, " ")
    .trim();
  if (!cleaned) return "";
  if (cleaned.length <= MAX_TITLE_CHARS) return cleaned;
  let end = MAX_TITLE_CHARS;
  const code = cleaned.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    end -= 1;
  }
  return cleaned.slice(0, end);
}

function safeEncodeURIComponent(str) {
  try {
    return encodeURIComponent(str);
  } catch (_) {
    // Strip any lone UTF-16 surrogates from malformed page text.
    return encodeURIComponent(
      str.replace(
        /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
        ""
      )
    );
  }
}

// Runs in the clicked frame of the source page to preserve newlines
// (info.selectionText collapses newlines into spaces).
function getSelectedText() {
  const active = document.activeElement;
  if (active && active.tagName === "INPUT" && active.type === "password") return "";
  if (
    active &&
    (active.tagName === "TEXTAREA" ||
      (active.tagName === "INPUT" &&
        typeof active.selectionStart === "number" &&
        typeof active.selectionEnd === "number"))
  ) {
    const value = active.value;
    if (typeof value === "string") {
      const selected = value.slice(active.selectionStart, active.selectionEnd);
      if (selected) return selected;
    }
  }
  const sel = window.getSelection();
  return sel ? sel.toString() : "";
}

// Runs in the new Google Docs tab (MAIN world). Waits for the editor's hidden
// text-event iframe to become editable, then dispatches a synthetic paste
// event without touching the OS clipboard.
function insertTextIntoDoc(text) {
  function tryPaste() {
    try {
      const iframe = document.querySelector("iframe.docs-texteventtarget-iframe");
      const win = iframe && iframe.contentWindow;
      const doc = iframe && (iframe.contentDocument || (win && win.document));
      // A newly created about:blank iframe already has a "complete" body.
      const target = doc && (doc.querySelector(
        '[contenteditable="true" i], [contenteditable=""], [contenteditable="plaintext-only" i]'
      ) || (doc.designMode === "on" && doc.body));
      if (!target) return false;

      target.focus();
      const data = new win.DataTransfer();
      data.setData("text/plain", text);
      const event = new win.ClipboardEvent("paste", {
        clipboardData: data, bubbles: true, cancelable: true,
      });

      // Synthetic paste has no default insertion. Retry only when nobody
      // read the clipboard data or canceled the event during dispatch.
      let read = false;
      const getData = () => {
        read = true;
        return data;
      };
      Object.defineProperty(event, "clipboardData", { get: getData });
      return !target.dispatchEvent(event) || read;
    } catch (_) {
      // Docs can replace the iframe while setting up its editor.
      return false;
    }
  }

  if (tryPaste()) return;
  const deadline = Date.now() + 30000;
  let delay = 100;
  let timerId = setTimeout(retry, delay);
  window.addEventListener("pagehide", cleanup, { once: true });

  function cleanup() {
    clearTimeout(timerId);
    window.removeEventListener("pagehide", cleanup);
  }

  function retry() {
    if (Date.now() >= deadline || tryPaste()) {
      cleanup();
      return;
    }
    delay = Math.min(250, delay + 50);
    timerId = setTimeout(retry, delay);
  }
}

async function readExactSelection(info, tab) {
  const fallback = info.selectionText || "";
  if (!tab || typeof tab.id !== "number" || tab.id < 0) {
    return fallback;
  }
  // Rereading a selection can force layout of the entire BazQux feed.
  // The background timeout cannot interrupt synchronous work in the renderer.
  const pageUrl = info.pageUrl || tab.url || info.frameUrl;
  if (fallback && BAZQUX_URL_RE.test(pageUrl)) {
    return fallback;
  }
  if (!isScriptableUrl(info.frameUrl || pageUrl)) {
    return fallback;
  }

  // Target ONLY the frame where the context menu was clicked (never
  // allFrames: true) and inject immediately so lazy/stalled ad iframes on
  // the page can never block or hang executeScript waiting for document_idle.
  const frameId =
    typeof info.frameId === "number" && info.frameId >= 0 ? info.frameId : 0;
  try {
    const results = await withTimeout(
      chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [frameId] },
        injectImmediately: true,
        func: getSelectedText,
      }),
      fallback ? SELECTION_TIMEOUT_MS : SELECTION_WAIT_MS
    );
    const hit = results && results[0] && results[0].result;
    if (typeof hit === "string" && /\S/.test(hit)) {
      return hit;
    }
  } catch (_) {
    // Fall back to info.selectionText (restricted page, cross-origin frame, or timeout).
  }
  return fallback;
}

async function handleDocTabReady(tabId) {
  if (inFlightTabs.has(tabId)) return;
  if (!pendingTabs.has(tabId) && knownEmptySession) return;

  inFlightTabs.add(tabId);
  let text;
  try {
    text = await consumePending(tabId);
    if (text === null) return;

    await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      injectImmediately: true,
      func: insertTextIntoDoc,
      args: [text],
    });
  } catch (_) {
    // The editor may have navigated. Retry on its next load unless the tab closed.
    if (text && inFlightTabs.has(tabId)) savePending(tabId, text);
  } finally {
    inFlightTabs.delete(tabId);
  }
}

// Top-level listeners (required for MV3 service worker wakeup & zero listener leaks).
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // Docs can replace the create URL after the tab has finished loading.
  if (changeInfo.status !== "complete" && !(changeInfo.url && tab.status === "complete")) return;
  if (!isGoogleDocEditorUrl(tab && tab.url)) return;
  handleDocTabReady(tabId);
});

chrome.tabs.onRemoved.addListener((tabId) => {
  inFlightTabs.delete(tabId);
  clearPending(tabId);
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID) return saveSelection(info, tab);
});

// Opening the native selection menu can hang Vivaldi before onClicked fires.
// Both the toolbar button and its shortcut bypass that menu.
chrome.action.onClicked.addListener((tab) => saveSelection({}, tab));
chrome.commands.onCommand.addListener(async (command, tab) => {
  if (command !== "save-selection") return;
  if (!tab) {
    try {
      [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    } catch (_) {
      return;
    }
  }
  return saveSelection({}, tab);
});

async function saveSelection(info, tab) {
  const text = await readExactSelection(info, tab);
  const title = buildTitle(text);
  if (!title) return;

  const url =
    "https://docs.google.com/document/create?title=" +
    safeEncodeURIComponent(title);

  let created;
  try {
    created = await chrome.tabs.create({ url });
  } catch (_) {
    return;
  }
  if (!created || typeof created.id !== "number") return;

  savePending(created.id, text);

  if (
    created.status === "complete" &&
    isGoogleDocEditorUrl(created.url || created.pendingUrl)
  ) {
    handleDocTabReady(created.id);
  }
}
