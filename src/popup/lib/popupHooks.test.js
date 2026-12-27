import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import {
  usePopupSettings,
  usePageTranslate,
} from "../hooks/usePopupSettings.js";
import { useArticleNarration } from "../hooks/useArticleNarration.js";
import { useCurrentPageRewrite } from "../hooks/useCurrentPageRewrite.js";

function event() {
  const listeners = new Set();
  return {
    listeners,
    addListener: (listener) => listeners.add(listener),
    removeListener: (listener) => listeners.delete(listener),
    emit: (...args) => [...listeners].forEach((listener) => listener(...args)),
  };
}

function createChrome(settings = {}) {
  const api = {
    activeTab: { id: 1, url: "https://first.example/article", active: true },
    stored: { provider: "ollama", ...settings },
    queries: [],
    tabMessages: [],
    backgroundMessages: [],
    saves: [],
    deferQueries: false,
    deferSaves: false,
    runtime: { lastError: null },
    tabs: { onActivated: event(), onUpdated: event() },
    storage: { onChanged: event(), sync: {} },
  };
  api.tabs.query = (_options, callback) => {
    if (api.deferQueries) api.queries.push(callback);
    else callback(api.activeTab ? [api.activeTab] : []);
  };
  api.tabs.sendMessage = (tabId, message, callback) => {
    api.tabMessages.push({ tabId, message, callback });
  };
  api.runtime.sendMessage = (message, callback) => {
    api.backgroundMessages.push({ message, callback });
  };
  api.storage.sync.get = (keys, callback) => {
    const result =
      keys === null
        ? { ...api.stored }
        : Object.fromEntries(keys.map((key) => [key, api.stored[key]]));
    callback(result);
  };
  api.storage.sync.set = (updates, callback) => {
    api.saves.push({ updates, callback });
    if (!api.deferSaves) {
      Object.assign(api.stored, updates);
      callback();
    }
  };
  return api;
}

async function mountHook(t, hook, chromeApi, { strict = false } = {}) {
  const previous = {
    window: globalThis.window,
    document: globalThis.document,
    chrome: globalThis.chrome,
    actEnvironment: globalThis.IS_REACT_ACT_ENVIRONMENT,
  };
  const dom = new JSDOM("<!doctype html><div id='root'></div>");
  globalThis.window = dom.window;
  globalThis.document = dom.window.document;
  globalThis.chrome = chromeApi;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  const intervals = new Map();
  let nextInterval = 0;
  dom.window.setInterval = (callback) => {
    const id = ++nextInterval;
    intervals.set(id, callback);
    return id;
  };
  dom.window.clearInterval = (id) => intervals.delete(id);
  let current;
  function Probe() {
    current = hook();
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("root"));
  await act(async () =>
    root.render(
      strict
        ? createElement(StrictMode, null, createElement(Probe))
        : createElement(Probe),
    ),
  );
  t.after(async () => {
    await act(async () => root.unmount());
    assert.equal(chromeApi.tabs.onActivated.listeners.size, 0);
    assert.equal(chromeApi.tabs.onUpdated.listeners.size, 0);
    assert.equal(chromeApi.storage.onChanged.listeners.size, 0);
    assert.equal(intervals.size, 0);
    dom.window.close();
    globalThis.window = previous.window;
    globalThis.document = previous.document;
    globalThis.chrome = previous.chrome;
    globalThis.IS_REACT_ACT_ENVIRONMENT = previous.actEnvironment;
  });
  return {
    get current() {
      return current;
    },
    intervals,
    async flush() {
      await act(async () => new Promise((resolve) => setImmediate(resolve)));
    },
    async until(predicate) {
      for (let attempt = 0; attempt < 40 && !predicate(); attempt += 1) {
        await this.flush();
      }
      assert.ok(predicate(), "expected hook state to settle");
    },
    async respond(request, response) {
      await act(async () => request.callback(response));
      await this.flush();
    },
  };
}

function tabRequest(api, action, tabId = api.activeTab?.id) {
  const request = api.tabMessages.findLast(
    (item) => item.tabId === tabId && item.message.action === action,
  );
  assert.ok(request, `missing ${action} request for tab ${tabId}`);
  return request;
}

const narrationState = (status, sectionIndex = 0) => ({
  status,
  sectionIndex,
  totalSections: 5,
  mode: "original",
  rate: 1,
  accent: "us",
  error: "",
});

const rewriteRule = (id, label = id) => ({
  id,
  activeVersionId: `${id}-version`,
  versions: [{ id: `${id}-version`, label }],
});

test("settings load before Chrome AI probing and ignore an older availability response", async (t) => {
  const api = createChrome({
    addedProviders: ["chrome-ai"],
    provider: "chrome-ai",
  });
  const originalTranslator = globalThis.Translator;
  let finishProbe;
  globalThis.Translator = {
    availability: () =>
      new Promise((resolve) => {
        finishProbe = resolve;
      }),
  };
  t.after(() => {
    globalThis.Translator = originalTranslator;
  });
  const view = await mountHook(t, usePopupSettings, api);
  assert.equal(view.current.isSettingsLoaded, true);
  assert.equal(view.current.provider, "chrome-ai");
  assert.equal(view.current.chromeAiReady, null);
  api.stored = {
    provider: "ollama",
    addedProviders: ["ollama"],
    appEnabled: false,
  };
  await act(async () => api.storage.onChanged.emit({ provider: {} }, "sync"));
  await act(async () => new Promise((resolve) => setTimeout(resolve, 80)));
  assert.equal(view.current.provider, "ollama");
  assert.equal(view.current.appEnabled, false);
  await act(async () => finishProbe("available"));
  assert.equal(view.current.provider, "ollama");
  assert.equal(view.current.appEnabled, false);
  assert.equal(view.current.chromeAiReady, null);
});

test("concurrent settings writes keep saving until all callbacks finish", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, usePopupSettings, api, { strict: true });
  api.deferSaves = true;
  api.saves.length = 0;
  await act(async () => {
    view.current.toggleAppEnabled();
    view.current.updateHoverTranslateScope("sentence");
  });
  assert.equal(
    api.saves.length,
    2,
    "Strict Mode must not duplicate a toggle write",
  );
  assert.equal(view.current.isSaving, true);
  await view.respond(api.saves[0]);
  assert.equal(view.current.isSaving, true);
  await view.respond(api.saves[1]);
  assert.equal(view.current.isSaving, false);
});

test("page translation ignores a reply immediately after activation and blocks duplicate clicks", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, () => usePageTranslate(true), api);
  await view.respond(tabRequest(api, "getPageTranslateState"), {
    ok: true,
    active: false,
  });
  await view.until(() => !view.current.isLoading);
  await act(async () => {
    void view.current.togglePageTranslate();
    void view.current.togglePageTranslate();
  });
  const firstAction = tabRequest(api, "startVisualPageTranslate");
  assert.equal(
    api.tabMessages.filter(
      (item) => item.message.action === "startVisualPageTranslate",
    ).length,
    1,
  );
  api.activeTab = {
    id: 2,
    url: "https://second.example/article",
    active: true,
  };
  api.deferQueries = true;
  await act(async () => {
    api.tabs.onActivated.emit({ tabId: 2 });
    firstAction.callback({ ok: true, active: true, mode: "bilingual" });
  });
  assert.equal(view.current.isPageTranslateActive, false);
  await act(async () => api.queries.shift()([api.activeTab]));
  await view.respond(tabRequest(api, "getPageTranslateState", 2), {
    ok: true,
    active: false,
    mode: "translation",
  });
  await view.until(() => !view.current.isLoading);
  assert.equal(view.current.activeOrigin, "https://second.example");
  assert.equal(view.current.isPageTranslateActive, false);
  assert.equal(view.current.displayMode, "translation");
  assert.equal(view.current.isToggling, false);
  assert.equal(view.current.status, "");
});

test("same-tab navigation cannot accept an earlier page state and mode failures preserve confirmed translation", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, () => usePageTranslate(true), api);
  const previousRead = tabRequest(api, "getPageTranslateState");
  api.activeTab = { ...api.activeTab, url: "https://first.example/next" };
  await act(async () =>
    api.tabs.onUpdated.emit(1, { url: api.activeTab.url }, api.activeTab),
  );
  const currentRead = tabRequest(api, "getPageTranslateState");
  assert.notEqual(currentRead, previousRead);
  await view.respond(currentRead, { ok: true, active: true, mode: "original" });
  await view.until(() => !view.current.isLoading);
  await view.respond(previousRead, {
    ok: true,
    active: false,
    mode: "translation",
  });
  assert.equal(view.current.isPageTranslateActive, true);
  assert.equal(view.current.displayMode, "original");
  await act(async () => void view.current.changeDisplayMode("bilingual"));
  await view.respond(tabRequest(api, "setPageTranslateMode"), null);
  assert.equal(view.current.isPageTranslateActive, true);
  assert.equal(view.current.displayMode, "original");
  assert.match(view.current.status, /切换显示失败/);
});

test("narration follows the active tab and a late old action cannot pause the new page", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, () => useArticleNarration(true), api);
  await view.respond(tabRequest(api, "getArticleNarrationState"), {
    ok: true,
    state: narrationState("playing", 1),
  });
  await act(async () => {
    void view.current.toggle();
    void view.current.toggle();
  });
  const oldAction = tabRequest(api, "toggleArticleNarrationPause");
  assert.equal(
    api.tabMessages.filter(
      (item) => item.message.action === "toggleArticleNarrationPause",
    ).length,
    1,
  );
  api.activeTab = {
    id: 2,
    url: "https://second.example/article",
    active: true,
  };
  await act(async () => api.tabs.onActivated.emit({ tabId: 2 }));
  await view.respond(tabRequest(api, "getArticleNarrationState", 2), {
    ok: true,
    state: narrationState("idle"),
  });
  await view.respond(oldAction, {
    ok: true,
    state: narrationState("paused", 1),
  });
  assert.equal(view.current.state.status, "idle");
  assert.equal(view.current.isChanging, false);
  await act(async () => void view.current.toggle());
  assert.equal(tabRequest(api, "startArticleNarration", 2).tabId, 2);
});

test("active narration polls progress without overlapping reads and failed stop preserves playing state", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, () => useArticleNarration(true), api);
  await view.respond(tabRequest(api, "getArticleNarrationState"), {
    ok: true,
    state: narrationState("playing", 1),
  });
  assert.equal(view.intervals.size, 1);
  const poll = [...view.intervals.values()][0];
  await act(async () => {
    poll();
    poll();
  });
  assert.equal(
    api.tabMessages.filter(
      (item) => item.message.action === "getArticleNarrationState",
    ).length,
    2,
  );
  await view.respond(tabRequest(api, "getArticleNarrationState"), {
    ok: true,
    state: narrationState("playing", 3),
  });
  assert.equal(view.current.state.sectionIndex, 3);
  await act(async () => void view.current.stop());
  await view.respond(tabRequest(api, "stopArticleNarration"), null);
  assert.equal(view.current.state.status, "playing");
  assert.match(view.current.statusMessage, /停止朗读失败/);
  await act(async () => poll());
  await view.respond(tabRequest(api, "getArticleNarrationState"), {
    ok: true,
    state: narrationState("idle"),
  });
  assert.equal(view.intervals.size, 0);
});

test("rewrite lookup ignores the previous tab and rejects a generated result for another page", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, useCurrentPageRewrite, api);
  const oldTab = view.current.activeTab;
  const oldRead = api.backgroundMessages.at(-1);
  api.activeTab = {
    id: 2,
    url: "https://second.example/article",
    active: true,
  };
  await act(async () => api.tabs.onActivated.emit({ tabId: 2 }));
  const currentRead = api.backgroundMessages.at(-1);
  await view.respond(currentRead, { ok: true, rule: rewriteRule("second") });
  await view.respond(oldRead, { ok: true, rule: rewriteRule("first") });
  assert.equal(view.current.activeVersionLabel, "second");
  let accepted;
  await act(async () => {
    accepted = view.current.markApplied(rewriteRule("first"), null, oldTab);
  });
  assert.equal(accepted, false);
  assert.equal(view.current.activeVersionLabel, "second");
  await act(async () =>
    api.storage.onChanged.emit({ uiRewrites: {} }, "local"),
  );
  await view.respond(api.backgroundMessages.at(-1), null);
  assert.equal(
    view.current.activeVersionLabel,
    "second",
    "failed refresh retains a confirmed rule",
  );
});

test("restoring an old tab cannot overwrite the newly selected rewrite", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, useCurrentPageRewrite, api);
  await view.respond(api.backgroundMessages.at(-1), {
    ok: true,
    rule: rewriteRule("first"),
  });
  let restoring;
  await act(async () => {
    restoring = view.current.restoreOriginal();
  });
  const oldRestore = api.backgroundMessages.at(-1);
  api.activeTab = {
    id: 2,
    url: "https://second.example/article",
    active: true,
  };
  await act(async () => api.tabs.onActivated.emit({ tabId: 2 }));
  await view.respond(api.backgroundMessages.at(-1), {
    ok: true,
    rule: rewriteRule("second"),
  });
  await view.respond(oldRestore, {
    ok: true,
    rule: { ...rewriteRule("first"), activeVersionId: "original" },
  });
  assert.equal(await restoring, false);
  assert.equal(view.current.activeVersionLabel, "second");
  assert.equal(view.current.isRestoring, false);
});

test("turning off the app still allows stopping an already running page translation", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, () => usePageTranslate(false), api);
  await view.respond(tabRequest(api, "getPageTranslateState"), {
    ok: true,
    active: true,
    mode: "bilingual",
  });
  await view.until(() => !view.current.isLoading);
  await act(async () => void view.current.togglePageTranslate());
  await view.respond(tabRequest(api, "stopVisualPageTranslate"), {
    ok: true,
    active: false,
  });
  assert.equal(view.current.isPageTranslateActive, false);
  await act(async () => void view.current.togglePageTranslate());
  assert.equal(
    api.tabMessages.filter(
      (item) => item.message.action === "startVisualPageTranslate",
    ).length,
    0,
  );
  assert.match(view.current.status, /应用已关闭/);
});

test("site auto-translation blocks repeated writes and reports failure without enabling the site", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, () => usePageTranslate(true), api);
  await view.respond(tabRequest(api, "getPageTranslateState"), {
    ok: true,
    active: false,
  });
  await view.until(() => !view.current.isLoading);
  await act(async () => {
    void view.current.toggleSiteAutoTranslate();
    void view.current.toggleSiteAutoTranslate();
  });
  await view.until(() => api.backgroundMessages.length === 1);
  assert.equal(view.current.isTogglingSiteAutoTranslate, true);
  await view.respond(api.backgroundMessages[0], { ok: false });
  await view.until(() => !view.current.isTogglingSiteAutoTranslate);
  assert.equal(view.current.siteAutoTranslateEnabled, false);
  assert.match(view.current.status, /操作失败/);
  assert.equal(
    api.tabMessages.filter(
      (item) => item.message.action === "startVisualPageTranslate",
    ).length,
    0,
  );
});

test("a failed settings write remains failed when another concurrent write succeeds", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, usePopupSettings, api);
  t.mock.method(console, "error", () => {});
  api.deferSaves = true;
  api.saves.length = 0;
  await act(async () => {
    view.current.toggleAppEnabled();
    view.current.updateHoverTranslateModifierKey("alt");
  });
  await act(async () => {
    api.runtime.lastError = { message: "quota exceeded" };
    api.saves[0].callback();
    api.runtime.lastError = null;
  });
  assert.equal(view.current.saveStatusIsError, true);
  assert.equal(view.current.isSaving, true);
  assert.equal(
    view.current.appEnabled,
    false,
    "do not reload while another optimistic write is pending",
  );
  Object.assign(api.stored, api.saves[1].updates);
  await view.respond(api.saves[1]);
  assert.equal(view.current.saveStatusIsError, true);
  assert.equal(view.current.saveStatusText, "保存失败");
  assert.equal(view.current.isSaving, false);
  assert.equal(
    view.current.appEnabled,
    true,
    "reload the confirmed stored value after the batch completes",
  );
});

test("reloading the same URL invalidates a generated result for the previous document", async (t) => {
  const api = createChrome();
  const view = await mountHook(t, useCurrentPageRewrite, api);
  await view.respond(api.backgroundMessages.at(-1), {
    ok: true,
    rule: rewriteRule("before"),
  });
  const originalTab = view.current.activeTab;
  api.activeTab = { ...api.activeTab };
  await act(async () =>
    api.tabs.onUpdated.emit(1, { status: "loading" }, api.activeTab),
  );
  await view.respond(api.backgroundMessages.at(-1), {
    ok: true,
    rule: rewriteRule("after"),
  });
  let accepted;
  await act(async () => {
    accepted = view.current.markApplied(
      rewriteRule("old-generation"),
      null,
      originalTab,
    );
  });
  assert.equal(accepted, false);
  assert.equal(view.current.activeVersionLabel, "after");
});
