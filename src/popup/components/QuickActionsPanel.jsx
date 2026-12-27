import { Panel } from "./Panel.jsx";
import { PopupModelField } from "./PopupModelField.jsx";
import { PAGE_TRANSLATE_DISPLAY_MODE_OPTIONS } from "../lib/pageTranslateState.js";

const PROVIDER_SELECT_ID = "popup-provider-select";

export function QuickActionsPanel({
  appEnabled,
  isTogglingPageTranslate,
  pageLoading = false,
  isChangingPageDisplayMode,
  isTogglingSiteAutoTranslate = false,
  isPageTranslateActive,
  pageDisplayMode,
  pageTranslateStatus,
  articleNarrationState,
  isChangingArticleNarration,
  articleNarrationLoading = false,
  articleNarrationStatus,
  onToggleArticleNarration,
  onStopArticleNarration,
  onTogglePageTranslate,
  onPageDisplayModeChange,
  onToggleSiteAutoTranslate,
  siteAutoTranslateEnabled,
  activeOrigin,
  provider,
  onProviderChange,
  availableProviders = [],
  providersLoading = false,
  onOpenProviderSetup,
  showStatus = false,
  statusText,
  statusTone,
}) {
  const narrationStatus = articleNarrationState?.status || "idle";
  const pageSupported = Boolean(activeOrigin);
  const canTranslate = !providersLoading && availableProviders.length > 0;
  const pageHint = pageLoading
    ? "正在读取当前页面…"
    : !pageSupported
      ? "打开普通网页后，即可翻译和朗读。"
      : !canTranslate && !isPageTranslateActive
        ? providersLoading
          ? "正在读取翻译模型…"
          : "先添加一个翻译模型，即可开始。"
        : isPageTranslateActive
          ? "滚动后会继续翻译，停止后保留已完成的译文。"
          : "先翻译可视区域，滚动后继续。";
  const isNarrationActive =
    narrationStatus === "playing" || narrationStatus === "paused";
  const narrationButtonText = isChangingArticleNarration
    ? "处理中..."
    : narrationStatus === "playing"
      ? "暂停朗读"
      : narrationStatus === "paused"
        ? "继续朗读"
        : "朗读文章";

  return (
    <Panel
      title="网页翻译"
      hint={
        activeOrigin
          ? activeOrigin.replace(/^https?:\/\//, "")
          : "翻译并阅读当前页面"
      }
      isSubtle
      className="popup-panel--quick"
      showStatus={showStatus}
      statusText={statusText}
      statusTone={statusTone}
    >
      <div className="popup-page-translate-actions">
        <button
          type="button"
          className={`btn popup-page-translate-btn${isPageTranslateActive ? " btn-secondary popup-page-translate-btn--stop" : " btn-primary"}`}
          onClick={onTogglePageTranslate}
          disabled={
            isTogglingPageTranslate ||
            isChangingPageDisplayMode ||
            pageLoading ||
            (!isPageTranslateActive &&
              (!appEnabled || !pageSupported || !canTranslate))
          }
          aria-busy={isTogglingPageTranslate}
          title={
            isPageTranslateActive
              ? "停止继续翻译，已完成的译文会保留"
              : "只翻译当前页面，离开后不会自动翻译"
          }
        >
          {isTogglingPageTranslate
            ? isPageTranslateActive
              ? "停止中..."
              : "启动中..."
            : isPageTranslateActive
              ? "停止翻译"
              : "翻译该页面"}
        </button>
      </div>
      <p className="popup-page-hint" role="status">
        {pageHint}
      </p>
      <div className="popup-page-display">
        <span className="popup-page-display__label">页面显示</span>
        <div
          className="popup-page-display__options"
          role="group"
          aria-label="页面翻译显示方式"
        >
          {PAGE_TRANSLATE_DISPLAY_MODE_OPTIONS.map((option) => {
            const isActive = pageDisplayMode === option.value;
            const isDisabled =
              !appEnabled ||
              !isPageTranslateActive ||
              isChangingPageDisplayMode ||
              isTogglingPageTranslate;
            return (
              <button
                key={option.value}
                type="button"
                className={`popup-page-display__option${isActive ? " popup-page-display__option--active" : ""}`}
                aria-pressed={isActive}
                disabled={isDisabled}
                title={
                  isPageTranslateActive
                    ? `切换为${option.label}显示`
                    : "翻译当前页面后即可切换"
                }
                onClick={() => onPageDisplayModeChange(option.value)}
              >
                {option.label}
              </button>
            );
          })}
        </div>
      </div>
      <button
        type="button"
        className={`popup-site-translate-btn${siteAutoTranslateEnabled ? " popup-site-translate-btn--on" : ""}`}
        role="switch"
        aria-checked={siteAutoTranslateEnabled}
        aria-busy={isTogglingSiteAutoTranslate}
        onClick={onToggleSiteAutoTranslate}
        disabled={
          !appEnabled ||
          !activeOrigin ||
          pageLoading ||
          isTogglingSiteAutoTranslate
        }
        title={
          !activeOrigin
            ? "当前页面不支持（仅 http/https）"
            : siteAutoTranslateEnabled
              ? `点击关闭：${activeOrigin}`
              : `打开后访问 ${activeOrigin} 下任意页面都会自动翻译`
        }
      >
        <span>{isTogglingSiteAutoTranslate ? "保存中..." : "始终翻译此网站"}</span>
        <span className="popup-switch-track" aria-hidden="true">
          <span />
        </span>
      </button>
      <div className="popup-article-narration">
        <div className="popup-article-narration__summary">
          <span className="popup-article-narration__label">文章朗读</span>
          {isNarrationActive && (
            <span className="popup-article-narration__progress">
              {articleNarrationState.sectionIndex || 0} /{" "}
              {articleNarrationState.totalSections || 0}
            </span>
          )}
        </div>
        <div className="popup-article-narration__actions">
          <button
            type="button"
            className={`btn popup-article-narration__toggle${isNarrationActive ? " popup-article-narration__toggle--active" : ""}`}
            onClick={onToggleArticleNarration}
            disabled={
              !appEnabled ||
              !pageSupported ||
              pageLoading ||
              articleNarrationLoading ||
              isChangingArticleNarration
            }
            title="先点击正文中的段落，再点朗读；默认从当前屏幕可见段开始。开始后可在页面控制条选择原文、译文、英美音和语速"
          >
            {narrationButtonText}
          </button>
          {isNarrationActive && (
            <button
              type="button"
              className="btn popup-article-narration__stop"
              onClick={onStopArticleNarration}
              disabled={isChangingArticleNarration}
            >
              停止
            </button>
          )}
        </div>
      </div>
      {(articleNarrationStatus || narrationStatus === "error") && (
        <div className="popup-page-translate-status" role="status">
          {articleNarrationStatus || articleNarrationState.error}
        </div>
      )}
      {pageTranslateStatus && (
        <div className="popup-page-translate-status" role="status">
          {pageTranslateStatus}
        </div>
      )}
      <PopupModelField
        id={PROVIDER_SELECT_ID}
        label="翻译模型"
        value={provider}
        onChange={onProviderChange}
        options={availableProviders}
        isLoading={providersLoading}
        onOpenSetup={onOpenProviderSetup}
      />
    </Panel>
  );
}
