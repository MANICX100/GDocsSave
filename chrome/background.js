const MENU_ID = "save-to-google-docs";

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({
    id: MENU_ID,
    title: "Save to Google Docs",
    contexts: ["selection"],
  });
});

// Runs in the source page to grab the exact selection
// (info.selectionText collapses newlines).
function getSelectedText() {
  return window.getSelection().toString();
}

// Runs in the new Google Docs tab (MAIN world). Waits for the editor to
// initialise, then pastes the text into the hidden text-event iframe that
// Docs uses for keyboard/clipboard input.
function insertTextIntoDoc(text) {
  const deadline = Date.now() + 30000;
  const timer = setInterval(() => {
    const iframe = document.querySelector("iframe.docs-texteventtarget-iframe");
    const doc =
      iframe &&
      (iframe.contentDocument ||
        (iframe.contentWindow && iframe.contentWindow.document));
    if (doc) {
      clearInterval(timer);
      const target = doc.activeElement || doc.body;
      const data = new DataTransfer();
      data.setData("text/plain", text);
      target.dispatchEvent(
        new ClipboardEvent("paste", {
          clipboardData: data,
          bubbles: true,
          cancelable: true,
        })
      );
    } else if (Date.now() > deadline) {
      clearInterval(timer);
    }
  }, 400);
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;

  let text = info.selectionText || "";

  if (tab && typeof tab.id === "number" && tab.id >= 0) {
    try {
      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id, allFrames: true },
        func: getSelectedText,
      });
      const hit = results
        .map((r) => r && r.result)
        .find((s) => s && s.trim());
      if (hit) text = hit;
    } catch (_) {
      // Fall back to info.selectionText (e.g. pages we cannot script).
    }
  }

  if (!text.trim()) return;

  const title = text.trim().replace(/\s+/g, " ").slice(0, 250);
  const url =
    "https://docs.google.com/document/create?title=" +
    encodeURIComponent(title);

  const created = await chrome.tabs.create({ url });

  const onUpdated = (tabId, changeInfo) => {
    if (tabId !== created.id || changeInfo.status !== "complete") return;
    chrome.tabs.onUpdated.removeListener(onUpdated);
    chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: insertTextIntoDoc,
      args: [text],
    });
  };
  chrome.tabs.onUpdated.addListener(onUpdated);
});
