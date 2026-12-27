import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { useSettings } from "./useSettings.js";
import { useAiRequestLogs } from "./useAiRequestLogs.js";
import { useTranslationCache } from "./useTranslationCache.js";
import {
  AI_REQUEST_LOG_STORAGE_KEY,
  TRANSLATION_CACHE_STORAGE_KEY,
} from "../../shared/constants.js";

async function mountHook(useHook, chromeMock, { strict = false } = {}) {
  const dom = new JSDOM('<div id="root"></div>');
  const previous = new Map();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    chrome: chromeMock,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
  const timers = new Map();
  let timerId = 0;
  dom.window.setTimeout = (callback, delay) => {
    const id = ++timerId;
    timers.set(id, { callback, delay });
    return id;
  };
  dom.window.clearTimeout = (id) => timers.delete(id);
  let current;
  function Probe() {
    current = useHook();
    return null;
  }
  const root = createRoot(dom.window.document.getElementById("root"));
  await act(async () => {
    root.render(
      strict
        ? createElement(StrictMode, null, createElement(Probe))
        : createElement(Probe),
    );
  });
  return {
    get current() {
      return current;
    },
    async runTimers(delay) {
      await act(async () => {
        for (const [id, timer] of [...timers]) {
          if (timer.delay !== delay) continue;
          timers.delete(id);
          timer.callback();
        }
      });
    },
    async cleanup() {
      await act(async () => root.unmount());
      dom.window.close();
      for (const [key, descriptor] of previous) {
        if (descriptor) Object.defineProperty(globalThis, key, descriptor);
        else delete globalThis[key];
      }
    },
  };
}

test("an immediate settings save cannot be reverted by an older debounce", async () => {
  const writes = [];
  const hook = await mountHook(useSettings, {
    runtime: {},
    storage: {
      sync: {
        set: (value, callback) => {
          writes.push(value);
          callback();
        },
      },
    },
  });
  try {
    await act(async () =>
      hook.current.updateSettings({ ollamaModel: "new-model" }, "debounced"),
    );
    await act(async () =>
      hook.current.updateSettings({ translateTargetLang: "Japanese" }, "now"),
    );
    await hook.runTimers(500);
    assert.equal(writes.at(-1).ollamaModel, "new-model");
    assert.equal(writes.at(-1).translateTargetLang, "Japanese");
    assert.equal(writes.length, 1);
  } finally {
    await hook.cleanup();
  }
});

test("settings writes stay ordered, deduplicate repeated saves and recover after failure", async () => {
  const writes = [];
  const callbacks = [];
  const chromeMock = {
    runtime: {},
    storage: {
      sync: {
        set: (value, callback) => {
          writes.push(value);
          callbacks.push(callback);
        },
      },
    },
  };
  const hook = await mountHook(useSettings, chromeMock);
  try {
    let firstSave;
    let duplicateSave;
    let lastSave;
    await act(async () => {
      firstSave = hook.current.persistSettings({ ollamaModel: "first" });
      firstSave.catch(() => {});
      duplicateSave = hook.current.persistSettings({ ollamaModel: "last" });
      lastSave = hook.current.persistSettings({ ollamaModel: "last" });
    });
    assert.equal(
      writes.length,
      1,
      "a new write must wait for the pending storage callback",
    );
    await act(async () => {
      chromeMock.runtime.lastError = { message: "quota exceeded" };
      callbacks.shift()();
      delete chromeMock.runtime.lastError;
    });
    await assert.rejects(firstSave, /quota exceeded/);
    assert.equal(
      writes.length,
      2,
      "a failed save must not block the next edit",
    );
    await act(async () => callbacks.shift()());
    await Promise.all([duplicateSave, lastSave]);
    assert.equal(writes.at(-1).ollamaModel, "last");
    assert.equal(
      writes.length,
      2,
      "identical queued snapshots need only one write",
    );
  } finally {
    await hook.cleanup();
  }
});

test("settings updates compose synchronously and save once under StrictMode", async () => {
  const writes = [];
  const hook = await mountHook(
    useSettings,
    {
      runtime: {},
      storage: {
        sync: {
          set: (value, callback) => {
            writes.push(value);
            callback();
          },
        },
      },
    },
    { strict: true },
  );
  try {
    await act(async () => {
      hook.current.updateSettings({ ollamaModel: "composed" });
      hook.current.updateSettings(
        (previous) => ({ ...previous, translateTargetLang: "Japanese" }),
        "now",
      );
      assert.equal(hook.current.settingsRef.current.ollamaModel, "composed");
      assert.equal(
        hook.current.settingsRef.current.translateTargetLang,
        "Japanese",
      );
    });
    assert.equal(writes.length, 1);
    assert.equal(writes[0].ollamaModel, "composed");
  } finally {
    await hook.cleanup();
  }
});

const collectionCases = [
  {
    label: "AI logs",
    useHook: useAiRequestLogs,
    key: AI_REQUEST_LOG_STORAGE_KEY,
    list: "logs",
    refresh: "refreshLogs",
    clear: "clearLogs",
    entry: (id) => ({ id, requestTimestamp: 1, requestContent: id }),
  },
  {
    label: "translation cache",
    useHook: useTranslationCache,
    key: TRANSLATION_CACHE_STORAGE_KEY,
    list: "entries",
    refresh: "refreshEntries",
    clear: "clearEntries",
    entry: (id) => ({
      id,
      original: id,
      translation: `translated ${id}`,
      updatedAt: "2026-10-04",
    }),
  },
];

for (const scenario of collectionCases) {
  test(`${scenario.label}: a storage event wins over an older pending read`, async () => {
    const reads = [];
    const listeners = new Set();
    const hook = await mountHook(scenario.useHook, {
      runtime: {},
      storage: {
        local: { get: (key, callback) => reads.push(callback) },
        onChanged: {
          addListener: (listener) => listeners.add(listener),
          removeListener: (listener) => listeners.delete(listener),
        },
      },
    });
    try {
      await act(async () => {
        for (const listener of listeners)
          listener(
            { [scenario.key]: { newValue: [scenario.entry("new")] } },
            "local",
          );
        reads.shift()({ [scenario.key]: [scenario.entry("old")] });
      });
      assert.equal(hook.current[scenario.list][0].id, "new");
      assert.equal(hook.current.loading, false);
    } finally {
      await hook.cleanup();
    }
  });

  test(`${scenario.label}: clearing invalidates a pending refresh and retains newer events`, async () => {
    const reads = [];
    const removes = [];
    const listeners = new Set();
    const hook = await mountHook(scenario.useHook, {
      runtime: {},
      storage: {
        local: {
          get: (key, callback) => reads.push(callback),
          remove: (key, callback) => removes.push(callback),
        },
        onChanged: {
          addListener: (listener) => listeners.add(listener),
          removeListener: (listener) => listeners.delete(listener),
        },
      },
    });
    try {
      await act(async () =>
        reads.shift()({ [scenario.key]: [scenario.entry("initial")] }),
      );
      let refresh;
      let clear;
      await act(async () => {
        refresh = hook.current[scenario.refresh]();
        clear = hook.current[scenario.clear]();
      });
      await act(async () => removes.shift()());
      assert.equal(hook.current[scenario.list].length, 0);
      await act(async () =>
        reads.shift()({ [scenario.key]: [scenario.entry("old")] }),
      );
      await Promise.all([refresh, clear]);
      assert.equal(hook.current[scenario.list].length, 0);

      await act(async () => {
        clear = hook.current[scenario.clear]();
      });
      await act(async () => {
        for (const listener of listeners)
          listener(
            { [scenario.key]: { newValue: [scenario.entry("after-clear")] } },
            "local",
          );
        removes.shift()();
      });
      await clear;
      assert.equal(hook.current[scenario.list][0].id, "after-clear");
    } finally {
      await hook.cleanup();
    }
  });

  test(`${scenario.label}: stale read errors are ignored and failed clearing preserves records`, async () => {
    const reads = [];
    const removes = [];
    const listeners = new Set();
    const chromeMock = {
      runtime: {},
      storage: {
        local: {
          get: (key, callback) => reads.push(callback),
          remove: (key, callback) => removes.push(callback),
        },
        onChanged: {
          addListener: (listener) => listeners.add(listener),
          removeListener: (listener) => listeners.delete(listener),
        },
      },
    };
    const hook = await mountHook(scenario.useHook, chromeMock);
    try {
      await act(async () =>
        reads.shift()({ [scenario.key]: [scenario.entry("initial")] }),
      );
      let older;
      let newer;
      await act(async () => {
        older = hook.current[scenario.refresh]();
        newer = hook.current[scenario.refresh]();
      });
      assert.equal(hook.current.loading, true);
      await act(async () =>
        reads.pop()({ [scenario.key]: [scenario.entry("newest")] }),
      );
      await act(async () => {
        chromeMock.runtime.lastError = { message: "stale read failure" };
        reads.shift()({});
        delete chromeMock.runtime.lastError;
      });
      await Promise.all([older, newer]);
      assert.equal(hook.current[scenario.list][0].id, "newest");
      assert.equal(hook.current.error, "");
      assert.equal(hook.current.loading, false);

      let clear;
      await act(async () => {
        clear = hook.current[scenario.clear]();
      });
      await act(async () => {
        chromeMock.runtime.lastError = { message: "cannot remove" };
        removes.shift()();
        delete chromeMock.runtime.lastError;
      });
      await clear;
      assert.equal(hook.current[scenario.list][0].id, "newest");
      assert.equal(hook.current.error, "cannot remove");
      assert.equal(hook.current.loading, false);
      await act(async () => {
        for (const listener of listeners)
          listener(
            { [scenario.key]: { newValue: [scenario.entry("live")] } },
            "local",
          );
      });
      assert.equal(hook.current.error, "");
      assert.equal(hook.current[scenario.list][0].id, "live");
    } finally {
      await hook.cleanup();
    }
  });
}
