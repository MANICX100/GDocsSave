const MENU_ID = "save-to-google-docs";
const SELECTION_TIMEOUT_MS = 400;
// The toolbar and shortcut have no menu text to fall back to.
const SELECTION_WAIT_MS = 10 * 1000;
const PENDING_TTL_MS = 2 * 60 * 1000;
const MAX_TITLE_CHARS = 250;
const MAX_TITLE_SCAN_CHARS = 2048;

// Matches Google Docs editor URLs (single-account, multi-account /u/N/, and
// legacy Workspace /a/<domain>/), while excluding /document/create and auth pages.
const DOC_EDITOR_URL_RE =
  /^https:\/\/docs\.google\.com\/(?:a\/[^/?#]+\/)?document\/(?:u\/\d+\/)?d\/[^/?#]+/;

const BAZQUX_URL_RE = /^https?:\/\/(?:[\w-]+\.)*bazqux\.com(?=[:/]|$)/i;

const NON_SCRIPTABLE_PREFIXES = [
  "about:debugging",
  "about:config",
  "about:addons",
  "about:newtab",
  "about:home",
  "about:preferences",
  "moz-extension://",
  "view-source:",
];

// Map<tabId, { text: string, expiresAt: number, timerId: number }>
const pendingTabs = new Map();
// Tabs being injected; closing one stops its text from being kept for a retry.
const inFlightTabs = new Set();

function ensureContextMenu() {
  browser.contextMenus
    .removeAll()
    .catch(() => {})
    .then(() => {
      browser.contextMenus.create(
        {
          id: MENU_ID,
          title: "Save to Google Docs",
          contexts: ["selection"],
        },
        () => {
          void browser.runtime.lastError;
        }
      );
    });
}

ensureContextMenu();

function clearPending(tabId) {
  const entry = pendingTabs.get(tabId);
  if (entry) {
    clearTimeout(entry.timerId);
    pendingTabs.delete(tabId);
  }
}

function savePending(tabId, text) {
  clearPending(tabId);
  const expiresAt = Date.now() + PENDING_TTL_MS;
  const timerId = setTimeout(() => {
    clearPending(tabId);
  }, PENDING_TTL_MS);
  pendingTabs.set(tabId, { text, expiresAt, timerId });
}

function consumePending(tabId) {
  const entry = pendingTabs.get(tabId);
  if (!entry) return null;
  clearTimeout(entry.timerId);
  pendingTabs.delete(tabId);
  return Date.now() <= entry.expiresAt ? entry.text : null;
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
    return !url.startsWith("https://addons.mozilla.org");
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

// Injected into the new Google Docs tab. Waits for the editor's hidden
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
      // Firefox ignores the clipboardData option. Create the event in the
      // iframe so its page scripts can read the text across the extension boundary.
      const event = new win.wrappedJSObject.ClipboardEvent("paste", cloneInto({
        dataType: "text/plain", data: text, bubbles: true, cancelable: true,
      }, win));
      const data = event.clipboardData;

      // Synthetic paste has no default insertion. Retry only when nobody
      // read the clipboard data or canceled the event during dispatch.
      let read = false;
      const getData = () => {
        read = true;
        return data;
      };
      // Make the getter visible to Docs across Firefox's content-script boundary.
      Object.defineProperty(event, "clipboardData", {
        get: exportFunction(getData, win),
      });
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

const SELECTION_SCRIPT = `(${getSelectedText.toString()})();`;
const INSERT_FN_SRC = insertTextIntoDoc.toString();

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
  // allFrames: true) and run immediately so slow/lazy ad iframes on the
  // page can never block executeScript waiting for document_idle.
  const opts = {
    code: SELECTION_SCRIPT,
    runAt: "document_start",
  };
  if (typeof info.frameId === "number" && info.frameId >= 0) {
    opts.frameId = info.frameId;
  }

  try {
    const results = await withTimeout(
      browser.tabs.executeScript(tab.id, opts),
      fallback ? SELECTION_TIMEOUT_MS : SELECTION_WAIT_MS
    );
    const hit = results && results[0];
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
  const text = consumePending(tabId);
  if (text === null) return;

  inFlightTabs.add(tabId);
  try {
    await browser.tabs.executeScript(tabId, {
      code: `(${INSERT_FN_SRC})(${JSON.stringify(text)});`,
      runAt: "document_start",
    });
  } catch (_) {
    // The editor may have navigated. Retry on its next load unless the tab closed.
    if (inFlightTabs.has(tabId)) savePending(tabId, text);
  } finally {
    inFlightTabs.delete(tabId);
  }
}

// Single top-level listeners prevent per-click listener leaks.
browser.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // Docs can replace the create URL after the tab has finished loading.
  if (changeInfo.status !== "complete" && !(changeInfo.url && tab.status === "complete")) return;
  if (!pendingTabs.has(tabId)) return;
  if (!isGoogleDocEditorUrl(tab && tab.url)) return;
  handleDocTabReady(tabId);
});

browser.tabs.onRemoved.addListener((tabId) => {
  inFlightTabs.delete(tabId);
  clearPending(tabId);
});

browser.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === MENU_ID) return saveSelection(info, tab);
});

// Opening the native selection menu can hang Vivaldi before onClicked fires.
// Both the toolbar button and its shortcut bypass that menu.
browser.browserAction.onClicked.addListener((tab) => saveSelection({}, tab));

async function saveSelection(info, tab) {
  const text = await readExactSelection(info, tab);
  const title = buildTitle(text);
  if (!title) return;

  const url =
    "https://docs.google.com/document/create?title=" +
    safeEncodeURIComponent(title);

  let created;
  try {
    created = await browser.tabs.create({ url });
  } catch (_) {
    return;
  }
  if (!created || typeof created.id !== "number") return;

  savePending(created.id, text);

  if (created.status === "complete" && isGoogleDocEditorUrl(created.url)) {
    handleDocTabReady(created.id);
  }
}
