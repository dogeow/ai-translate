import { useEffect, useRef, useState } from "react";
import { Panel } from "./Panel.jsx";
import { PopupModelField } from "./PopupModelField.jsx";
import { useCurrentPageRewrite } from "../hooks/useCurrentPageRewrite.js";
import {
  MAX_REWRITE_USER_IMAGES,
  extractDataUrl,
  isImageDataUrl,
} from "../../shared/ui-rewrite-media.js";

const UI_REWRITE_PRESETS = [
  {
    label: "专注阅读",
    prompt: "精简干扰元素，限制正文宽度并提升段落间距，做成专注阅读布局",
  },
  {
    label: "护眼配色",
    prompt: "改成低对比度的护眼配色，保持文字清晰并避免纯黑纯白",
  },
  {
    label: "正文放大",
    prompt: "增大正文和行距，优化标题层级，保持按钮与导航大小不变",
  },
];

const CORRECTION_PRESET = {
  label: "修正排版",
  prompt:
    "对照当前效果修正：按钮和文字不要重叠或错位，对比度要够，不要挡住原有图片和内容",
};

function nextImageId() {
  return `img_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ""));
    reader.onerror = () => reject(new Error("图片读取失败"));
    reader.readAsDataURL(file);
  });
}

export function AiRewritePanel({
  provider,
  onProviderChange,
  availableModels = [],
  modelsLoading = false,
  onOpenProviderSetup,
}) {
  const [prompt, setPrompt] = useState("");
  const [images, setImages] = useState([]);
  const [busy, setBusy] = useState(false);
  const [isReadingImage, setIsReadingImage] = useState(false);
  const [status, setStatus] = useState("");
  const [statusTone, setStatusTone] = useState("neutral");
  const statusTimerRef = useRef(null);
  const imageInputRef = useRef(null);
  const operationRef = useRef(false);
  const imageReadPendingRef = useRef(false);
  const mountedRef = useRef(false);
  const currentPageRewrite = useCurrentPageRewrite();
  const correcting = currentPageRewrite.isActive;
  const isWorking = busy || currentPageRewrite.isRestoring;
  const modelReady = !modelsLoading && availableModels.length > 0;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      window.clearTimeout(statusTimerRef.current);
    };
  }, []);

  // 进行中的提示（persist）保持显示，直到被结果替换
  function setMessage(text, tone = "neutral", { persist = false } = {}) {
    window.clearTimeout(statusTimerRef.current);
    setStatus(text);
    setStatusTone(tone);
    if (text && !persist) {
      statusTimerRef.current = window.setTimeout(
        () => setStatus(""),
        tone === "error" ? 4000 : 2800,
      );
    }
  }

  function addImageFromDataUrl(dataUrl) {
    const url = extractDataUrl(dataUrl);
    if (!isImageDataUrl(url)) return false;
    setImages((current) => {
      if (current.some((image) => image.dataUrl === url)) return current;
      if (current.length >= MAX_REWRITE_USER_IMAGES) {
        setMessage(`最多添加 ${MAX_REWRITE_USER_IMAGES} 张截图`, "error");
        return current;
      }
      return [...current, { id: nextImageId(), dataUrl: url }];
    });
    return true;
  }

  async function addImageFromFile(file) {
    if (
      isWorking ||
      operationRef.current ||
      imageReadPendingRef.current ||
      !file?.type?.startsWith("image/")
    ) {
      return;
    }
    imageReadPendingRef.current = true;
    setIsReadingImage(true);
    try {
      const dataUrl = await readFileAsDataUrl(file);
      if (
        mountedRef.current &&
        !operationRef.current &&
        !addImageFromDataUrl(dataUrl)
      ) {
        setMessage("无法读取这张图片，请选择其他截图", "error");
      }
    } catch (error) {
      if (mountedRef.current) setMessage(error.message || "图片读取失败", "error");
    } finally {
      imageReadPendingRef.current = false;
      if (mountedRef.current) setIsReadingImage(false);
    }
  }

  function removeImage(id) {
    setImages((current) => current.filter((image) => image.id !== id));
  }

  function handlePaste(event) {
    const items = [...(event.clipboardData?.items || [])];
    const imageItem = items.find((item) => item.type.startsWith("image/"));
    if (!imageItem) return;
    event.preventDefault();
    const file = imageItem.getAsFile();
    if (file) void addImageFromFile(file);
  }

  function handleDrop(event) {
    const files = [...(event.dataTransfer?.files || [])];
    const imageFile = files.find((file) => file.type.startsWith("image/"));
    if (!imageFile) return;
    event.preventDefault();
    void addImageFromFile(imageFile);
  }

  async function submit() {
    if (
      operationRef.current ||
      imageReadPendingRef.current ||
      isWorking ||
      currentPageRewrite.isLoading
    ) {
      return;
    }
    if (!modelReady) {
      setMessage("请先添加可用的改造模型", "error");
      return;
    }
    const text = prompt.trim();
    if (!text) {
      setMessage("请输入改造需求", "error");
      return;
    }
    const tab = currentPageRewrite.activeTab;
    if (!tab?.id || !tab.url || !/^https?:/.test(tab.url)) {
      setMessage("当前页面不支持（仅 http/https）", "error");
      return;
    }
    setBusy(true);
    operationRef.current = true;
    setMessage(
      correcting ? "正在对照当前效果修正…" : "AI 生成中…",
      "neutral",
      { persist: true },
    );
    try {
      chrome.runtime.sendMessage(
        {
          action: "generateUiRewrite",
          tabId: tab.id,
          url: tab.url,
          title: tab.title || "",
          prompt: text,
          images: images.map((image) => image.dataUrl),
        },
        (response) => {
          const lastError = chrome.runtime.lastError;
          operationRef.current = false;
          if (!mountedRef.current) return;
          setBusy(false);
          if (lastError) {
            setMessage(lastError.message, "error");
            return;
          }
          if (response?.ok) {
            const appliedToCurrentPage = currentPageRewrite.markApplied(
              response.rule,
              response.version,
              tab,
            );
            setMessage(
              appliedToCurrentPage
                ? correcting
                  ? "已按你的说明修正"
                  : "已应用到当前页"
                : "已应用到发起改造的网页",
              "success",
            );
            setPrompt("");
            setImages([]);
          } else {
            setMessage(response?.error || "生成失败", "error");
          }
        },
      );
    } catch (error) {
      operationRef.current = false;
      setBusy(false);
      setMessage(error.message || "生成失败，请重试", "error");
    }
  }

  async function restoreOriginal() {
    if (
      operationRef.current ||
      imageReadPendingRef.current ||
      isWorking ||
      currentPageRewrite.isLoading
    ) {
      return;
    }
    operationRef.current = true;
    setMessage("正在恢复原版…", "neutral", { persist: true });
    const restored = await currentPageRewrite.restoreOriginal();
    operationRef.current = false;
    if (!mountedRef.current) return;
    setMessage(
      restored ? "已恢复当前网页原版" : "恢复失败，请重试",
      restored ? "success" : "error",
    );
  }

  const presets = correcting
    ? [CORRECTION_PRESET, ...UI_REWRITE_PRESETS]
    : UI_REWRITE_PRESETS;

  return (
    <Panel
      title="自定义网页样式"
      hint="描述你想要的样式，AI 会调整当前网页。"
      isSubtle
      className="popup-panel--rewrite"
      showStatus={!!status}
      statusText={status}
      statusTone={statusTone}
    >
      <PopupModelField
        id="popup-ui-rewrite-model"
        label="改造模型"
        value={provider}
        onChange={onProviderChange}
        options={availableModels}
        isLoading={modelsLoading}
        onOpenSetup={onOpenProviderSetup}
        className="popup-field--flush"
      />
      <div className="popup-rewrite">
        <textarea
          rows={4}
          aria-label="页面改造需求"
          className="popup-rewrite__input"
          value={prompt}
          placeholder={
            correcting
              ? "指出哪里不好，例如：按钮重叠、文字看不清、图片不见了"
              : "例如：背景改为米色，正文增大"
          }
          onChange={(event) => setPrompt(event.target.value)}
          onPaste={handlePaste}
          onKeyDown={(event) => {
            if (
              event.key === "Enter" &&
              (event.metaKey || event.ctrlKey) &&
              !event.nativeEvent.isComposing &&
              !isWorking
            ) {
              event.preventDefault();
              void submit();
            }
          }}
          onDragOver={(event) => event.preventDefault()}
          onDrop={handleDrop}
          disabled={isWorking}
        />
        <p className="popup-rewrite__hint">
          {correcting
            ? "会结合当前截图继续修正，也可补充截图。⌘/Ctrl + Enter 提交。"
            : "自动附上页面截图，也可粘贴或拖入截图。⌘/Ctrl + Enter 提交。"}
        </p>
        <div className="popup-rewrite-images">
          {images.map((image) => (
            <span key={image.id} className="popup-rewrite-thumb">
              <img src={image.dataUrl} alt="" />
              <button
                type="button"
                className="popup-rewrite-thumb__remove"
                onClick={() => removeImage(image.id)}
                disabled={isWorking || isReadingImage}
                aria-label="移除截图"
              >
                ×
              </button>
            </span>
          ))}
          {images.length < MAX_REWRITE_USER_IMAGES ? (
            <>
              <button
                type="button"
                className="popup-rewrite-add-image"
                disabled={isWorking || isReadingImage}
                onClick={() => imageInputRef.current?.click()}
              >
                添加截图
              </button>
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                hidden
                disabled={isWorking || isReadingImage}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = "";
                  if (file) void addImageFromFile(file);
                }}
              />
            </>
          ) : null}
        </div>
        <div className="popup-rewrite-presets" aria-label="常用改造模板">
          {presets.map((preset) => (
            <button
              key={preset.label}
              type="button"
              className="popup-rewrite-preset"
              onClick={() => setPrompt(preset.prompt)}
              disabled={isWorking}
              title={preset.prompt}
            >
              {preset.label}
            </button>
          ))}
        </div>
        <div className="popup-rewrite__actions">
          {currentPageRewrite.isActive && (
            <button
              type="button"
              className="btn btn-secondary popup-rewrite__restore"
              onClick={restoreOriginal}
              disabled={
                isWorking || isReadingImage || currentPageRewrite.isLoading
              }
              title={
                currentPageRewrite.activeVersionLabel
                  ? `当前应用：${currentPageRewrite.activeVersionLabel}`
                  : "恢复到网页原始样式"
              }
            >
              {currentPageRewrite.isRestoring ? "恢复中…" : "恢复原版"}
            </button>
          )}
          <button
            type="button"
            className="btn btn-primary popup-rewrite__btn"
            onClick={submit}
            disabled={
              isWorking ||
              isReadingImage ||
              !modelReady ||
              currentPageRewrite.isLoading ||
              !currentPageRewrite.isSupportedPage ||
              !prompt.trim()
            }
            aria-busy={busy || isReadingImage}
            title="输入需求后，按 ⌘ / Ctrl + Enter 也可提交"
          >
            {isReadingImage
              ? "正在读取截图…"
              : busy
                ? correcting
                  ? "修正中…"
                  : "生成中…"
                : correcting
                  ? "继续修正当前效果"
                  : "AI 改造当前页"}
          </button>
        </div>
      </div>
    </Panel>
  );
}
