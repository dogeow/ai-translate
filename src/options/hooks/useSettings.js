import { useCallback, useEffect, useRef, useState } from "react";
import { useTransientStatus } from "./useTransientStatus.js";
import {
  getInitialSettings,
  getSettingsSnapshot,
  getStoredSettingsShape,
} from "../lib/settings-utils.js";
import { storageSyncGet, storageSyncSet } from "../lib/chrome.js";
import { migrateSettingsIfNeeded } from "../../shared/settings.js";

/**
 * 管理扩展设置的 hook
 * 提供设置读取、更新、持久化和自动保存功能
 */
export function useSettings() {
  const [settings, setSettings] = useState(() => getInitialSettings());
  const [isSettingsLoaded, setIsSettingsLoaded] = useState(false);
  const { status: autoSaveStatus, showStatus: showAutoSaveStatus } =
    useTransientStatus();
  const settingsRef = useRef(settings);
  const lastSavedSettingsRef = useRef(null);
  const autoSaveTimerRef = useRef(null);
  const saveQueueRef = useRef(Promise.resolve());

  useEffect(() => {
    return () => {
      window.clearTimeout(autoSaveTimerRef.current);
    };
  }, []);

  const persistSettings = useCallback(
    async (nextSettings, options = {}) => {
      const { forceKeys = [], silent = false } = options;
      // 失焦或即时保存已经包含最新设置，取消仍持有旧快照的防抖任务。
      window.clearTimeout(autoSaveTimerRef.current);
      const snapshot = getSettingsSnapshot(nextSettings);
      const save = saveQueueRef.current
        .catch(() => {})
        .then(async () => {
          const previous = lastSavedSettingsRef.current;
          // 只写本页改过的字段，避免覆盖设置页打开后从弹窗更改的值。
          const updates = Object.fromEntries(
            Object.entries(snapshot).filter(
              ([key, value]) =>
                !previous ||
                forceKeys.includes(key) ||
                JSON.stringify(previous[key]) !== JSON.stringify(value),
            ),
          );
          if (Object.keys(updates).length === 0) return snapshot;
          await storageSyncSet(updates);
          lastSavedSettingsRef.current = snapshot;
          if (!silent) showAutoSaveStatus("已自动保存");
          return snapshot;
        });
      // 按编辑顺序完成写入，并让失败之后的新设置仍可正常保存。
      saveQueueRef.current = save;
      return save;
    },
    [showAutoSaveStatus],
  );

  const scheduleSettingsSave = useCallback(
    (delay = 500) => {
      window.clearTimeout(autoSaveTimerRef.current);
      autoSaveTimerRef.current = window.setTimeout(() => {
        void persistSettings(settingsRef.current).catch((error) => {
          console.error("Auto save settings failed:", error);
          showAutoSaveStatus("自动保存失败", true);
        });
      }, delay);
    },
    [persistSettings, showAutoSaveStatus],
  );

  const updateSettings = useCallback(
    (partial, persistMode = "none", options = {}) => {
      const previous = settingsRef.current;
      const next =
        typeof partial === "function"
          ? partial(previous)
          : { ...previous, ...partial };
      // 在 React 批量渲染之前同步 ref，后续字段更新或失焦保存均读取最新值。
      settingsRef.current = next;
      setSettings(next);
      if (persistMode === "now") {
        void persistSettings(next, options).catch((error) => {
          console.error("Save settings failed:", error);
          showAutoSaveStatus("自动保存失败", true);
        });
      } else if (persistMode === "debounced") {
        scheduleSettingsSave(options.delay);
      }
    },
    [persistSettings, scheduleSettingsSave, showAutoSaveStatus],
  );

  /**
   * 从 chrome.storage.sync 加载设置
   * @returns {Promise<object>} 加载后的设置
   */
  const loadSettings = useCallback(async () => {
    const { settings: storedSettings } = await migrateSettingsIfNeeded(
      () => storageSyncGet(null),
      (updates) => storageSyncSet(updates),
    );

    const nextSettings = getStoredSettingsShape(storedSettings);
    settingsRef.current = nextSettings;
    setSettings(nextSettings);
    lastSavedSettingsRef.current = getSettingsSnapshot(nextSettings);
    setIsSettingsLoaded(true);
    return nextSettings;
  }, []);

  return {
    settings,
    isSettingsLoaded,
    settingsRef,
    autoSaveStatus,
    showAutoSaveStatus,
    persistSettings,
    updateSettings,
    loadSettings,
  };
}
