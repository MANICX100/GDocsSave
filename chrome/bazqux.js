// An update can also inject this script into an already open reader tab.
if (location.hostname === "bazqux.com" && !window.gdocsSaveMenuInstalled) {
  window.gdocsSaveMenuInstalled = true;
  window.addEventListener("contextmenu", (event) => {
    const link = event.target.closest?.("a");
    if (!link || link.isContentEditable || link.hasAttribute("contenteditable")) {
      return;
    }

    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;
    const range = selection.getRangeAt(0);
    if (!range.intersectsNode(link)) return;
    const start = range.startContainer;
    const first = start.nodeType === 3
      ? start.data.slice(range.startOffset, range.startOffset + 2)
      : range.toString().slice(0, 2);
    if (!/^\p{Extended_Pictographic}/u.test(first)) return;

    // Blink starts generating a text fragment before the user picks a menu
    // command. It skips this for editable targets. Keep the range intact and
    // restore the link as soon as native menu construction has finished.
    link.contentEditable = "plaintext-only";
    setTimeout(() => {
      if (link.contentEditable === "plaintext-only") {
        link.removeAttribute("contenteditable");
      }
    }, 0);
  }, { capture: true, passive: true });
}
