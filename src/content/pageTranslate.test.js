import assert from "node:assert/strict";
import test from "node:test";
import { JSDOM } from "jsdom";

import { isChineseIdentifierText } from "../shared/translation-language.js";
import { createVisualPageTranslator } from "./pageTranslate.js";

function installDom(html) {
  const dom = new JSDOM(html, {
    pretendToBeVisual: true,
    url: "https://example.com/",
  });
  const previousGlobals = {};
  const domGlobals = {
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    MutationObserver: dom.window.MutationObserver,
    Node: dom.window.Node,
    NodeFilter: dom.window.NodeFilter,
    window: dom.window,
  };

  Object.entries(domGlobals).forEach(([key, value]) => {
    previousGlobals[key] = globalThis[key];
    globalThis[key] = value;
  });
  Object.defineProperty(dom.window, "innerHeight", {
    configurable: true,
    value: 800,
  });
  Object.defineProperty(dom.window, "innerWidth", {
    configurable: true,
    value: 1200,
  });
  dom.window.getComputedStyle = () => ({
    display: "block",
    opacity: "1",
    visibility: "visible",
  });
  dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({
    bottom: 40,
    height: 20,
    left: 0,
    right: 300,
    top: 20,
    width: 300,
  });

  return () => {
    dom.window.close();
    Object.entries(previousGlobals).forEach(([key, value]) => {
      if (value === undefined) {
        delete globalThis[key];
      } else {
        globalThis[key] = value;
      }
    });
  };
}

async function waitFor(assertion, timeoutMs = 2000) {
  const startedAt = Date.now();
  let lastError = null;

  while (Date.now() - startedAt < timeoutMs) {
    try {
      return assertion();
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }

  throw lastError || new Error("waitFor timeout");
}

function createTranslator(overrides = {}) {
  return createVisualPageTranslator({
    requestChunkTranslation: async (text) => ({
      ok: true,
      translation: `translated:${text}`,
    }),
    onStatusMessage() {},
    shouldSkipText: isChineseIdentifierText,
    isUiElement: () => false,
    initialOptions: {
      batchChars: 128,
      maxConcurrent: 1,
      translationContext: "Chinese",
    },
    ...overrides,
  });
}

test("page content and native button text are translated while protected text is skipped", async () => {
  const cleanupDom = installDom(`
    <body>
      <p id="content">中文内容</p>
      <code id="code">代码内容</code>
      <button id="button">按钮文字</button>
      <a id="link" href="/destination">链接文字</a>
      <p id="identifier">版本2026</p>
    </body>
  `);
  const translator = createTranslator();

  try {
    translator.start();
    await waitFor(() => {
      assert.equal(
        document.querySelector("#content .ollama-pt-trans")?.textContent,
        "translated:中文内容",
      );
      assert.equal(
        document.querySelector("#button .ollama-pt-trans")?.textContent,
        "translated:按钮文字",
      );
    });

    assert.equal(document.querySelector("#code .ollama-pt-wrap"), null);
    assert.equal(document.querySelector("#link .ollama-pt-wrap"), null);
    assert.equal(document.querySelector("#identifier .ollama-pt-wrap"), null);
  } finally {
    translator.stop();
    cleanupDom();
  }
});

function assertControlTranslation(selector, originalText) {
  const wrapper = document.querySelector(`${selector} .ollama-pt-wrap`);
  assert.ok(wrapper, `expected translated control text in ${selector}`);
  assert.equal(wrapper.classList.contains("ollama-pt-control-text"), true);
  const original = wrapper.querySelector(".ollama-pt-orig");
  const translated = wrapper.querySelector(".ollama-pt-trans");
  assert.equal(original.textContent, originalText);
  assert.equal(translated.textContent, `translated:${originalText}`);
  assert.equal(original.classList.contains("ollama-pt-control-text"), false);
  assert.equal(translated.classList.contains("ollama-pt-control-text"), false);
}

test("native labels translate nested text without changing answers or label activation", async () => {
  const cleanupDom = installDom(`
    <body><form id="survey">
      <label id="nested-label"><input id="nested-checkbox" type="checkbox" role="checkbox" name="multiple" value="checkbox-token" checked><span class="rich-text"><strong>Choice with emphasis</strong></span></label>
      <input id="outside-radio" type="radio" role="radio" name="single" value="radio-token">
      <label id="outside-label" for="outside-radio"><strong>External radio label</strong></label>
      <input id="selected-radio" type="radio" name="single" value="selected-token" checked>
      <input id="record" type="hidden" name="record" value="record-token">
    </form></body>
  `);
  const translator = createTranslator();
  const form = document.querySelector("#survey");
  const inputs = Array.from(form.querySelectorAll("input"));
  const labels = Array.from(form.querySelectorAll("label"));
  const richText = document.querySelector("#nested-label .rich-text");
  const emphasizedText = richText.querySelector("strong");
  const originalAnswers = Array.from(new window.FormData(form).entries());
  const snapshots = inputs.map((input) => ({
    id: input.id,
    name: input.name,
    type: input.type,
    value: input.value,
    checked: input.checked,
  }));
  const changes = [];
  inputs.forEach((input) => {
    input.addEventListener("change", () => changes.push(input.id));
  });

  try {
    translator.start();
    await waitFor(() =>
      assertControlTranslation("#nested-label", "Choice with emphasis"),
    );
    assertControlTranslation("#outside-label", "External radio label");
    labels.forEach((label) =>
      assert.equal(document.getElementById(label.id), label),
    );
    assert.equal(document.querySelector("#nested-label .rich-text"), richText);
    assert.equal(richText.querySelector("strong"), emphasizedText);
    inputs.forEach((input, index) => {
      const snapshot = snapshots[index];
      assert.equal(document.getElementById(snapshot.id), input);
      assert.equal(input.name, snapshot.name);
      assert.equal(input.type, snapshot.type);
      assert.equal(input.value, snapshot.value);
      assert.equal(input.checked, snapshot.checked);
    });
    assert.equal(
      document.querySelector("#outside-label").htmlFor,
      "outside-radio",
    );
    assert.deepEqual(
      Array.from(new window.FormData(form).entries()),
      originalAnswers,
    );
    assert.deepEqual(changes, []);

    document.querySelector("#nested-label .ollama-pt-trans").click();
    assert.equal(document.querySelector("#nested-checkbox").checked, false);
    document.querySelector("#outside-label .ollama-pt-trans").click();
    assert.equal(document.querySelector("#outside-radio").checked, true);
    assert.equal(document.querySelector("#selected-radio").checked, false);
    assert.deepEqual(changes, ["nested-checkbox", "outside-radio"]);
    assert.equal(new window.FormData(form).get("single"), "radio-token");
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("ARIA radio and checkbox text translates without replacing controls or listeners", async () => {
  const cleanupDom = installDom(`
    <body>
      <div id="custom-radio" role="radio" tabindex="0" aria-checked="false"><span>Custom radio choice</span></div>
      <div id="custom-checkbox" role="checkbox" tabindex="0" aria-checked="false"><strong>Custom checkbox choice</strong></div>
    </body>
  `);
  const translator = createTranslator();
  const controls = [
    document.querySelector("#custom-radio"),
    document.querySelector("#custom-checkbox"),
  ];
  const events = [];
  controls.forEach((control) => {
    control.addEventListener("click", (event) => {
      assert.equal(event.currentTarget, control);
      events.push(control.id);
      control.setAttribute("aria-checked", "true");
    });
  });

  try {
    translator.start();
    await waitFor(() =>
      assertControlTranslation("#custom-radio", "Custom radio choice"),
    );
    assertControlTranslation("#custom-checkbox", "Custom checkbox choice");
    controls.forEach((control) => {
      assert.equal(document.getElementById(control.id), control);
      assert.equal(control.getAttribute("aria-checked"), "false");
      assert.equal(control.tabIndex, 0);
    });
    assert.deepEqual(events, []);
    controls.forEach((control) =>
      control.querySelector(".ollama-pt-trans").click(),
    );
    assert.deepEqual(events, ["custom-radio", "custom-checkbox"]);
    controls.forEach((control) =>
      assert.equal(control.getAttribute("aria-checked"), "true"),
    );
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("native buttons including explicit button roles translate and retain their click behavior", async () => {
  const cleanupDom = installDom(`
    <body>
      <button id="next-button" type="button" name="navigation" value="next-token"><span>Next page</span></button>
      <button id="role-button" type="button" role="button" name="continue" value="continue-token"><strong>Continue survey</strong></button>
    </body>
  `);
  const translator = createTranslator();
  const buttons = [
    document.querySelector("#next-button"),
    document.querySelector("#role-button"),
  ];
  const snapshots = buttons.map((button) => ({
    name: button.name,
    value: button.value,
    type: button.type,
    disabled: button.disabled,
  }));
  const clicks = [];
  buttons.forEach((button) =>
    button.addEventListener("click", (event) => {
      assert.equal(event.currentTarget, button);
      clicks.push(button.id);
    }),
  );

  try {
    translator.start();
    await waitFor(() => assertControlTranslation("#next-button", "Next page"));
    assertControlTranslation("#role-button", "Continue survey");
    buttons.forEach((button, index) => {
      assert.equal(document.getElementById(button.id), button);
      assert.equal(button.name, snapshots[index].name);
      assert.equal(button.value, snapshots[index].value);
      assert.equal(button.type, snapshots[index].type);
      assert.equal(button.disabled, snapshots[index].disabled);
    });
    assert.deepEqual(clicks, []);
    buttons.forEach((button) =>
      button.querySelector(".ollama-pt-trans").click(),
    );
    assert.deepEqual(clicks, ["next-button", "role-button"]);
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("form input data, explicit opt-outs and other protected content remain untouched", async () => {
  const cleanupDom = installDom(`
    <body>
      <p id="article">Translate this content</p>
      <label id="opt-out" data-no-translate><strong>Keep this label</strong></label>
      <code id="code"><strong>Keep nested code</strong></code>
      <div id="editable" contenteditable="true"><span>User draft content</span></div>
      <a id="link" href="/destination"><span>Keep this link</span></a>
      <div id="custom-button" role="button"><span>Keep this custom button</span></div>
      <input id="answer" name="answer" type="text" value="User answer" placeholder="Enter answer">
      <textarea id="essay" name="essay" placeholder="Enter essay">User essay</textarea>
      <select id="options" name="choice"><option selected>Original answer token</option></select>
    </body>
  `);
  const requestedTexts = [];
  const translator = createTranslator({
    requestChunkTranslation: async (text) => {
      requestedTexts.push(text);
      return { ok: true, translation: `translated:${text}` };
    },
  });
  const answer = document.querySelector("#answer");
  const essay = document.querySelector("#essay");
  const options = document.querySelector("#options");

  try {
    translator.start();
    await waitFor(() =>
      assert.equal(
        document.querySelector("#article .ollama-pt-trans")?.textContent,
        "translated:Translate this content",
      ),
    );
    assert.deepEqual(requestedTexts, ["Translate this content"]);
    assert.equal(
      document
        .querySelector("#article .ollama-pt-wrap")
        .classList.contains("ollama-pt-control-text"),
      false,
    );
    for (const id of [
      "opt-out",
      "code",
      "editable",
      "link",
      "custom-button",
      "answer",
      "essay",
      "options",
    ]) {
      assert.equal(document.querySelector(`#${id} .ollama-pt-wrap`), null);
    }
    assert.equal(document.querySelector("#answer"), answer);
    assert.equal(answer.value, "User answer");
    assert.equal(answer.placeholder, "Enter answer");
    assert.equal(answer.name, "answer");
    assert.equal(answer.type, "text");
    assert.equal(document.querySelector("#essay"), essay);
    assert.equal(essay.value, "User essay");
    assert.equal(essay.placeholder, "Enter essay");
    assert.equal(document.querySelector("#options"), options);
    assert.equal(options.value, "Original answer token");
    assert.equal(options.options[0].textContent, "Original answer token");
    assert.equal(options.options[0].selected, true);
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("a target-language switch discards an older in-flight response", async () => {
  const cleanupDom = installDom("<body><p id='content'>中文内容</p></body>");
  let resolveFirstRequest;
  let requestCount = 0;
  const translator = createTranslator({
    requestChunkTranslation: async () => {
      requestCount += 1;
      if (requestCount === 1) {
        return new Promise((resolve) => {
          resolveFirstRequest = resolve;
        });
      }
      return { ok: true, translation: "fresh translation" };
    },
  });

  try {
    translator.start();
    await waitFor(() => assert.equal(requestCount, 1));
    translator.updateOptions({ translationContext: "English" });
    resolveFirstRequest({ ok: true, translation: "stale translation" });

    await waitFor(() => {
      assert.equal(
        document.querySelector("#content .ollama-pt-trans")?.textContent,
        "fresh translation",
      );
    });
    assert.equal(requestCount, 2);
    assert.equal(
      document.body.textContent.includes("stale translation"),
      false,
    );
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("stopping page translation discards an in-flight response", async () => {
  const cleanupDom = installDom("<body><p id='content'>中文内容</p></body>");
  let resolveRequest;
  let requestCount = 0;
  const translator = createTranslator({
    requestChunkTranslation: async () => {
      requestCount += 1;
      return new Promise((resolve) => {
        resolveRequest = resolve;
      });
    },
  });

  try {
    translator.start();
    await waitFor(() => assert.equal(requestCount, 1));
    translator.stop();
    resolveRequest({ ok: true, translation: "late translation" });
    await new Promise((resolve) => setTimeout(resolve, 40));

    assert.equal(document.querySelector("#content .ollama-pt-wrap"), null);
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("translation cache is reused within a context and isolated after switching", async () => {
  const cleanupDom = installDom("<body><p>中文内容</p></body>");
  let requestCount = 0;
  const translator = createTranslator({
    requestChunkTranslation: async () => {
      requestCount += 1;
      return {
        ok: true,
        translation: requestCount === 1 ? "first context" : "second context",
      };
    },
  });

  try {
    translator.start();
    await waitFor(() =>
      assert.equal(document.querySelectorAll(".ollama-pt-wrap").length, 1),
    );

    document.body.insertAdjacentHTML("beforeend", "<p>中文内容</p>");
    await waitFor(() =>
      assert.equal(document.querySelectorAll(".ollama-pt-wrap").length, 2),
    );
    assert.equal(requestCount, 1);

    translator.updateOptions({ translationContext: "English" });
    document.body.insertAdjacentHTML("beforeend", "<p>中文内容</p>");
    await waitFor(() =>
      assert.equal(document.querySelectorAll(".ollama-pt-wrap").length, 3),
    );
    assert.equal(requestCount, 2);
    assert.equal(
      document.querySelectorAll(".ollama-pt-trans")[2].textContent,
      "second context",
    );
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("switching original, translation, and bilingual modes preserves translated content", async () => {
  const cleanupDom = installDom("<body><p id='content'>中文内容</p></body>");
  let requestCount = 0;
  const translator = createTranslator({
    requestChunkTranslation: async (text) => {
      requestCount += 1;
      return { ok: true, translation: `saved:${text}` };
    },
  });

  try {
    translator.start();
    await waitFor(() => {
      assert.equal(
        document.querySelector("#content .ollama-pt-trans")?.textContent,
        "saved:中文内容",
      );
    });
    assert.equal(requestCount, 1);

    for (const mode of ["original", "translation", "bilingual"]) {
      translator.setDisplayMode(mode);
      assert.equal(translator.getDisplayMode(), mode);
      assert.equal(
        document.documentElement.classList.contains(`ollama-pt-mode-${mode}`),
        true,
      );
      assert.equal(
        document.querySelector("#content .ollama-pt-orig")?.textContent,
        "中文内容",
      );
      assert.equal(
        document.querySelector("#content .ollama-pt-trans")?.textContent,
        "saved:中文内容",
      );
      assert.equal(requestCount, 1);
    }
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("restarting after a rate limit releases queued nodes for translation", async () => {
  const cleanupDom = installDom(`
    <body>
      <p id="first">First paragraph with enough characters to fill the batch.</p>
      <p id="second">Second paragraph with enough characters to fill the batch.</p>
      <p id="third">Third paragraph with enough characters to fill the batch.</p>
    </body>
  `);
  let requestCount = 0;
  const translator = createTranslator({
    initialOptions: { batchChars: 32 },
    requestChunkTranslation: async (text) => {
      requestCount += 1;
      if (requestCount === 1) {
        return { ok: false, error: "429 rate limit" };
      }
      return { ok: true, translation: `translated:${text}` };
    },
  });

  try {
    translator.start();
    await waitFor(() => assert.equal(translator.isActive(), false));
    assert.equal(
      document.querySelector(".ollama-page-translate-pending"),
      null,
    );

    translator.start();
    await waitFor(() => {
      assert.equal(document.querySelectorAll(".ollama-pt-wrap").length, 2);
    });
    assert.equal(requestCount, 3);
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("duplicate texts in one batch are requested once and applied to every node", async () => {
  const cleanupDom = installDom(
    "<body><p>Hello world</p><p>Hello world</p><p>Hello world</p></body>",
  );
  const chunkRequests = [];
  const batchRequests = [];
  const translator = createTranslator({
    requestChunkTranslation: async (text) => {
      chunkRequests.push(text);
      return { ok: true, translation: "你好世界" };
    },
    requestBatchTranslation: async (texts) => {
      batchRequests.push(texts);
      return { ok: true, translations: texts.map(() => "你好世界") };
    },
  });

  try {
    translator.start();
    await waitFor(() =>
      assert.equal(document.querySelectorAll(".ollama-pt-wrap").length, 3),
    );
    assert.deepEqual(chunkRequests, ["Hello world"]);
    assert.deepEqual(batchRequests, []);
    assert.deepEqual(
      Array.from(
        document.querySelectorAll(".ollama-pt-trans"),
        (node) => node.textContent,
      ),
      ["你好世界", "你好世界", "你好世界"],
    );
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("deduplicated batch translations are mapped back to the original node order", async () => {
  const cleanupDom = installDom(
    "<body><p>Hello world</p><p>Goodbye world</p><p>Hello world</p><p>Goodbye world</p></body>",
  );
  const batchRequests = [];
  const translator = createTranslator({
    requestBatchTranslation: async (texts) => {
      batchRequests.push(texts);
      return {
        ok: true,
        translations: texts.map((text) =>
          text === "Hello world" ? "你好世界" : "再见世界",
        ),
      };
    },
  });

  try {
    translator.start();
    await waitFor(() =>
      assert.equal(document.querySelectorAll(".ollama-pt-wrap").length, 4),
    );
    assert.deepEqual(batchRequests, [["Goodbye world", "Hello world"]]);
    assert.deepEqual(
      Array.from(
        document.querySelectorAll(".ollama-pt-trans"),
        (node) => node.textContent,
      ),
      ["你好世界", "再见世界", "你好世界", "再见世界"],
    );
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("a scan reads shared ancestor visibility and each text parent's bounds once", () => {
  const cleanupDom = installDom(
    `<body><main><article><section>${Array.from(
      { length: 40 },
      (_, index) => `<span>Paragraph ${index}</span>`,
    ).join("")}</section></article></main></body>`,
  );
  const styleReads = new Map();
  const rectReads = new Map();
  window.getComputedStyle = (element) => {
    styleReads.set(element, (styleReads.get(element) || 0) + 1);
    return { display: "block", opacity: "1", visibility: "visible" };
  };
  HTMLElement.prototype.getBoundingClientRect = function () {
    rectReads.set(this, (rectReads.get(this) || 0) + 1);
    return { bottom: 40, height: 20, left: 0, right: 300, top: 20, width: 300 };
  };
  const translator = createTranslator({
    requestBatchTranslation: () => new Promise(() => {}),
  });

  try {
    translator.start();
    assert.equal(styleReads.get(document.body), 1);
    assert.equal(styleReads.get(document.querySelector("section")), 1);
    for (const element of document.querySelectorAll("span")) {
      assert.equal(styleReads.get(element), 1);
      assert.equal(rectReads.get(element), 1);
    }
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("visibility is read again after a viewport change reveals a hidden section", async () => {
  const cleanupDom = installDom(
    "<body><section hidden><p>Hello world</p><p>Goodbye world</p></section></body>",
  );
  const requests = [];
  const translator = createTranslator({
    requestBatchTranslation: async (texts) => {
      requests.push(texts);
      return {
        ok: true,
        translations: texts.map((text) => `translated:${text}`),
      };
    },
  });

  try {
    translator.start();
    assert.deepEqual(requests, []);
    assert.equal(document.querySelector(".ollama-pt-wrap"), null);
    document.querySelector("section").hidden = false;
    translator.handleViewportChanged();
    await waitFor(() =>
      assert.equal(document.querySelectorAll(".ollama-pt-wrap").length, 2),
    );
    assert.deepEqual(requests, [["Goodbye world", "Hello world"]]);
  } finally {
    translator.stop();
    cleanupDom();
  }
});

test("a queued paragraph updated by the page sends only its current text", async () => {
  const gate = "A longer introductory paragraph to take the first request.";
  const cleanupDom = installDom(`<p>${gate}</p><p id="changing">Old paragraph text</p>`);
  const requests = [];
  let releaseFirst;
  const translator = createTranslator({
    initialOptions: { batchChars: 32 },
    requestChunkTranslation: async (text) => {
      requests.push(text);
      if (text === gate) await new Promise((resolve) => { releaseFirst = resolve; });
      return { ok: true, translation: `translated:${text}` };
    },
  });
  try {
    translator.start();
    assert.deepEqual(requests, [gate]);
    document.querySelector("#changing").firstChild.data = "Updated paragraph text";
    releaseFirst();
    await waitFor(() => assert.equal(
      document.querySelector("#changing .ollama-pt-trans")?.textContent,
      "translated:Updated paragraph text",
    ));
    assert.deepEqual(requests, [gate, "Updated paragraph text"]);
  } finally {
    translator.stop();
    cleanupDom();
  }
});
