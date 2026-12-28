import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import vm from "node:vm";

const ROOT = join(import.meta.dir, "..");
const CHROME_SRC = readFileSync(join(ROOT, "chrome", "background.js"), "utf8");
const FIREFOX_SRC = readFileSync(join(ROOT, "firefox", "background.js"), "utf8");

function makeEvent() {
  const listeners = new Set();
  return {
    addListener(fn) {
      listeners.add(fn);
    },
    removeListener(fn) {
      listeners.delete(fn);
    },
    hasListener(fn) {
      return listeners.has(fn);
    },
    get count() {
      return listeners.size;
    },
    emit(...args) {
      const results = [];
      for (const fn of [...listeners]) {
        results.push(fn(...args));
      }
      return results;
    },
  };
}

function createTrackedTimers() {
  const active = new Set();
  return {
    setTimeout(fn, ms) {
      const id = globalThis.setTimeout(() => {
        active.delete(id);
        fn();
      }, ms);
      active.add(id);
      return id;
    },
    clearTimeout(id) {
      active.delete(id);
      globalThis.clearTimeout(id);
    },
    get activeCount() {
      return active.size;
    },
    clearAll() {
      for (const id of active) globalThis.clearTimeout(id);
      active.clear();
    },
  };
}

function createChromeEnv(overrides = {}) {
  const sessionStore = overrides.sessionStore || new Map();
  let storageGetCalls = 0;
  let storageSetCalls = 0;
  let storageRemoveCalls = 0;
  let nextTabId = 100;

  const createdTabs = [];
  const executeScriptCalls = [];
  const menuItems = new Map();
  const timers = createTrackedTimers();

  const onInstalled = makeEvent();
  const onStartup = makeEvent();
  const onClicked = makeEvent();
  const onUpdated = makeEvent();
  const onRemoved = makeEvent();

  const chrome = {
    action: { onClicked: makeEvent() },
    commands: { onCommand: makeEvent() },
    runtime: {
      lastError: null,
      onInstalled,
      onStartup,
    },
    contextMenus: {
      removeAll(cb) {
        menuItems.clear();
        if (cb) cb();
      },
      create(props, cb) {
        menuItems.set(props.id, props);
        if (cb) cb();
      },
      onClicked,
    },
    storage: {
      session: {
        async get(key) {
          storageGetCalls++;
          if (typeof key === "string") {
            return sessionStore.has(key) ? { [key]: sessionStore.get(key) } : {};
          }
          return Object.fromEntries(sessionStore.entries());
        },
        async set(obj) {
          storageSetCalls++;
          for (const [k, v] of Object.entries(obj)) {
            sessionStore.set(k, v);
          }
        },
        async remove(key) {
          storageRemoveCalls++;
          for (const k of [key].flat()) sessionStore.delete(k);
        },
      },
    },
    scripting: {
      executeScript(spec) {
        executeScriptCalls.push(spec);
        if (overrides.executeScript) {
          return overrides.executeScript(spec);
        }
        return Promise.resolve([{ result: "" }]);
      },
    },
    tabs: {
      async create(props) {
        const tab = {
          id: nextTabId++,
          url: props.url,
          status: "loading",
          ...(overrides.createdTabProps || {}),
        };
        createdTabs.push(tab);
        return tab;
      },
      onUpdated,
      onRemoved,
    },
  };

  const sandbox = {
    chrome,
    console,
    Date,
    Map,
    Set,
    Promise,
    Error,
    RegExp,
    encodeURIComponent,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(CHROME_SRC, sandbox, { filename: "chrome/background.js" });

  return {
    chrome,
    sandbox,
    timers,
    sessionStore,
    createdTabs,
    executeScriptCalls,
    menuItems,
    events: { onInstalled, onStartup, onClicked, onUpdated, onRemoved },
    pendingCount() {
      return vm.runInContext("pendingTabs.size", sandbox);
    },
    get storageStats() {
      return {
        get: storageGetCalls,
        set: storageSetCalls,
        remove: storageRemoveCalls,
      };
    },
  };
}

function createFirefoxEnv(overrides = {}) {
  let nextTabId = 200;
  const createdTabs = [];
  const executeScriptCalls = [];
  const menuItems = new Map();
  const timers = createTrackedTimers();

  const onClicked = makeEvent();
  const onUpdated = makeEvent();
  const onRemoved = makeEvent();

  const browser = {
    browserAction: { onClicked: makeEvent() },
    runtime: {
      lastError: null,
    },
    contextMenus: {
      async removeAll() {
        menuItems.clear();
      },
      create(props, cb) {
        menuItems.set(props.id, props);
        if (cb) cb();
      },
      onClicked,
    },
    tabs: {
      executeScript(tabId, opts) {
        executeScriptCalls.push({ tabId, opts });
        if (overrides.executeScript) {
          return overrides.executeScript(tabId, opts);
        }
        return Promise.resolve([""]);
      },
      async create(props) {
        const tab = {
          id: nextTabId++,
          url: props.url,
          status: "loading",
        };
        createdTabs.push(tab);
        return tab;
      },
      onUpdated,
      onRemoved,
    },
  };

  const sandbox = {
    browser,
    console,
    Date,
    Map,
    Set,
    Promise,
    Error,
    RegExp,
    JSON,
    encodeURIComponent,
    setTimeout: timers.setTimeout,
    clearTimeout: timers.clearTimeout,
  };
  vm.createContext(sandbox);
  vm.runInContext(FIREFOX_SRC, sandbox, { filename: "firefox/background.js" });

  return {
    browser,
    sandbox,
    timers,
    createdTabs,
    executeScriptCalls,
    menuItems,
    events: { onClicked, onUpdated, onRemoved },
    pendingCount() {
      return vm.runInContext("pendingTabs.size", sandbox);
    },
  };
}

function createMockDocsWindow(firefox = false) {
  const listeners = new Map();
  let iframe = null;
  const dispatchedEvents = [];
  let focusCalls = 0;

  class MockDataTransfer {
    constructor() {
      this.data = new Map();
    }
    setData(type, value) {
      this.data.set(type, value);
    }
    getData(type) {
      return this.data.get(type) || "";
    }
  }

  class MockClipboardEvent {
    constructor(type, init = {}) {
      this.type = type;
      // Firefox creates its own store and ignores the clipboardData option.
      this.clipboardData = firefox ? new MockDataTransfer() : init.clipboardData;
      if (firefox && init.dataType) this.clipboardData.setData(init.dataType, init.data);
      this.bubbles = Boolean(init.bubbles);
      this.cancelable = Boolean(init.cancelable);
    }
  }

  const win = {
    DataTransfer: MockDataTransfer,
    ClipboardEvent: MockClipboardEvent,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      if (listeners.has(type)) listeners.get(type).delete(fn);
    },
    dispatchWindowEvent(type) {
      for (const fn of [...(listeners.get(type) || [])]) {
        fn();
      }
    },
    listenerCount(type) {
      return listeners.has(type) ? listeners.get(type).size : 0;
    },
  };

  const doc = {
    querySelector(sel) {
      if (sel === "iframe.docs-texteventtarget-iframe") return iframe;
      return null;
    },
  };

  function mountIframe({ readyState = "complete", hasEditable = true, hasBody = true, paste } = {}) {
    const editableNode = hasEditable
      ? {
          focus() {
            focusCalls++;
          },
          dispatchEvent(ev) {
            dispatchedEvents.push({ target: "editable", ev });
            return paste ? paste(ev) : false;
          },
        }
      : null;

    const bodyNode = hasBody
      ? {
          focus() {
            focusCalls++;
          },
          dispatchEvent(ev) {
            dispatchedEvents.push({ target: "body", ev });
            return true;
          },
        }
      : null;

    iframe = {
      contentWindow: {
        DataTransfer: MockDataTransfer,
        ClipboardEvent: MockClipboardEvent,
        wrappedJSObject: { ClipboardEvent: MockClipboardEvent },
      },
      contentDocument: {
        readyState,
        body: bodyNode,
        activeElement: null,
        querySelector(sel) {
          if (sel.includes("contenteditable") && editableNode) return editableNode;
          return null;
        },
      },
    };
  }

  return {
    win,
    doc,
    MockDataTransfer,
    MockClipboardEvent,
    mountIframe,
    dispatchedEvents,
    get focusCalls() {
      return focusCalls;
    },
  };
}

describe("Chrome MV3 extension", () => {
  test("never uses allFrames: true and targets only info.frameId with injectImmediately: true", async () => {
    const env = createChromeEnv({
      executeScript(spec) {
        if (spec.func.name === "getSelectedText") {
          return Promise.resolve([{ result: "Line 1\nLine 2" }]);
        }
        return Promise.resolve([]);
      },
    });

    await Promise.all(
      env.events.onClicked.emit(
        {
          menuItemId: "save-to-google-docs",
          selectionText: "Line 1 Line 2",
          frameId: 7,
          pageUrl:
            "https://www.mindbodygreen.com/articles/collagen-improves-bone-and-inflammation-markers-in-female-runners-you-including-it-in",
        },
        { id: 42 }
      )
    );

    expect(env.executeScriptCalls.length).toBe(1);
    const call = env.executeScriptCalls[0];
    expect(call.target.allFrames).toBeUndefined();
    expect(call.target.frameIds).toEqual([7]);
    expect(call.injectImmediately).toBe(true);
    expect(env.createdTabs.length).toBe(1);
    expect(env.createdTabs[0].url).toBe(
      "https://docs.google.com/document/create?title=" +
        encodeURIComponent("Line 1 Line 2")
    );

    // Simulate redirect to Google Docs editor and load completion
    const docTabId = env.createdTabs[0].id;
    env.events.onUpdated.emit(
      docTabId,
      { status: "complete" },
      { id: docTabId, url: "https://docs.google.com/document/d/abc123/edit" }
    );
    await Bun.sleep(10);

    expect(env.executeScriptCalls.length).toBe(2);
    expect(env.executeScriptCalls[1].world).toBe("MAIN");
    expect(env.executeScriptCalls[1].injectImmediately).toBe(true);
    expect(env.executeScriptCalls[1].args).toEqual(["Line 1\nLine 2"]);
    expect(env.pendingCount()).toBe(0);
    expect(env.timers.activeCount).toBe(0);
  });

  test("never hangs when executeScript stalls (mindbodygreen-style stuck iframe/renderer)", async () => {
    const env = createChromeEnv({
      executeScript() {
        return new Promise(() => {});
      },
    });

    const t0 = performance.now();
    await Promise.all(
      env.events.onClicked.emit(
        {
          menuItemId: "save-to-google-docs",
          selectionText: "Collagen improves bone markers",
          frameId: 0,
          pageUrl:
            "https://www.mindbodygreen.com/articles/collagen-improves-bone-and-inflammation-markers-in-female-runners-you-including-it-in",
        },
        { id: 99 }
      )
    );
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(1000);
    expect(env.createdTabs.length).toBe(1);
    expect(env.createdTabs[0].url).toContain(
      encodeURIComponent("Collagen improves bone markers")
    );
    env.timers.clearAll();
  });

  test("ignores /document/create and auth pages, waits for real editor URL (incl. multi-account & Workspace)", async () => {
    const env = createChromeEnv({
      executeScript(spec) {
        if (spec.func.name === "getSelectedText") {
          return Promise.resolve([{ result: "Saved body text" }]);
        }
        return Promise.resolve([]);
      },
    });

    await Promise.all(
      env.events.onClicked.emit(
        { menuItemId: "save-to-google-docs", selectionText: "Saved body text" },
        { id: 1 }
      )
    );

    const docTabId = env.createdTabs[0].id;

    // 1. /document/create complete -> must NOT inject
    env.events.onUpdated.emit(
      docTabId,
      { status: "complete" },
      { id: docTabId, url: "https://docs.google.com/document/create?title=Saved" }
    );
    // 2. accounts.google.com complete (url undefined without host_permissions) -> must NOT inject
    env.events.onUpdated.emit(docTabId, { status: "complete" }, { id: docTabId });
    await Bun.sleep(10);
    expect(env.executeScriptCalls.length).toBe(1);

    // 3. Multi-account editor URL -> MUST inject exactly once
    env.events.onUpdated.emit(
      docTabId,
      { status: "complete" },
      { id: docTabId, url: "https://docs.google.com/document/u/1/d/xyz789/edit" }
    );
    // Duplicate complete event -> must NOT double-inject
    env.events.onUpdated.emit(
      docTabId,
      { status: "complete" },
      { id: docTabId, url: "https://docs.google.com/document/u/1/d/xyz789/edit" }
    );
    await Bun.sleep(10);
    expect(env.executeScriptCalls.length).toBe(2);
    expect(env.executeScriptCalls[1].args).toEqual(["Saved body text"]);
    expect(env.timers.activeCount).toBe(0);

    // Verify legacy Workspace URL matches too
    expect(
      env.sandbox.isGoogleDocEditorUrl(
        "https://docs.google.com/a/example.com/document/d/docId/edit"
      )
    ).toBe(true);
  });

  test("survives MV3 service worker restart via chrome.storage.session", async () => {
    const sharedSession = new Map();
    const env1 = createChromeEnv({
      sessionStore: sharedSession,
      executeScript(spec) {
        if (spec.func.name === "getSelectedText") {
          return Promise.resolve([{ result: "Persisted across SW restart" }]);
        }
        return Promise.resolve([]);
      },
    });

    await Promise.all(
      env1.events.onClicked.emit(
        { menuItemId: "save-to-google-docs", selectionText: "Persisted across SW restart" },
        { id: 5 }
      )
    );
    const docTabId = env1.createdTabs[0].id;
    expect(sharedSession.size).toBe(1);
    env1.timers.clearAll();

    // Spin up a fresh service worker instance sharing only chrome.storage.session
    const env2 = createChromeEnv({ sessionStore: sharedSession });
    env2.events.onUpdated.emit(
      docTabId,
      { status: "complete" },
      { id: docTabId, url: "https://docs.google.com/document/d/doc999/edit" }
    );
    await Bun.sleep(15);

    expect(env2.executeScriptCalls.length).toBe(1);
    expect(env2.executeScriptCalls[0].args).toEqual(["Persisted across SW restart"]);
    expect(sharedSession.size).toBe(0);
    expect(env2.timers.activeCount).toBe(0);
  });

  test("sweeps expired text left in session storage by a stopped worker", async () => {
    const sessionStore = new Map([
      ["pendingDoc:1", { text: "old", expiresAt: Date.now() - 1 }],
      ["pendingDoc:2", { text: "live", expiresAt: Date.now() + 60_000 }],
      ["other", { expiresAt: 0 }],
    ]);
    const env = createChromeEnv({ sessionStore });
    env.sandbox.savePending(3, "new");
    await Bun.sleep(5);
    expect([...sessionStore.keys()].sort()).toEqual(["other", "pendingDoc:2", "pendingDoc:3"]);
    const { get } = env.storageStats;
    env.sandbox.savePending(4, "next");
    expect(env.storageStats.get).toBe(get);
    env.timers.clearAll();
  });

  test("has zero listener, timer, or memory leaks when tabs are closed before loading", async () => {
    const env = createChromeEnv({
      executeScript: () => Promise.resolve([{ result: "text" }]),
    });

    expect(env.events.onUpdated.count).toBe(1);
    expect(env.events.onRemoved.count).toBe(1);

    for (let i = 0; i < 50; i++) {
      await Promise.all(
        env.events.onClicked.emit(
          { menuItemId: "save-to-google-docs", selectionText: "text " + i },
          { id: 1 }
        )
      );
      const created = env.createdTabs[env.createdTabs.length - 1];
      env.events.onRemoved.emit(created.id);
    }

    expect(env.events.onUpdated.count).toBe(1);
    expect(env.events.onRemoved.count).toBe(1);
    expect(env.pendingCount()).toBe(0);
    expect(env.sessionStore.size).toBe(0);
    expect(env.timers.activeCount).toBe(0);
  });

  test("handles emoji surrogate pairs at 250-char boundary without URIError", async () => {
    const env = createChromeEnv({
      executeScript: () => Promise.resolve([{ result: "" }]),
    });

    const text = "a".repeat(249) + "😀" + " trailing";
    await Promise.all(
      env.events.onClicked.emit(
        {
          menuItemId: "save-to-google-docs",
          selectionText: text,
          pageUrl: "chrome://extensions",
        },
        { id: 1 }
      )
    );

    // chrome:// page skips executeScript entirely
    expect(env.executeScriptCalls.length).toBe(0);
    expect(env.createdTabs.length).toBe(1);
    expect(env.createdTabs[0].url).toBe(
      "https://docs.google.com/document/create?title=" + "a".repeat(249)
    );
    env.timers.clearAll();
  });

  test("getSelectedText supports textarea, input, regular selection, and null selection", () => {
    const env = createChromeEnv();
    const fnSrc = env.sandbox.getSelectedText.toString();

    // 1. textarea
    const textareaResult = vm.runInNewContext(`(${fnSrc})()`, {
      document: {
        activeElement: {
          tagName: "TEXTAREA",
          value: "foo\nbar\nbaz",
          selectionStart: 4,
          selectionEnd: 11,
        },
      },
      window: { getSelection: () => ({ toString: () => "" }) },
    });
    expect(textareaResult).toBe("bar\nbaz");

    // 2. regular DOM selection
    const domResult = vm.runInNewContext(`(${fnSrc})()`, {
      document: { activeElement: { tagName: "BODY" } },
      window: { getSelection: () => ({ toString: () => "lineA\nlineB" }) },
    });
    expect(domResult).toBe("lineA\nlineB");

    // 3. null getSelection()
    const nullResult = vm.runInNewContext(`(${fnSrc})()`, {
      document: { activeElement: null },
      window: { getSelection: () => null },
    });
    expect(nullResult).toBe("");
  });

  test("shortcut looks up the active tab only when omitted by the browser", async () => {
    const env = createChromeEnv({
      executeScript: async () => [{ result: "🧣 A headline" }],
    });
    env.chrome.tabs.query = async () => [{ id: 45 }];
    for (const tab of [{ id: 7 }, undefined]) {
      await Promise.all(env.chrome.commands.onCommand.emit("save-selection", tab));
      expect(env.executeScriptCalls.at(-1).target.tabId).toBe(tab?.id ?? 45);
      const doc = env.createdTabs.at(-1);
      expect(new URL(doc.url).searchParams.get("title")).toBe("🧣 A headline");
      env.events.onRemoved.emit(doc.id);
    }
    expect(env.timers.activeCount).toBe(0);
  });

  test("insertTextIntoDoc waits safely when doc.body is initially null and cleans up listeners", async () => {
    const env = createChromeEnv();
    const mock = createMockDocsWindow();

    const fnSrc = env.sandbox.insertTextIntoDoc.toString();
    const runner = vm.createContext({
      window: mock.win,
      document: mock.doc,
      DataTransfer: mock.MockDataTransfer,
      ClipboardEvent: mock.MockClipboardEvent,
      Date,
      Math,
      setTimeout,
      clearTimeout,
    });

    // Mount half-initialized iframe (no body, no editable, loading)
    mock.mountIframe({ readyState: "loading", hasEditable: false, hasBody: false });
    vm.runInContext(`(${fnSrc})("Hello\\nWorld")`, runner);

    expect(mock.dispatchedEvents.length).toBe(0);
    expect(mock.win.listenerCount("pagehide")).toBe(1);

    // Now Google Docs attaches its contenteditable node
    mock.mountIframe({ readyState: "complete", hasEditable: true, hasBody: true });
    await Bun.sleep(150);

    expect(mock.dispatchedEvents.length).toBe(1);
    expect(mock.dispatchedEvents[0].target).toBe("editable");
    expect(mock.dispatchedEvents[0].ev.clipboardData.getData("text/plain")).toBe(
      "Hello\nWorld"
    );
    expect(mock.focusCalls).toBe(1);
    expect(mock.win.listenerCount("pagehide")).toBe(0);
  });

  test("insertTextIntoDoc cleans up timer and listener on pagehide", async () => {
    const env = createChromeEnv();
    const mock = createMockDocsWindow();

    const fnSrc = env.sandbox.insertTextIntoDoc.toString();
    const runner = vm.createContext({
      window: mock.win,
      document: mock.doc,
      DataTransfer: mock.MockDataTransfer,
      ClipboardEvent: mock.MockClipboardEvent,
      Date,
      Math,
      setTimeout,
      clearTimeout,
    });

    vm.runInContext(`(${fnSrc})("Never pasted")`, runner);
    expect(mock.win.listenerCount("pagehide")).toBe(1);

    mock.win.dispatchWindowEvent("pagehide");
    expect(mock.win.listenerCount("pagehide")).toBe(0);

    mock.mountIframe({ readyState: "complete", hasEditable: true });
    await Bun.sleep(150);
    expect(mock.dispatchedEvents.length).toBe(0);
  });
});

describe("Firefox MV2 extension", () => {
  test("never uses allFrames: true and passes runAt: document_start + frameId", async () => {
    const env = createFirefoxEnv({
      executeScript(tabId, opts) {
        if (opts.code.includes("getSelectedText")) {
          return Promise.resolve(["Paragraph 1\n\nParagraph 2"]);
        }
        return Promise.resolve([]);
      },
    });

    await Promise.all(
      env.events.onClicked.emit(
        {
          menuItemId: "save-to-google-docs",
          selectionText: "Paragraph 1 Paragraph 2",
          frameId: 3,
          pageUrl:
            "https://www.mindbodygreen.com/articles/collagen-improves-bone-and-inflammation-markers-in-female-runners-you-including-it-in",
        },
        { id: 12 }
      )
    );

    expect(env.executeScriptCalls.length).toBe(1);
    const call = env.executeScriptCalls[0];
    expect(call.opts.allFrames).toBeUndefined();
    expect(call.opts.frameId).toBe(3);
    expect(call.opts.runAt).toBe("document_start");

    const docTabId = env.createdTabs[0].id;
    env.events.onUpdated.emit(
      docTabId,
      { status: "complete" },
      { id: docTabId, url: "https://docs.google.com/document/d/ffdoc1/edit" }
    );

    expect(env.executeScriptCalls.length).toBe(2);
    expect(env.executeScriptCalls[1].opts.runAt).toBe("document_start");
    expect(env.executeScriptCalls[1].opts.code).toContain("Paragraph 1\\n\\nParagraph 2");
    expect(env.pendingCount()).toBe(0);
    expect(env.timers.activeCount).toBe(0);
  });

  test("never hangs when executeScript stalls in Firefox", async () => {
    const env = createFirefoxEnv({
      executeScript() {
        return new Promise(() => {});
      },
    });

    const t0 = performance.now();
    await Promise.all(
      env.events.onClicked.emit(
        {
          menuItemId: "save-to-google-docs",
          selectionText: "Fallback works immediately",
          frameId: 0,
        },
        { id: 15 }
      )
    );
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(1000);
    expect(env.createdTabs.length).toBe(1);
    env.timers.clearAll();
  });

  test("has zero listener, timer, or pendingTabs leaks on closed tabs", async () => {
    const env = createFirefoxEnv({
      executeScript: () => Promise.resolve(["hi"]),
    });

    for (let i = 0; i < 50; i++) {
      await Promise.all(
        env.events.onClicked.emit(
          { menuItemId: "save-to-google-docs", selectionText: "hi " + i },
          { id: 1 }
        )
      );
      const created = env.createdTabs[env.createdTabs.length - 1];
      env.events.onRemoved.emit(created.id);
    }

    expect(env.events.onUpdated.count).toBe(1);
    expect(env.events.onRemoved.count).toBe(1);
    expect(env.pendingCount()).toBe(0);
    expect(env.timers.activeCount).toBe(0);
  });
});

describe("Performance regression checks", () => {
  test("buildTitle on 1 MB selection runs in under 5ms", () => {
    const env = createChromeEnv();
    const huge = "word   \n\t  ".repeat(100_000); // ~1.1 MB

    const t0 = performance.now();
    const title = env.sandbox.buildTitle(huge);
    const elapsed = performance.now() - t0;

    expect(title.length).toBe(250);
    expect(elapsed).toBeLessThan(5);
  });

  test("10,000 unrelated tabs.onUpdated and 1,000 tabs.onRemoved events do zero storage IPC and finish in < 25ms", () => {
    const env = createChromeEnv();
    env.events.onStartup.emit();

    const t0 = performance.now();
    for (let i = 0; i < 10_000; i++) {
      env.events.onUpdated.emit(i, { status: i % 2 === 0 ? "loading" : "complete" }, { id: i });
    }
    for (let i = 0; i < 1_000; i++) {
      env.events.onRemoved.emit(i);
    }
    const elapsed = performance.now() - t0;

    expect(elapsed).toBeLessThan(25);
    expect(env.storageStats).toEqual({ get: 0, set: 0, remove: 0 });
  });
});

for (const [browser, createEnv] of [
  ["Chromium", createChromeEnv],
  ["Firefox", createFirefoxEnv],
]) {
  function editor() {
    const mock = createMockDocsWindow(browser === "Firefox");
    const { sandbox } = createEnv();
    let now = 0;
    const timers = new Set();
    Object.assign(sandbox, {
      window: mock.win, document: mock.doc,
      DataTransfer: mock.MockDataTransfer, ClipboardEvent: mock.MockClipboardEvent,
      cloneInto: value => value,
      exportFunction: fn => fn,
      Date: { now: () => now },
      setTimeout(fn) { timers.add(fn); return fn; },
      clearTimeout(fn) { timers.delete(fn); },
    });
    return {
      ...mock,
      start: () => sandbox.insertTextIntoDoc("🧣 First\nSecond"),
      tick(ms = 250) {
        now += ms;
        for (const fn of [...timers]) {
          timers.delete(fn);
          fn();
        }
      },
      checkStopped() {
        expect(timers.size).toBe(0);
        expect(mock.win.listenerCount("pagehide")).toBe(0);
      },
    };
  }

  test(browser + " releases the selection timer when the source frame is gone", async () => {
    const env = createEnv({ executeScript: async () => { throw Error("frame gone"); } });
    await env.sandbox.saveSelection({ selectionText: "Fallback" }, { id: 1 });
    const [tab] = env.createdTabs;
    expect(tab.url).toEndWith("?title=Fallback");
    env.events.onRemoved.emit(tab.id);
    expect(env.timers.activeCount).toBe(0);
  });

  test(browser + " handles an editor URL arriving after load completion exactly once", async () => {
    const env = createEnv();
    await env.sandbox.saveSelection({ selectionText: "Late URL" });
    const [tab] = env.createdTabs;
    tab.status = "complete";
    env.events.onUpdated.emit(tab.id, { status: "complete" }, tab);
    expect(env.executeScriptCalls).toHaveLength(0);
    tab.url = "https://docs.google.com/document/d/test/edit";
    env.events.onUpdated.emit(tab.id, { url: tab.url }, tab);
    env.events.onUpdated.emit(tab.id, { status: "complete" }, tab);
    await Promise.resolve();
    expect(env.executeScriptCalls).toHaveLength(1);
    expect(env.timers.activeCount).toBe(0);
    expect(env.pendingCount()).toBe(0);
  });

  test(browser + " skips a complete blank iframe and retries a paste ignored during startup", () => {
    const doc = editor();
    doc.mountIframe({ hasEditable: false });
    doc.start();
    expect(doc.dispatchedEvents).toHaveLength(0);
    doc.mountIframe({ paste: () => true });
    doc.tick();
    expect(doc.dispatchedEvents).toHaveLength(1);
    const bodies = [];
    doc.mountIframe({ paste(event) {
      bodies.push(event.clipboardData.getData("text/plain"));
      return true; // A handler can read the text without calling preventDefault.
    } });
    doc.tick();
    doc.tick();
    expect(bodies).toEqual(["🧣 First\nSecond"]);
    doc.checkStopped();
  });

  test(browser + " delivers text immediately to a ready editor exactly once", () => {
    const doc = editor();
    doc.mountIframe();
    doc.start();
    doc.checkStopped();
    expect(doc.dispatchedEvents).toHaveLength(1);
    expect(doc.dispatchedEvents[0].ev.clipboardData.getData("text/plain")).toBe("🧣 First\nSecond");
  });

  test(browser + " recovers if the editor is replaced during focus", () => {
    const doc = editor();
    doc.mountIframe();
    const frame = doc.doc.querySelector("iframe.docs-texteventtarget-iframe");
    frame.contentDocument.querySelector("[contenteditable]").focus = () => { throw Error("detached"); };
    doc.start();
    doc.mountIframe();
    doc.tick();
    expect(doc.dispatchedEvents).toHaveLength(1);
    doc.checkStopped();
  });

  test(browser + " stops ignored pastes on timeout or pagehide", () => {
    for (const hide of [false, true]) {
      const doc = editor();
      doc.mountIframe({ paste: () => true });
      doc.start();
      if (hide) doc.win.dispatchWindowEvent("pagehide");
      doc.tick(hide ? 250 : 30001);
      expect(doc.dispatchedEvents).toHaveLength(1);
      doc.checkStopped();
    }
  });

  test(`${browser} saves a leading emoji via the toolbar or shortcut without a context menu`, async () => {
    const title = '🧣 "A news\u00adletter title"';
    const chromium = browser === "Chromium";
    const manifest = JSON.parse(readFileSync(join(
      ROOT, chromium ? "chrome" : "firefox", "manifest.json"
    ), "utf8"));
    const command = chromium ? "save-selection" : "_execute_browser_action";
    expect(manifest.commands[command].suggested_key.default).toBe("Alt+Shift+G");
    const env = createEnv({
      executeScript: async () => chromium ? [{ result: title }] : [title],
    });
    const action = chromium ? env.chrome.action : env.browser.browserAction;
    await Promise.all(action.onClicked.emit({ id: 42, url: "https://bazqux.com/" }));
    const [doc] = env.createdTabs;
    expect(new URL(doc.url).searchParams.get("title")).toBe(title);
    env.events.onUpdated.emit(doc.id, { status: "complete" }, {
      url: "https://docs.google.com/document/d/test/edit",
    });
    await Promise.resolve();
    expect(env.executeScriptCalls).toHaveLength(2);
    const paste = env.executeScriptCalls[1];
    if (chromium) expect(paste.args).toEqual([title]);
    else expect(paste.opts.code).toContain(JSON.stringify(title));
    expect(env.timers.activeCount).toBe(0);
    expect(env.pendingCount()).toBe(0);
  });

  test(`${browser} toolbar does nothing without a readable selection`, async () => {
    const env = createEnv();
    const action = env.chrome?.action || env.browser.browserAction;
    await Promise.all(action.onClicked.emit({ id: 42 }));
    expect(env.executeScriptCalls).toHaveLength(1);
    expect(env.createdTabs).toHaveLength(0);
    expect(env.timers.activeCount).toBe(0);
  });

  test(`${browser} toolbar waits for a busy page instead of dropping the save`, async () => {
    const env = createEnv({
      executeScript: async () => {
        await Bun.sleep(600);
        return browser === "Chromium" ? [{ result: "Slow page" }] : ["Slow page"];
      },
    });
    const api = env.chrome || env.browser;
    await Promise.all((api.action || api.browserAction).onClicked.emit({ id: 7 }));
    expect(env.createdTabs).toHaveLength(1);
    env.timers.clearAll();
  });

  test(`${browser} retries the contents if the editor navigates during injection`, async () => {
    for (const closed of [false, true]) {
      let failures = 1;
      const env = createEnv({
        executeScript: async () => {
          await Promise.resolve();
          if (failures-- > 0) throw new Error("Frame was removed");
          return [];
        },
      });
      env.sandbox.savePending(5, "Contents");
      const load = () => env.events.onUpdated.emit(5, { status: "complete" }, {
        id: 5, status: "complete", url: "https://docs.google.com/document/d/a/edit",
      });
      load();
      if (closed) env.events.onRemoved.emit(5);
      await Bun.sleep(5);
      expect(env.pendingCount()).toBe(closed ? 0 : 1);
      if (!closed) {
        load();
        await Bun.sleep(5);
        expect(env.executeScriptCalls).toHaveLength(2);
        expect(JSON.stringify(env.executeScriptCalls[1])).toContain("Contents");
      }
      expect(env.pendingCount()).toBe(0);
      expect(env.timers.activeCount).toBe(0);
    }
  });

  test(`${browser} does not read selected passwords`, () => {
    const env = createEnv();
    const activeElement = {
      tagName: "INPUT", type: "password", value: "private", selectionStart: 0, selectionEnd: 7,
    };
    expect(vm.runInNewContext(`(${env.sandbox.getSelectedText})()`, {
      document: { activeElement },
    })).toBe("");
  });

  test(`${browser} saves a BazQux title without executing code in the reader`, async () => {
    const env = createEnv();
    const title = "Newsletter title & subtitle";
    await Promise.all(
      env.events.onClicked.emit(
        {
          menuItemId: "save-to-google-docs",
          pageUrl: "https://bazqux.com/reader/view/feed/example",
          frameId: 0,
          selectionText: title,
        },
        { id: 42 }
      )
    );
    const [doc] = env.createdTabs;
    expect(doc.url).toBe(
      "https://docs.google.com/document/create?title=" + encodeURIComponent(title)
    );
    expect(env.executeScriptCalls).toHaveLength(0);
    env.events.onUpdated.emit(
      doc.id,
      { status: "complete" },
      { url: "https://docs.google.com/document/d/test/edit" }
    );
    await Promise.resolve();
    expect(env.executeScriptCalls).toHaveLength(1);
    const [paste] = env.executeScriptCalls;
    if (browser === "Chromium") {
      expect(paste.args).toEqual([title]);
    } else {
      expect(paste.opts.code).toContain(JSON.stringify(title));
    }
    expect(env.timers.activeCount).toBe(0);
    expect(env.pendingCount()).toBe(0);
  });
}

describe("BazQux native selection menu", () => {
  const manifest = JSON.parse(readFileSync(join(ROOT, "chrome/manifest.json"), "utf8"));

  test("updates open reader tabs even if one closes during installation", async () => {
    const env = createChromeEnv({
      executeScript: async ({ target }) => {
        if (target.tabId === 2) throw new Error("tab closed");
      },
    });
    env.chrome.tabs.query = async ({ url }) => {
      expect(url).toBe("https://bazqux.com/*");
      return [{ id: 1, discarded: true }, { id: 2 }, { id: 3 }];
    };
    env.events.onInstalled.emit();
    await Promise.resolve();
    expect(env.executeScriptCalls).toEqual([
      { target: { tabId: 2 }, files: ["bazqux.js"] },
      { target: { tabId: 3 }, files: ["bazqux.js"] },
    ]);
    expect(env.menuItems.size).toBe(1);
  });

  // Models the hidden strut that BazQux puts before the text of a title link.
  function mount(text, { editable = false, previous = null } = {}) {
    const [script] = manifest.content_scripts;
    expect(script.matches).toEqual(["https://bazqux.com/*"]);
    const listeners = new Set();
    const timers = [];
    const attributes = new Map(previous === null ? [] : [["contenteditable", previous]]);
    const target = {
      isContentEditable: editable,
      closest: () => null,
      getAttribute: name => attributes.get(name) ?? null,
      setAttribute: (name, value) => attributes.set(name, value),
      removeAttribute: name => attributes.delete(name),
    };
    const selection = {
      isCollapsed: !text,
      rangeCount: 1,
      getRangeAt: () => ({
        startContainer: { nodeType: 3, data: "_" },
        startOffset: 0,
        intersectsNode: () => true,
        toString: () => "_" + text,
      }),
    };
    const sandbox = vm.createContext({
      location: { hostname: "bazqux.com" },
      window: {
        addEventListener: (type, fn) => {
          expect(type).toBe("contextmenu");
          listeners.add(fn);
        },
        getSelection: () => selection,
      },
      setTimeout: fn => timers.push(fn),
    });
    const source = readFileSync(join(ROOT, "chrome", script.js[0]), "utf8");
    vm.runInContext(source, sandbox);
    vm.runInContext(source, sandbox);
    expect(listeners.size).toBe(1);
    for (const fn of listeners) fn({ target });
    return { attributes, timers };
  }

  for (const text of ['💝 "Every day is a gift."', "🇬🇧 News", "𝒜 title", "𠀀 title"]) {
    test(`bypasses highlight generation only while opening the menu: ${text}`, () => {
      for (const previous of [null, "false"]) {
        const { attributes, timers } = mount(text, { previous });
        expect(attributes.get("contenteditable")).toBe("plaintext-only");
        expect(timers).toHaveLength(1);
        timers.shift()();
        expect(attributes.get("contenteditable") ?? null).toBe(previous);
      }
    });
  }

  test("leaves normal menus, collapsed selections and editors alone", () => {
    expect(mount("An ordinary title").timers).toHaveLength(0);
    expect(mount("").timers).toHaveLength(0);
    expect(mount("🧣 Title", { editable: true }).timers).toHaveLength(0);
  });
});
