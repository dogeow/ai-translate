import { useCallback, useEffect, useRef, useState } from "react";
import { queryActiveTab } from "../lib/tabMessaging.js";

/** Bind requests to the displayed document, including navigation within a tab. */
export function useActiveTab() {
  const [activeTab, setActiveTab] = useState(null);
  const [isLoading, setIsLoading] = useState(true);
  const contextRef = useRef({ revision: 0, tab: null });
  const mountedRef = useRef(false);

  const capture = useCallback(() => contextRef.current, []);
  const isCurrent = useCallback((context) => {
    return mountedRef.current && context === contextRef.current;
  }, []);

  const refresh = useCallback(async () => {
    // Invalidate synchronously: old replies must be ignored even while query
    // is still resolving the newly activated tab.
    const context = {
      revision: contextRef.current.revision + 1,
      tab: null,
    };
    contextRef.current = context;
    setActiveTab(null);
    setIsLoading(true);
    const tab = await queryActiveTab();
    if (!isCurrent(context)) return;
    context.tab = tab;
    setActiveTab(tab);
    setIsLoading(false);
  }, [isCurrent]);

  useEffect(() => {
    mountedRef.current = true;
    function onActivated() {
      void refresh();
    }
    function onUpdated(_tabId, changeInfo, tab) {
      if (
        tab?.active &&
        (changeInfo.url ||
          changeInfo.status === "loading" ||
          changeInfo.status === "complete")
      ) {
        void refresh();
      }
    }
    void refresh();
    chrome.tabs.onActivated?.addListener(onActivated);
    chrome.tabs.onUpdated?.addListener(onUpdated);
    return () => {
      mountedRef.current = false;
      chrome.tabs.onActivated?.removeListener(onActivated);
      chrome.tabs.onUpdated?.removeListener(onUpdated);
    };
  }, [refresh]);

  return { activeTab, isLoading, capture, isCurrent, refresh };
}
