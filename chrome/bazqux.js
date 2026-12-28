// An update can also inject this script into an already open reader tab.
if (location.hostname === "bazqux.com" && !window.gdocsSaveMenuInstalled) {
  window.gdocsSaveMenuInstalled = true;
  window.addEventListener("contextmenu", ({ target }) => {
    if (target.isContentEditable) return;
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return;

    // Blink can loop forever generating a text fragment for a selection that
    // starts with a surrogate pair, such as an emoji or flag. Check the whole
    // range: BazQux puts hidden text before titles, so the pair may not be first.
    if (!/[\uD800-\uDBFF]/.test(selection.getRangeAt(0).toString())) return;

    // Generation starts before the user picks a menu command, but Blink skips
    // it for editable targets. Keep the range intact and restore the target as
    // soon as native menu construction has finished.
    const previous = target.getAttribute("contenteditable");
    target.setAttribute("contenteditable", "plaintext-only");
    setTimeout(() => {
      if (previous === null) target.removeAttribute("contenteditable");
      else target.setAttribute("contenteditable", previous);
    }, 0);
  }, { capture: true, passive: true });
}
