import assert from "node:assert/strict";
import test from "node:test";

import { ALWAYS_TRANSLATE_ORIGINS_KEY } from "./constants.js";
import {
  addAlwaysTranslateOrigin,
  getAlwaysTranslateOrigins,
  isAlwaysTranslateOrigin,
  removeAlwaysTranslateOrigin,
  toggleAlwaysTranslateOrigin,
} from "./always-translate-origins.js";

function installStorage(t, initialOrigins, { readFailure, writeFailure } = {}) {
  const previousChrome = globalThis.chrome;
  let origins = [...initialOrigins];
  const writes = [];
  const runtime = { lastError: null };
  globalThis.chrome = {
    runtime,
    storage: {
      sync: {
        get(_keys, callback) {
          if (readFailure === "throw") throw new Error("Storage unavailable");
          runtime.lastError = readFailure
            ? { message: "Storage read failed" }
            : null;
          try {
            callback({ [ALWAYS_TRANSLATE_ORIGINS_KEY]: [...origins] });
          } finally {
            runtime.lastError = null;
          }
        },
        set(updates, callback) {
          writes.push(updates);
          if (writeFailure === "throw") throw new Error("Storage unavailable");
          runtime.lastError = writeFailure
            ? { message: "Storage quota exceeded" }
            : null;
          if (!writeFailure)
            origins = [...updates[ALWAYS_TRANSLATE_ORIGINS_KEY]];
          try {
            callback();
          } finally {
            runtime.lastError = null;
          }
        },
      },
    },
  };
  t.after(() => {
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
  });
  return { writes, getOrigins: () => origins };
}

for (const failure of ["lastError", "throw"]) {
  test(`public reads safely fall back when storage fails via ${failure}`, async (t) => {
    const storage = installStorage(t, ["https://saved.example"], {
      readFailure: failure,
    });
    assert.deepEqual(await getAlwaysTranslateOrigins(), []);
    assert.equal(
      await isAlwaysTranslateOrigin("https://saved.example/path"),
      false,
    );
    assert.deepEqual(storage.writes, []);
    assert.deepEqual(storage.getOrigins(), ["https://saved.example"]);
  });

  test(`mutations never overwrite saved origins after a ${failure} read failure`, async (t) => {
    const initialOrigins = ["https://saved.example", "https://target.example"];
    const storage = installStorage(t, initialOrigins, { readFailure: failure });
    assert.equal(await addAlwaysTranslateOrigin("https://new.example"), false);
    assert.equal(
      await removeAlwaysTranslateOrigin("https://target.example"),
      false,
    );
    assert.equal(
      (await toggleAlwaysTranslateOrigin("https://new.example")).ok,
      false,
    );
    assert.equal(
      (await toggleAlwaysTranslateOrigin("https://target.example")).ok,
      false,
    );
    assert.deepEqual(storage.writes, []);
    assert.deepEqual(storage.getOrigins(), initialOrigins);
  });

  test(`mutations report ${failure} write failures and preserve the previous enabled state`, async (t) => {
    const initialOrigins = ["https://saved.example"];
    const storage = installStorage(t, initialOrigins, {
      writeFailure: failure,
    });
    assert.equal(await addAlwaysTranslateOrigin("https://new.example"), false);
    assert.equal(
      await removeAlwaysTranslateOrigin("https://saved.example"),
      false,
    );
    assert.deepEqual(await toggleAlwaysTranslateOrigin("https://new.example"), {
      ok: false,
      enabled: false,
      origin: "https://new.example",
    });
    assert.deepEqual(
      await toggleAlwaysTranslateOrigin("https://saved.example"),
      {
        ok: false,
        enabled: true,
        origin: "https://saved.example",
      },
    );
    assert.equal(storage.writes.length, 4);
    assert.deepEqual(storage.getOrigins(), initialOrigins);
  });
}

test("successful mutations normalize origins and retain existing entries", async (t) => {
  const storage = installStorage(t, ["https://saved.example"]);
  assert.equal(
    await addAlwaysTranslateOrigin("https://new.example/path?query=1"),
    true,
  );
  assert.deepEqual(storage.getOrigins(), [
    "https://saved.example",
    "https://new.example",
  ]);
  assert.equal(
    await isAlwaysTranslateOrigin("https://new.example/other"),
    true,
  );
  assert.deepEqual(await toggleAlwaysTranslateOrigin("https://new.example"), {
    ok: true,
    enabled: false,
    origin: "https://new.example",
  });
  assert.deepEqual(await toggleAlwaysTranslateOrigin("https://new.example"), {
    ok: true,
    enabled: true,
    origin: "https://new.example",
  });
  assert.equal(
    await removeAlwaysTranslateOrigin("https://saved.example/page"),
    true,
  );
  assert.deepEqual(storage.getOrigins(), ["https://new.example"]);
});

test("already satisfied mutations and invalid origins do not write storage", async (t) => {
  const storage = installStorage(t, ["https://saved.example"]);
  assert.equal(
    await addAlwaysTranslateOrigin("https://saved.example/path"),
    true,
  );
  assert.equal(
    await removeAlwaysTranslateOrigin("https://missing.example"),
    true,
  );
  assert.equal(await addAlwaysTranslateOrigin("chrome://settings"), false);
  assert.equal(await removeAlwaysTranslateOrigin("invalid"), false);
  assert.deepEqual(await toggleAlwaysTranslateOrigin(""), {
    ok: false,
    enabled: false,
  });
  assert.deepEqual(storage.writes, []);
});

const flushTasks = () => new Promise((resolve) => setImmediate(resolve));

function installDeferredStorage(t, initialOrigins) {
  const previousChrome = globalThis.chrome;
  let origins = [...initialOrigins];
  const writes = [];
  const pendingWrites = [];
  const runtime = { lastError: null };
  globalThis.chrome = {
    runtime,
    storage: {
      sync: {
        get(_keys, callback) {
          callback({ [ALWAYS_TRANSLATE_ORIGINS_KEY]: [...origins] });
        },
        set(updates, callback) {
          writes.push(updates);
          pendingWrites.push({ updates, callback });
        },
      },
    },
  };
  function completeNextWrite(error = null) {
    const write = pendingWrites.shift();
    assert.ok(write, "expected a pending storage write");
    runtime.lastError = error ? { message: error } : null;
    if (!error) origins = [...write.updates[ALWAYS_TRANSLATE_ORIGINS_KEY]];
    try {
      write.callback();
    } finally {
      runtime.lastError = null;
    }
  }
  t.after(async () => {
    // Drain on assertion failure too, so a pending mutation cannot leak to the next test.
    while (pendingWrites.length) {
      completeNextWrite();
      await flushTasks();
    }
    if (previousChrome === undefined) delete globalThis.chrome;
    else globalThis.chrome = previousChrome;
  });
  return { writes, completeNextWrite, getOrigins: () => origins };
}

test("concurrent additions keep both origins after delayed writes", async (t) => {
  const storage = installDeferredStorage(t, ["https://saved.example"]);
  const first = addAlwaysTranslateOrigin("https://first.example");
  const second = addAlwaysTranslateOrigin("https://second.example");
  await flushTasks();
  assert.equal(storage.writes.length, 1);
  storage.completeNextWrite();
  assert.equal(await first, true);
  await flushTasks();
  assert.equal(storage.writes.length, 2);
  storage.completeNextWrite();
  assert.equal(await second, true);
  assert.deepEqual(storage.getOrigins(), [
    "https://saved.example",
    "https://first.example",
    "https://second.example",
  ]);
});

test("concurrent repeated toggles enable then disable the same origin", async (t) => {
  const storage = installDeferredStorage(t, ["https://saved.example"]);
  const first = toggleAlwaysTranslateOrigin("https://target.example");
  const second = toggleAlwaysTranslateOrigin("https://target.example");
  await flushTasks();
  assert.equal(storage.writes.length, 1);
  storage.completeNextWrite();
  assert.deepEqual(await first, {
    ok: true,
    enabled: true,
    origin: "https://target.example",
  });
  await flushTasks();
  storage.completeNextWrite();
  assert.deepEqual(await second, {
    ok: true,
    enabled: false,
    origin: "https://target.example",
  });
  assert.deepEqual(storage.getOrigins(), ["https://saved.example"]);
});

test("a removal waits for an earlier addition and retains its new origin", async (t) => {
  const storage = installDeferredStorage(t, ["https://saved.example"]);
  const added = addAlwaysTranslateOrigin("https://new.example");
  const removed = removeAlwaysTranslateOrigin("https://saved.example");
  await flushTasks();
  assert.equal(storage.writes.length, 1);
  storage.completeNextWrite();
  assert.equal(await added, true);
  await flushTasks();
  storage.completeNextWrite();
  assert.equal(await removed, true);
  assert.deepEqual(storage.getOrigins(), ["https://new.example"]);
});

test("a failed write releases the next queued mutation", async (t) => {
  const storage = installDeferredStorage(t, ["https://saved.example"]);
  const failed = toggleAlwaysTranslateOrigin("https://failed.example");
  const next = addAlwaysTranslateOrigin("https://next.example");
  await flushTasks();
  assert.equal(storage.writes.length, 1);
  storage.completeNextWrite("Storage quota exceeded");
  assert.deepEqual(await failed, {
    ok: false,
    enabled: false,
    origin: "https://failed.example",
  });
  await flushTasks();
  assert.equal(storage.writes.length, 2);
  storage.completeNextWrite();
  assert.equal(await next, true);
  assert.deepEqual(storage.getOrigins(), [
    "https://saved.example",
    "https://next.example",
  ]);
});
