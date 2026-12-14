/**
 * X（Twitter）统一工作区：合并「时间线浏览」与「书签画布」两个子 Tab。
 * - 时间线：复用 persist:capybara-x 持久化登录会话（WebContentsView），支持为你推荐 / 正在关注切换、
 *   实时样式改造（去右侧栏、去广告并隐藏占位、加宽正文、跟随主题）、按 @账号 自动屏蔽、
 *   以及点击收藏时实时自动导入 X 书签库 + 增量同步。
 * - 书签画布：复用现有 XCanvasView 瀑布流社交卡片墙。
 */

import { useDeferredValue, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useStore } from '../store'
import {
  DEFAULT_X_BROWSER_CONFIG, DEFAULT_X_BROWSER_STATE, X_NAVIGATION_ITEMS,
  type XBrowserAction, type XBrowserConfig, type XBrowserState, type XTimelineTab,
  type XCollectionResult, type XNavigationItem, type XPostCapture, type XPreviewRequest
} from '../../../shared/x-browser'
import { XCanvasView } from './XCanvasView'
import { XPostPreview } from './XPostPreview'
import { XCollectionDialog, XReadingHistoryView } from './XReadingTools'
import { Icon } from './icons'

type XSubTab = 'timeline' | 'bookmarks' | 'history'

const TAB_STORAGE_KEY = 'capybara_x_hub_tab'

function loadSavedTab(): XSubTab {
  try {
    const v = localStorage.getItem(TAB_STORAGE_KEY)
    if (v === 'timeline' || v === 'bookmarks' || v === 'history') return v
  } catch { /* ignore */ }
  return 'timeline'
}

/** 读取当前 Capybara 生效主题的实际计算色值，同步注入 X 页面 */
function readLiveThemeVars() {
  const root = document.documentElement
  const cs = getComputedStyle(root)
  const isDark = root.classList.contains('dark')
  const pick = (name: string, fallback: string) => cs.getPropertyValue(name).trim() || fallback
  return {
    isDark,
    bgPrimary: pick('--color-background-primary', isDark ? '#181817' : '#ffffff'),
    bgSecondary: pick('--color-background-secondary', isDark ? '#222220' : '#f7f7f5'),
    bgTertiary: pick('--color-background-tertiary', isDark ? '#2a2a28' : '#efefec'),
    textPrimary: pick('--color-text-primary', isDark ? '#ecece8' : '#18181b'),
    textSecondary: pick('--color-text-secondary', isDark ? '#9e9e98' : '#52525b'),
    borderColor: pick('--color-border-tertiary', isDark ? 'rgba(255,255,255,0.1)' : 'rgba(0,0,0,0.09)'),
    accentColor: pick('--card-accent', '#1d9bf0')
  }
}

export function XHubView() {
  const {
    xCount, appearance, settingsOpen, quickAddOpen, cmdkOpen, showToast
  } = useStore(useShallow((s) => ({
    xCount: s.sourceCounts.x_bookmark ?? 0,
    appearance: s.appearance,
    settingsOpen: s.settingsOpen,
    quickAddOpen: s.quickAddOpen,
    cmdkOpen: s.cmdkOpen,
    showToast: s.showToast
  })))

  const [subTab, setSubTab] = useState<XSubTab>(loadSavedTab)
  const [config, setConfig] = useState<XBrowserConfig>(DEFAULT_X_BROWSER_CONFIG)
  const [browserState, setBrowserState] = useState<XBrowserState>(DEFAULT_X_BROWSER_STATE)
  const [panelOpen, setPanelOpen] = useState(false)
  const [muteInput, setMuteInput] = useState('')
  const [muteQuery, setMuteQuery] = useState('')
  const [muteLimit, setMuteLimit] = useState(24)
  const deferredMuteQuery = useDeferredValue(muteQuery)
  const matchingMuted = config.mutedAccounts.filter((handle) => handle.includes(deferredMuteQuery.trim().replace(/^@/, '').toLowerCase()))
  const [keywordDraft, setKeywordDraft] = useState<string | null>(null)
  const [syncing, setSyncing] = useState(false)
  const [bookmarkRevision, setBookmarkRevision] = useState(0)
  const [loggingIn, setLoggingIn] = useState(false)
  const [notice, setNotice] = useState('')
  const [capture, setCapture] = useState<XPostCapture | null>(null)
  const [exportPath, setExportPath] = useState('')
  const [preview, setPreview] = useState<XPreviewRequest | null>(null)
  const [switchingFeed, setSwitchingFeed] = useState(false)
  const configRequest = useRef(0)
  const viewportRef = useRef<HTMLDivElement>(null)

  const overlayActive = settingsOpen || quickAddOpen || cmdkOpen || capture !== null || preview !== null
  const timelineAttached = subTab === 'timeline' && !overlayActive && !browserState.error

  const switchSubTab = (tab: XSubTab) => {
    setSubTab(tab)
    try { localStorage.setItem(TAB_STORAGE_KEY, tab) } catch { /* ignore */ }
  }

  useEffect(() => {
    let active = true
    void (window.capybara.invoke('x-browser:getConfig') as Promise<XBrowserConfig>)
      .then((cfg) => { if (active && configRequest.current === 0) setConfig(cfg) })
      .catch(() => { if (active) setNotice('无法读取 X 浏览设置') })
    return () => { active = false }
  }, [])

  // 订阅主进程 X 视图状态与实时收藏导入事件
  useEffect(() => {
    const offColumns = window.capybara.onXReaderColumns((readerColumns) => setConfig((current) => ({ ...current, readerColumns })))
    const offState = window.capybara.onXBrowserState((st) => setBrowserState(st))
    const offBm = window.capybara.onXBookmarkAdded((payload) => {
      setBookmarkRevision(n => n + 1)
      if (!payload.added) return
      setNotice(payload.batch
        ? `已自动同步 ${payload.added} 条新 X 书签`
        : `已将 @${payload.handle || 'X'} 的推文导入书签画布`)
    })
    const offMute = window.capybara.onXLocalMute(({ handle, muted, accounts }) => {
      setConfig((current) => ({ ...current, mutedAccounts: accounts }))
      setNotice(muted ? `已在 Capybara 屏蔽 @${handle}` : `已解除对 @${handle} 的本地屏蔽`)
    })
    const offPreview = window.capybara.onXPreviewImage(setPreview)
    const offCollect = window.capybara.onXCollect(({ post, download }) => {
      setExportPath('')
      if (!download) {
        setNotice('')
        setCapture(post)
        return
      }
      setNotice('正在下载所选素材…')
      void (window.capybara.invoke('x-browser:collectPost', post, 'local') as Promise<XCollectionResult>)
        .then((result) => {
          setExportPath(result.directory || '')
          setNotice(`已保存 ${result.saved} 个素材到本地` + (result.unavailable ? `，${result.unavailable} 个附件无法保存` : ''))
        })
        .catch((error) => setNotice(error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : '下载失败'))
    })
    return () => { offColumns(); offState(); offBm(); offMute(); offPreview(); offCollect() }
  }, [])

  useEffect(() => {
    const pushTheme = () => {
      void window.capybara.invoke('x-browser:setTheme', readLiveThemeVars()).catch(() => {})
    }
    let raf = requestAnimationFrame(pushTheme)
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const onMq = () => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(pushTheme)
    }
    mq.addEventListener('change', onMq)
    return () => {
      cancelAnimationFrame(raf)
      mq.removeEventListener('change', onMq)
    }
  }, [appearance.theme, appearance.colorTheme])

  useLayoutEffect(() => {
    const el = viewportRef.current
    if (!el || !timelineAttached) return
    let active = true
    let attached = false
    const sync = () => {
      const rect = el.getBoundingClientRect()
      const bounds = {
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height)
      }
      if (bounds.width <= 0 || bounds.height <= 0) {
        attached = false
        void window.capybara.invoke('x-browser:setVisible', false).catch(() => {})
        return
      }
      if (attached) {
        void window.capybara.invoke('x-browser:setBounds', bounds).catch(() => {})
        return
      }
      attached = true
      void (window.capybara.invoke('x-browser:attach', bounds) as Promise<XBrowserState | null>)
        .then((state) => {
          if (active && state) setBrowserState(state)
        })
        .catch(() => { if (active) setNotice('无法打开 X 时间线') })
    }
    void window.capybara.invoke('x-browser:setTheme', readLiveThemeVars()).catch(() => {})
    sync()
    const observer = new ResizeObserver(sync)
    observer.observe(el)
    window.addEventListener('resize', sync)
    return () => {
      active = false
      observer.disconnect()
      window.removeEventListener('resize', sync)
      void window.capybara.invoke('x-browser:setVisible', false).catch(() => {})
    }
  }, [timelineAttached])

  const updateConfig = async (patch: Partial<XBrowserConfig>) => {
    const request = ++configRequest.current
    setConfig((current) => ({ ...current, ...patch }))
    try {
      const saved = await window.capybara.invoke('x-browser:setConfig', patch) as XBrowserConfig
      if (request === configRequest.current) setConfig(saved)
      return true
    } catch {
      if (request !== configRequest.current) return false
      setNotice('保存 X 浏览设置失败')
      const saved = await (window.capybara.invoke('x-browser:getConfig') as Promise<XBrowserConfig>).catch(() => null)
      if (saved && request === configRequest.current) setConfig(saved)
      return false
    }
  }

  const setLocalMute = async (handle: string, muted: boolean) => {
    try {
      const accounts = await window.capybara.invoke('x-browser:localMute', handle, muted) as string[]
      setConfig((current) => ({ ...current, mutedAccounts: accounts }))
      return true
    } catch {
      setNotice('无法更新本地屏蔽名单，请重试')
      return false
    }
  }

  const handleAddMuted = () => {
    const cleaned = muteInput.trim().replace(/^@+/, '').toLowerCase()
    if (!/^[a-z0-9_]{1,15}$/.test(cleaned)) {
      setNotice('请输入有效的 X 用户名（最多 15 个字母、数字或下划线）')
      return
    }
    void setLocalMute(cleaned, true)
    setMuteInput('')
  }

  const runBrowserAction = async (command: { action: XBrowserAction } | { tab: XTimelineTab }) => {
    if (switchingFeed) return
    const refresh = 'tab' in command || command.action === 'reload'
    if (refresh) setSwitchingFeed(true)
    setNotice('')
    try {
      if ('tab' in command) await window.capybara.invoke('x-browser:switchTimeline', command.tab)
      else await window.capybara.invoke('x-browser:navigate', command.action)
    } catch (error) {
      setNotice('tab' in command ? '未能切换 X 时间线，请刷新后重试' : 'X 页面操作失败，请重试')
    } finally {
      if (refresh) setSwitchingFeed(false)
    }
  }

  const handleLogin = async () => {
    setLoggingIn(true)
    setNotice('请在登录窗口完成 X 登录')
    try {
      await window.capybara.invoke('x:login')
      setNotice('已登录 X')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : 'X 登录失败')
    } finally {
      setLoggingIn(false)
    }
  }

  const [syncCount, setSyncCount] = useState(0)
  useEffect(() => {
    if (!syncing) return
    return window.capybara.onXProgress(({ count }) => setSyncCount(count))
  }, [syncing])
  const syncLabel = syncing ? (syncCount ? `已核对 ${syncCount} 条` : '同步中…') : '同步书签'
  const handleSyncBookmarks = async (incremental = true) => {
    if (syncing) return
    setSyncCount(0)
    setSyncing(true)
    setNotice('正在同步 X 书签…')
    try {
      const res = await window.capybara.invoke('x-browser:syncBookmarks', incremental) as {
        added: number; total: number; updated: number; videos: number; warning: string
      }
      setBookmarkRevision(n => n + 1)
      const summary = res.total
        ? `已核对 ${res.total} 条书签（含 ${res.videos} 条视频），新增 ${res.added} 条，更新 ${res.updated} 条`
        : 'X 书签为空'
      const result = res.warning ? summary + ' · ' + res.warning : summary
      setNotice(result)
      showToast(result)
    } catch (error) {
      const message = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : '同步 X 书签失败'
      setNotice(message)
      showToast(message)
    } finally {
      setSyncing(false)
    }
  }

  const saveKeywords = async () => {
    if (keywordDraft === null) return
    if (await updateConfig({ mutedKeywords: keywordDraft.split('\n') })) {
      setKeywordDraft((current) => current === keywordDraft ? null : current)
    }
  }

  const restorePost = async (id: string) => {
    try {
      await window.capybara.invoke('x-browser:restorePost', id)
      setNotice('已恢复该帖子')
    } catch {
      setNotice('恢复失败，请重试')
    }
  }

  const finishCollection = (post: XPostCapture, result: XCollectionResult, opened: boolean) => {
    setCapture((current) => current === post ? null : current)
    const detail = result.unavailable ? `，${result.unavailable} 个附件无法保存` : ''
    const message = `${result.directory ? '已保存到本地' : opened ? '已收集并打开白板' : '已收集到白板'}，保存 ${result.saved} 个附件${detail}`
    if (result.directory) setExportPath(result.directory)
    setNotice(message)
    if (opened) showToast(message)
  }

  const totalFiltered = browserState.hiddenAds + browserState.hiddenMuted + browserState.hiddenKeywords + browserState.hiddenManual

  return (
    <div className="xhub">
      {/* 顶部合并子 Tab 导航栏 */}
      <div className="xhub-bar">
        <div className="xhub-left">
          <div className="xhub-tabs" role="tablist">
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'timeline'}
              className={`xhub-tab ${subTab === 'timeline' ? 'active' : ''}`}
              onClick={() => switchSubTab('timeline')}
            >
              <Icon name="twitter" size={14} />
              <span>时间线</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={subTab === 'bookmarks'}
              className={`xhub-tab ${subTab === 'bookmarks' ? 'active' : ''}`}
              onClick={() => switchSubTab('bookmarks')}
            >
              <Icon name="bookmark" size={14} />
              <span>书签画布</span>
              {xCount > 0 && <span className="xhub-badge">{xCount}</span>}
            </button>
            <button type="button" role="tab" aria-selected={subTab === 'history'}
              className={`xhub-tab ${subTab === 'history' ? 'active' : ''}`}
              onClick={() => switchSubTab('history')}>
              <Icon name="later" size={14} />
              <span>最近读过</span>
            </button>
          </div>

          {subTab === 'timeline' && (
            <>
              <span className="xhub-sep" />
              <div className="xhub-seg" title="切换 X 首页时间线">
                <button
                  type="button"
                  className={browserState.activeTimeline === 'for-you' ? 'active' : ''}
                  aria-pressed={browserState.activeTimeline === 'for-you'}
                  disabled={!!browserState.error}
                  onClick={() => void runBrowserAction({ tab: 'for-you' })}
                >
                  为你推荐
                </button>
                <button
                  type="button"
                  className={browserState.activeTimeline === 'following' ? 'active' : ''}
                  aria-pressed={browserState.activeTimeline === 'following'}
                  disabled={!!browserState.error}
                  onClick={() => void runBrowserAction({ tab: 'following' })}
                >
                  正在关注
                </button>
              </div>
              <div className="xhub-seg" role="group" aria-label="时间线列数">
                {([1, 2] as const).map((columns) => (
                  <button key={columns} type="button"
                    className={config.readerColumns === columns ? 'active' : ''}
                    aria-pressed={config.readerColumns === columns}
                    disabled={!!browserState.error || !browserState.loggedIn}
                    title={columns === 2 ? '阅读区足够宽时并排显示两个推文' : '每行显示一个推文'}
                    onClick={() => void updateConfig({ readerColumns: columns })}>
                    {columns === 1 ? '单列' : '双列'}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        {subTab === 'bookmarks' && (
          <button className="xhub-btn" disabled={syncing || loggingIn} onClick={() => void handleSyncBookmarks()}>
            <Icon name="bookmark" size={13} />
            {syncLabel}
          </button>
        )}
        {subTab === 'timeline' && (
          <div className="xhub-right">
            <div className="xhub-nav">
              <button
                type="button"
                className="xhub-icon-btn"
                title="后退"
                disabled={!browserState.canGoBack}
                onClick={() => void runBrowserAction({ action: 'back' })}
              >
                <Icon name="arrowLeft" size={14} />
              </button>
              <button
                type="button"
                className="xhub-icon-btn"
                title="前进"
                disabled={!browserState.canGoForward}
                onClick={() => void runBrowserAction({ action: 'forward' })}
              >
                <Icon name="chevronRight" size={14} />
              </button>
              <button
                type="button"
                className="xhub-icon-btn"
                title="刷新页面"
                onClick={() => void runBrowserAction({ action: 'reload' })}
              >
                <Icon name="refresh" size={14} className={browserState.loading ? 'spin' : ''} />
              </button>
            </div>

            {!browserState.loggedIn && (
              <button type="button" className="xhub-btn" disabled={loggingIn || syncing} onClick={() => void handleLogin()}>
                {loggingIn ? '等待登录…' : '登录 X'}
              </button>
            )}

            {totalFiltered > 0 && (
              <span
                className="xhub-filter-pill"
                title={`已自动隐藏：广告 ${browserState.hiddenAds} 条 · 账号 ${browserState.hiddenMuted} 条 · 关键词 ${browserState.hiddenKeywords} 条 · 手动隐藏 ${browserState.hiddenManual} 条`}
              >
                <Icon name="eyeOff" size={12} />
                已过滤 {totalFiltered}
              </span>
            )}

            <button
              type="button"
              className="xhub-btn"
              disabled={syncing || loggingIn}
              title="将 X 账号最新收藏增量导入到「书签画布」"
              onClick={() => void handleSyncBookmarks(true)}
            >
              <Icon name="bookmark" size={13} className={syncing ? 'spin' : ''} />
              <span>{syncLabel}</span>
            </button>

            <button
              type="button"
              className={`xhub-btn ${panelOpen ? 'active' : ''}`}
              title="配置页面样式改造与账号屏蔽列表"
              onClick={() => setPanelOpen((v) => !v)}
            >
              <Icon name="palette" size={13} />
              <span>样式与过滤</span>
              {config.mutedAccounts.length > 0 && (
                <span className="xhub-badge">{config.mutedAccounts.length}</span>
              )}
            </button>
          </div>
        )}
      </div>

      {notice && subTab === 'timeline' && <div className="xhub-notice" role="status">
        {notice}
        {exportPath && <button type="button" className="xhub-btn"
          onClick={() => void window.capybara.invoke('x-browser:revealExport', exportPath)}>在 Finder 中查看</button>}
      </div>}
      {preview && <XPostPreview key={preview.kind === 'image' ? preview.post.id + ':' + preview.imageKey : preview.url} request={preview} mutedAccounts={config.mutedAccounts}
        onClose={() => setPreview(null)}
        onMute={async (handle, muted) => {
          if (!await setLocalMute(handle, muted)) throw new Error('无法更新本地屏蔽名单，请重试')
        }}
        onCollect={setCapture}
        onDownload={async (post) => {
          const result = await window.capybara.invoke('x-browser:collectPost', post, 'local') as XCollectionResult
          if (!result.saved) throw new Error('图片未能保存，请重试')
          setExportPath(result.directory || '')
          setNotice('已下载所选图片')
        }} />}
      {capture && <XCollectionDialog post={capture} onClose={() => setCapture(null)} onFinish={(result, opened) => finishCollection(capture, result, opened)} />}

      {/* 主内容区 */}
      {subTab === 'timeline' ? (
        <div className="xhub-timeline-body">
          <div className="xhub-viewport" ref={viewportRef}>
            {(browserState.error || overlayActive || browserState.loading) && (
              <div className="xhub-viewport-placeholder">
                {overlayActive ? 'X 时间线视图已暂时隐藏' : browserState.error || '正在加载 X 时间线…'}
                {!overlayActive && browserState.error && (
                  <button type="button" className="xhub-btn" onClick={() => void runBrowserAction({ action: 'reload' })}>
                    重试
                  </button>
                )}
              </div>
            )}
          </div>

          {panelOpen && (
            <aside className="xhub-panel">
              <div className="xhub-panel-head">
                <span>样式改造与过滤</span>
                <button type="button" className="xhub-icon-btn" onClick={() => setPanelOpen(false)} title="收起面板">
                  <Icon name="close" size={14} />
                </button>
              </div>

              <div className="xhub-panel-body">
                <div className="xhub-section">
                  <p className="xhub-sec-title">页面样式改造</p>

                  <label className="xhub-toggle">
                    <span>隐藏首页发帖框</span>
                    <input type="checkbox" checked={config.hideComposer}
                      onChange={(e) => void updateConfig({ hideComposer: e.target.checked })} />
                  </label>

                  <label className="xhub-toggle">
                    <span>隐藏整个 X 左侧菜单</span>
                    <input
                      type="checkbox"
                      checked={config.hideNavigation}
                      onChange={(e) => void updateConfig({ hideNavigation: e.target.checked })}
                    />
                  </label>

                  <details className="xhub-details">
                    <summary>逐项隐藏左侧菜单{config.hiddenNavigationItems.length ? `（${config.hiddenNavigationItems.length}）` : ''}</summary>
                    <div className="xhub-nav-options">
                      {(Object.entries(X_NAVIGATION_ITEMS) as [XNavigationItem, string][]).map(([item, label]) => (
                        <label className="xhub-toggle" key={item}>
                          <span>{label}</span>
                          <input type="checkbox" checked={config.hiddenNavigationItems.includes(item)}
                            onChange={(event) => void updateConfig({
                              hiddenNavigationItems: event.target.checked
                                ? [...config.hiddenNavigationItems, item]
                                : config.hiddenNavigationItems.filter((entry) => entry !== item)
                            })} />
                        </label>
                      ))}
                    </div>
                  </details>

                  <label className="xhub-toggle">
                    <span>隐藏右下角 Grok</span>
                    <input type="checkbox" checked={config.hideFloatingGrok}
                      onChange={(event) => void updateConfig({ hideFloatingGrok: event.target.checked })} />
                  </label>
                  <label className="xhub-toggle">
                    <span>隐藏右下角聊天</span>
                    <input type="checkbox" checked={config.hideFloatingChat}
                      onChange={(event) => void updateConfig({ hideFloatingChat: event.target.checked })} />
                  </label>

                  <label className="xhub-toggle">
                    <span>去右侧栏（趋势 / 推荐）</span>
                    <input
                      type="checkbox"
                      checked={config.hideSidebar}
                      onChange={(e) => void updateConfig({ hideSidebar: e.target.checked })}
                    />
                  </label>

                  <label className="xhub-toggle">
                    <span>去广告并自动隐藏占位</span>
                    <input
                      type="checkbox"
                      checked={config.hideAds}
                      onChange={(e) => void updateConfig({ hideAds: e.target.checked })}
                    />
                  </label>

                  <label className="xhub-toggle">
                    <span>加宽正文阅读栏</span>
                    <input
                      type="checkbox"
                      checked={config.widenContent}
                      onChange={(e) => void updateConfig({ widenContent: e.target.checked })}
                    />
                  </label>

                  {config.widenContent && (
                    <div className="xhub-slider-row">
                      <span>正文宽度</span>
                      <input
                        aria-label="正文宽度"
                        type="range"
                        min={640}
                        max={920}
                        step={20}
                        value={config.contentWidth}
                        onChange={(e) => void updateConfig({ contentWidth: Number(e.target.value) })}
                      />
                      <span className="xhub-slider-val">{config.contentWidth}px</span>
                    </div>
                  )}

                  <label className="xhub-toggle">
                    <span>跟随软件明暗与主题色</span>
                    <input
                      type="checkbox"
                      checked={config.followTheme}
                      onChange={(e) => void updateConfig({ followTheme: e.target.checked })}
                    />
                  </label>
                </div>

                <div className="xhub-section">
                  <p className="xhub-sec-title">阅读增强</p>
                  <label className="xhub-toggle">
                    <span>保留本机浏览记录</span>
                    <input type="checkbox" checked={config.keepReadingHistory}
                      onChange={(e) => void updateConfig({ keepReadingHistory: e.target.checked })} />
                  </label>
                  <label className="xhub-toggle">
                    <span>静心模式（隐藏互动按钮和数字）</span>
                    <input type="checkbox" checked={config.quietMetrics}
                      onChange={(e) => void updateConfig({ quietMetrics: e.target.checked })} />
                  </label>
                  <label className="xhub-toggle">
                    <span>显示每小时浏览量</span>
                    <input type="checkbox" checked={config.showReadVelocity} disabled={config.quietMetrics}
                      onChange={(e) => void updateConfig({ showReadVelocity: e.target.checked })} />
                  </label>
                  {config.showReadVelocity && !config.quietMetrics && (
                    <label className="xhub-toggle">
                      <span>浏览量标签</span>
                      <select className="xhub-density-select" value={config.readVelocityDensity}
                        onChange={(event) => void updateConfig({
                          readVelocityDensity: event.target.value === 'standard' ? 'standard' : 'compact'
                        })}>
                        <option value="compact">紧凑</option>
                        <option value="standard">标准</option>
                      </select>
                    </label>
                  )}
                  <label className="xhub-keywords">
                    <span>隐藏含以下关键词的帖子</span>
                    <textarea rows={3} spellCheck={false} placeholder="每行一个关键词"
                      value={keywordDraft ?? config.mutedKeywords.join('\n')}
                      onChange={(e) => setKeywordDraft(e.target.value)} />
                  </label>
                  <button type="button" className="xhub-btn" disabled={keywordDraft === null}
                    onClick={() => void saveKeywords()}>保存关键词</button>
                </div>

                <div className="xhub-section">
                  <p className="xhub-sec-title">已隐藏的帖子</p>
                  {browserState.hiddenPosts.length === 0 ? (
                    <p className="xhub-hint">可在帖子「更多」菜单里隐藏单条帖子。</p>
                  ) : (
                    <div className="xhub-hidden-list">
                      {browserState.hiddenPosts.map((post) => (
                        <div className="xhub-hidden-row" key={post.id}>
                          <div>
                            <strong>{post.handle ? `@${post.handle}` : `帖子 ${post.id}`}</strong>
                            {post.preview && <p>{post.preview}</p>}
                          </div>
                          <button type="button" className="xhub-btn" onClick={() => void restorePost(post.id)}>恢复</button>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="xhub-section">
                  <p className="xhub-sec-title">收藏自动导入 X 书签</p>
                  <label className="xhub-toggle">
                    <span>点击收藏时自动写入书签</span>
                    <input
                      type="checkbox"
                      checked={config.autoImportBookmarks}
                      onChange={(e) => void updateConfig({ autoImportBookmarks: e.target.checked })}
                    />
                  </label>
                  <p className="xhub-hint">
                    在时间线点击推文收藏按钮时立即导入「书签画布」，并在登录态下打开时间线时后台自动增量同步。
                  </p>
                  <div className="xhub-sync-actions">
                    <button type="button" className="xhub-btn" disabled={syncing || loggingIn} onClick={() => void handleSyncBookmarks(true)}>
                      增量同步
                    </button>
                    <button type="button" className="xhub-btn" disabled={syncing || loggingIn} onClick={() => void handleSyncBookmarks(false)}>
                      全量同步
                    </button>
                  </div>
                </div>

                <div className="xhub-section">
                  <p className="xhub-sec-title">本地屏蔽账号</p>
                  <p className="xhub-hint">仅在 Capybara 隐藏这些账号的帖子。帖子旁的「拉黑」走 X 的原生流程。</p>
                  <div className="xhub-mute-form">
                    <input
                      type="text"
                      value={muteInput}
                      onChange={(e) => setMuteInput(e.target.value)}
                      onKeyDown={(e) => { if (e.key === 'Enter') handleAddMuted() }}
                      placeholder="输入 @用户名，回车添加"
                    />
                    <button type="button" className="xhub-btn primary" onClick={handleAddMuted}>
                      添加
                    </button>
                  </div>

                  {config.mutedAccounts.length > 0 && (
                    <details className="xhub-details">
                      <summary>已屏蔽账号（{config.mutedAccounts.length}）</summary>
                      <input type="search" className="xhub-mute-search" aria-label="搜索屏蔽账号" placeholder="搜索 @用户名"
                        value={muteQuery} onChange={(event) => { setMuteQuery(event.target.value); setMuteLimit(24) }} />
                      {matchingMuted.length === 0 && <p className="xhub-empty">没有匹配的账号</p>}
                      <div className="xhub-mute-list">
                        {matchingMuted.slice(0, muteLimit).map((handle) => (
                          <span key={handle} className="xhub-mute-chip">
                            <span>@{handle}</span>
                            <button type="button" title={`取消屏蔽 @${handle}`} onClick={() => void setLocalMute(handle, false)}>
                              <Icon name="close" size={11} />
                            </button>
                          </span>
                        ))}
                      </div>
                      {matchingMuted.length > muteLimit && (
                        <button type="button" className="xhub-btn" onClick={() => setMuteLimit((limit) => limit + 24)}>显示更多</button>
                      )}
                    </details>
                  )}
                </div>

                {browserState.handle && (
                  <div className="xhub-account-foot">
                    已登录账号：<strong>@{browserState.handle}</strong>（会话持久保存）
                  </div>
                )}
              </div>
            </aside>
          )}
        </div>
      ) : subTab === 'history' ? (
        <XReadingHistoryView onOpen={(url) => setPreview({ kind: 'post', url })} />
      ) : (
        <div className="xhub-bookmarks-body">
          <XCanvasView revision={bookmarkRevision} />
        </div>
      )}
    </div>
  )
}
