const MENU_ID = "save-to-google-docs";

browser.contextMenus.create({
  id: MENU_ID,
  title: "Save to Google Docs",
  contexts: ["selection"],
});

// Injected into the new Google Docs tab. Waits for the editor to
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

browser.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;

  let text = info.selectionText || "";

  // info.selectionText collapses newlines, so try to read the exact
  // selection from the page (activeTab grants temporary access).
  if (tab && typeof tab.id === "number" && tab.id >= 0) {
    try {
      const results = await browser.tabs.executeScript(tab.id, {
        code: "window.getSelection().toString();",
        allFrames: true,
      });
      const hit = (results || []).find((s) => s && s.trim());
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

  const created = await browser.tabs.create({ url });

  const onUpdated = (tabId, changeInfo) => {
    if (tabId !== created.id || changeInfo.status !== "complete") return;
    browser.tabs.onUpdated.removeListener(onUpdated);
    browser.tabs.executeScript(tabId, {
      code: `(${insertTextIntoDoc.toString()})(${JSON.stringify(text)});`,
    });
  };
  browser.tabs.onUpdated.addListener(onUpdated);
});
