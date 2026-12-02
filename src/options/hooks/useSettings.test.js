import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement, StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { useSettings } from "./useSettings.js";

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

test("saving a field leaves settings changed elsewhere after opening the page intact", async () => {
  const stored = { provider: "ollama", autoTranslateMode: "hotkey", translateTargetLang: "Chinese" };
  const hook = await mountHook(useSettings, {
    runtime: {},
    storage: {
      sync: {
        get: (_keys, callback) => callback({ ...stored }),
        set: (updates, callback) => {
          Object.assign(stored, updates);
          callback();
        },
      },
    },
  });
  try {
    await act(async () => hook.current.loadSettings());
    stored.autoTranslateMode = "hover";
    await act(async () => hook.current.updateSettings({ translateTargetLang: "Japanese" }, "now"));
    assert.equal(stored.autoTranslateMode, "hover");
    assert.equal(stored.translateTargetLang, "Japanese");
  } finally {
    await hook.cleanup();
  }
});
