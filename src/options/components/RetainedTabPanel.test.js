import assert from "node:assert/strict";
import test from "node:test";
import { act, createElement, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { JSDOM } from "jsdom";
import { RetainedTabPanel } from "./RetainedTabPanel.js";

test("tab content loads only on first visit and keeps its draft when hidden", async () => {
  const dom = new JSDOM('<div id="root"></div>');
  const previous = new Map();
  for (const [key, value] of Object.entries({
    window: dom.window,
    document: dom.window.document,
    IS_REACT_ACT_ENVIRONMENT: true,
  })) {
    previous.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value,
    });
  }
  const root = createRoot(dom.window.document.getElementById("root"));
  const loads = [];
  const cleanups = [];
  const edit = new Map();
  function Content({ name }) {
    const [draft, setDraft] = useState("");
    useEffect(() => {
      loads.push(name);
      edit.set(name, setDraft);
      return () => {
        cleanups.push(name);
      };
    }, [name]);
    return createElement("input", {
      "aria-label": `${name} draft`,
      value: draft,
      onChange: (event) => setDraft(event.target.value),
    });
  }
  function Tabs({ activeTab }) {
    return createElement(
      "div",
      null,
      ["home", "logs", "word-learning"].map((name) =>
        createElement(
          RetainedTabPanel,
          {
            key: name,
            id: `panel-${name}`,
            active: activeTab === name,
            role: "tabpanel",
            "aria-labelledby": `tab-${name}`,
          },
          createElement(Content, { name }),
        ),
      ),
    );
  }
  const renderTab = async (activeTab) => {
    await act(async () => root.render(createElement(Tabs, { activeTab })));
  };
  try {
    await renderTab("home");
    assert.deepEqual(
      loads,
      ["home"],
      "unvisited logs and vocabulary must not initialize",
    );
    assert.equal(document.querySelectorAll('[role="tabpanel"]').length, 3);
    assert.equal(document.getElementById("panel-logs").childElementCount, 0);
    assert.equal(
      document.getElementById("panel-word-learning").childElementCount,
      0,
    );

    await renderTab("logs");
    assert.deepEqual(loads, ["home", "logs"]);
    assert.equal(document.getElementById("panel-logs").hidden, false);
    await act(async () => edit.get("logs")("unsaved filter draft"));
    const logsInput = document.querySelector('[aria-label="logs draft"]');

    await renderTab("home");
    assert.equal(document.getElementById("panel-logs").hidden, true);
    assert.deepEqual(
      cleanups,
      [],
      "hiding a visited panel must not unmount its content",
    );
    await renderTab("logs");
    assert.equal(
      document.querySelector('[aria-label="logs draft"]'),
      logsInput,
    );
    assert.equal(logsInput.value, "unsaved filter draft");
    assert.deepEqual(
      loads,
      ["home", "logs"],
      "returning to a visited panel must not repeat loading",
    );
    assert.equal(
      document.getElementById("panel-word-learning").childElementCount,
      0,
    );

    await renderTab("word-learning");
    assert.deepEqual(loads, ["home", "logs", "word-learning"]);
    await act(async () => root.unmount());
    assert.deepEqual(cleanups.sort(), ["home", "logs", "word-learning"].sort());
  } finally {
    await act(async () => root.unmount());
    dom.window.close();
    for (const [key, descriptor] of previous) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  }
});
