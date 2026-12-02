import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate } from "node:timers/promises";
import { ALWAYS_TRANSLATE_ORIGINS_KEY } from "../shared/constants.js";
import { MENU_TOGGLE_SITE } from "../shared/utils/contextMenu.js";

test("the panel and context menu share a write queue, even if the menu tab navigates", async (t) => {
  function event() {
    return { addListener(listener) { this.listener = listener; } };
  }

  const key = ALWAYS_TRANSLATE_ORIGINS_KEY;
  const pendingWrites = [];
  const tabMessages = [];
  let origins = [];
  let tab = { id: 4, url: "https://menu.example/" };
  const chromeMock = {
    runtime: { onInstalled: event(), onMessage: event() },
    commands: { onCommand: event() },
    contextMenus: { onClicked: event() },
    storage: {
      onChanged: event(),
      sync: {
        get(_keys, callback) {
          callback({ [key]: [...origins] });
        },
        set(updates, callback) {
          pendingWrites.push(() => {
            origins = updates[key];
            callback();
          });
        },
      },
    },
    tabs: {
      get: async () => tab,
      sendMessage(_tabId, message, callback) {
        tabMessages.push(message);
        callback?.({ ok: true });
        return Promise.resolve({ ok: true });
      },
    },
  };

  const previousChrome = globalThis.chrome;
  globalThis.chrome = chromeMock;
  t.after(() => { globalThis.chrome = previousChrome; });
  await import("../background.js");

  const panel = new Promise((resolve) => {
    const keepsChannelOpen = chromeMock.runtime.onMessage.listener(
      { action: "toggleAlwaysTranslateOrigin", origin: "https://popup.example" },
      {},
      resolve,
    );
    assert.equal(keepsChannelOpen, true);
  });
  const menu = chromeMock.contextMenus.onClicked.listener(
    { menuItemId: MENU_TOGGLE_SITE },
    tab,
  );
  await setImmediate();
  assert.equal(pendingWrites.length, 1);
  pendingWrites.shift()();
  assert.equal((await panel).ok, true);

  await setImmediate();
  assert.equal(pendingWrites.length, 1);
  tab = { ...tab, url: "https://navigated.example/" };
  pendingWrites.shift()();
  await menu;

  assert.deepEqual(origins, ["https://popup.example", "https://menu.example"]);
  assert.deepEqual(tabMessages, []);
});
