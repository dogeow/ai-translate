import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { UI_REWRITE_ORIGINAL_VERSION } from "../../shared/ui-rewrites.js";
import { resolveUiRewriteViewState } from "../lib/uiRewriteState.js";
import { sendBackgroundMessage } from "../lib/tabMessaging.js";
import { useActiveTab } from "./useActiveTab.js";

function isSupportedTab(tab) {
  return Boolean(tab?.id && /^https?:/.test(tab.url || ""));
}

export function useCurrentPageRewrite() {
  const {
    activeTab,
    isLoading: tabLoading,
    capture,
    isCurrent,
  } = useActiveTab();
  const [rule, setRule] = useState(null);
  const [isReading, setIsReading] = useState(true);
  const [isRestoring, setIsRestoring] = useState(false);
  const requestIdRef = useRef(0);
  const restoreRef = useRef(null);

  const reload = useCallback(async () => {
    const context = capture();
    const requestId = ++requestIdRef.current;
    if (!isSupportedTab(context.tab)) {
      setRule(null);
      setIsReading(false);
      return null;
    }
    setIsReading(true);
    const response = await sendBackgroundMessage({
      action: "getUiRewriteForUrl",
      url: context.tab.url,
    });
    if (!isCurrent(context) || requestId !== requestIdRef.current) return null;
    // A failed refresh should preserve the last confirmed rule for this page.
    if (response?.ok) setRule(response.rule || null);
    setIsReading(false);
    return response?.ok ? response.rule || null : null;
  }, [capture, isCurrent]);

  useEffect(() => {
    requestIdRef.current += 1;
    restoreRef.current = null;
    setIsRestoring(false);
    setIsReading(false);
    setRule(null);
    void reload();
  }, [activeTab, reload]);

  useEffect(() => {
    function handleStorageChanged(changes, areaName) {
      if (areaName === "local" && "uiRewrites" in changes) void reload();
    }
    chrome.storage.onChanged.addListener(handleStorageChanged);
    return () => chrome.storage.onChanged.removeListener(handleStorageChanged);
  }, [reload]);

  const viewState = useMemo(() => resolveUiRewriteViewState(rule), [rule]);

  const restoreOriginal = useCallback(async () => {
    const context = capture();
    if (!rule?.id || restoreRef.current || !context.tab) return false;
    restoreRef.current = context;
    requestIdRef.current += 1;
    setIsRestoring(true);
    const response = await sendBackgroundMessage({
      action: "setUiRewriteActiveVersion",
      ruleId: rule.id,
      versionId: UI_REWRITE_ORIGINAL_VERSION,
    });
    if (!isCurrent(context) || restoreRef.current !== context) return false;
    restoreRef.current = null;
    setIsRestoring(false);
    setIsReading(false);
    if (!response?.ok) return false;
    requestIdRef.current += 1;
    setIsReading(false);
    setRule(
      response.rule || {
        ...rule,
        activeVersionId: UI_REWRITE_ORIGINAL_VERSION,
      },
    );
    return true;
  }, [capture, isCurrent, rule]);

  const markApplied = useCallback(
    (nextRule, version, targetTab) => {
      const context = capture();
      if (!nextRule || !context.tab || !isCurrent(context)) return false;
      if (targetTab && targetTab !== context.tab) {
        return false;
      }
      requestIdRef.current += 1;
      setIsReading(false);
      setRule({
        ...nextRule,
        activeVersionId: version?.id || nextRule.activeVersionId,
      });
      return true;
    },
    [capture, isCurrent],
  );

  return {
    activeTab,
    isSupportedPage: isSupportedTab(activeTab),
    isLoading: tabLoading || isReading,
    isRestoring,
    ...viewState,
    restoreOriginal,
    markApplied,
  };
}
