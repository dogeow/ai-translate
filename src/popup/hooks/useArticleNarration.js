import { useCallback, useEffect, useRef, useState } from "react";
import { useTemporaryMessage } from "../../shared/hooks/useTemporaryMessage.js";
import { sendTabMessage } from "../lib/tabMessaging.js";
import { useActiveTab } from "./useActiveTab.js";

const IDLE_STATE = Object.freeze({
  status: "idle",
  mode: "original",
  rate: 1,
  accent: "us",
  sectionIndex: 0,
  totalSections: 0,
  error: "",
});

export function useArticleNarration(appEnabled) {
  const {
    activeTab,
    isLoading: tabLoading,
    capture,
    isCurrent,
  } = useActiveTab();
  const [state, setState] = useState(IDLE_STATE);
  const [isReading, setIsReading] = useState(true);
  const [isChanging, setIsChanging] = useState(false);
  const pendingRef = useRef(null);
  const readingRef = useRef(null);
  const requestIdRef = useRef(0);
  const {
    message: statusMessage,
    showMessage,
    clearMessage,
  } = useTemporaryMessage(2800);
  const isLoading = tabLoading || isReading;

  const refresh = useCallback(
    async (context = capture()) => {
      if (readingRef.current?.context === context) return;
      const requestId = ++requestIdRef.current;
      if (!context.tab?.id) return;
      const reading = { context };
      readingRef.current = reading;
      try {
        const response = await sendTabMessage(context.tab.id, {
          action: "getArticleNarrationState",
        });
        if (!isCurrent(context) || requestId !== requestIdRef.current) return;
        setState(response?.ok && response.state ? response.state : IDLE_STATE);
      } finally {
        if (readingRef.current === reading) readingRef.current = null;
      }
    },
    [capture, isCurrent],
  );

  useEffect(() => {
    const context = capture();
    requestIdRef.current += 1;
    pendingRef.current = null;
    setState(IDLE_STATE);
    setIsChanging(false);
    clearMessage();
    if (!activeTab?.id) {
      setIsReading(false);
      return;
    }
    setIsReading(true);
    void refresh(context).finally(() => {
      if (isCurrent(context)) setIsReading(false);
    });
  }, [activeTab, capture, clearMessage, isCurrent, refresh]);

  useEffect(() => {
    if (state.status !== "playing" && state.status !== "paused") return;
    // The content reader progresses and can be paused from its own toolbar.
    // Only active sessions need polling; stop it when the panel is closed.
    const timer = window.setInterval(() => {
      if (!pendingRef.current && !tabLoading) void refresh();
    }, 1500);
    return () => window.clearInterval(timer);
  }, [refresh, state.status, tabLoading]);

  const toggle = useCallback(async () => {
    if (pendingRef.current || isLoading) return;
    if (!appEnabled) {
      showMessage("应用已关闭，请先开启应用。");
      return;
    }
    const context = capture();
    if (!context.tab?.id) {
      showMessage("未找到当前标签页。");
      return;
    }
    pendingRef.current = context;
    requestIdRef.current += 1;
    setIsChanging(true);
    const action =
      state.status === "playing" || state.status === "paused"
        ? "toggleArticleNarrationPause"
        : "startArticleNarration";
    const response = await sendTabMessage(context.tab.id, { action });
    if (!isCurrent(context) || pendingRef.current !== context) return;
    pendingRef.current = null;
    setIsChanging(false);
    if (!response) {
      showMessage("当前页面不支持文章朗读。");
      return;
    }
    if (response.state) setState(response.state);
    if (!response.ok)
      showMessage(response.error || "没有找到可朗读的文章内容。");
  }, [appEnabled, capture, isCurrent, isLoading, showMessage, state.status]);

  const stop = useCallback(async () => {
    if (pendingRef.current || isLoading || state.status === "idle") return;
    const context = capture();
    if (!context.tab?.id) return;
    pendingRef.current = context;
    requestIdRef.current += 1;
    setIsChanging(true);
    const response = await sendTabMessage(context.tab.id, {
      action: "stopArticleNarration",
    });
    if (!isCurrent(context) || pendingRef.current !== context) return;
    pendingRef.current = null;
    setIsChanging(false);
    if (!response?.ok) {
      showMessage("停止朗读失败，请重试。");
      return;
    }
    setState(response.state || IDLE_STATE);
  }, [capture, isCurrent, isLoading, showMessage, state.status]);

  return { state, isLoading, isChanging, statusMessage, toggle, stop };
}
