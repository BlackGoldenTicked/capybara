import { useEffect, useRef, useState, Component, type ReactNode, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react'
import { useStore } from './store'
import { Sidebar } from './components/Sidebar'
import { ItemList } from './components/ItemList'
import { ReaderPane } from './components/ReaderPane'
import { QuickAdd } from './components/QuickAdd'
import { CommandSearch } from './components/CommandSearch'
import { BoardView } from './components/BoardView'
import { SettingsView } from './components/SettingsView'
import { BookmarkView } from './components/BookmarkView'
import { XHubView } from './components/XHubView'
import { Icon } from './components/icons'
import { pressBtn } from './lib/press'
import { playSound, primeAudio } from './lib/sound'
import { eventToCombo, isGlobalCombo, type ShortcutAction } from './lib/shortcuts'

class ErrorBoundary extends Component<{ children: ReactNode }, { err: Error | null }> {
  state = { err: null as Error | null }
  static getDerivedStateFromError(err: Error) { return { err } }
  render() {
    if (this.state.err) return (
      <div style={{ padding: 40, color: 'var(--color-text-primary)' }}>
        <h2>界面出错</h2>
        <pre style={{ whiteSpace: 'pre-wrap', color: 'var(--color-text-warning)' }}>{String(this.state.err?.stack || this.state.err)}</pre>
      </div>
    )
    return this.props.children
  }
}

type DividerWhich = 'side' | 'list'
interface DragState { which: DividerWhich; startX: number; startW: number }

export default function App() {
  const { screen, activeSourceType, load, loadFeeds, loadBoards, moveSelection, setStatus, selectedId, items, itemsLoading, syncState, setSyncState, ghSyncing, feeds, openSettings, setQuickAddOpen, setCmdkOpen, toast: toastMsg, toastAction, developerMode, zenMode, toggleZenMode, exitZenMode, settingsOpen, closeSettings, refreshAll } = useStore()
  const dragRef = useRef<DragState | null>(null)

  const [sideW, setSideW] = useState(216)
  const [listW, setListW] = useState(320)
  const [sideCollapsed, setSideCollapsed] = useState(false)
  const [dragging, setDragging] = useState(false)
  const [refreshingAll, setRefreshingAll] = useState(false)
  const [version, setVersion] = useState('')

  useEffect(() => {
    void load(); void loadFeeds(); void loadBoards()
    void useStore.getState().initAppearance()
    // 恢复上次布局宽度
    void (window.capybara.invoke('settings:get', 'side_w') as Promise<string>).then((r) => { const n = Number(r); if (n >= 150) setSideW(n) })
    void (window.capybara.invoke('settings:get', 'list_w') as Promise<string>).then((r) => { const n = Number(r); if (n >= 260) setListW(n) })
    void (window.capybara.invoke('settings:get', 'side_collapsed') as Promise<string>).then((r) => { if (r === '1') setSideCollapsed(true) })
    void (window.capybara.invoke('app:version') as Promise<string>).then((r) => setVersion(r || ''))
    // 启动时自动拉取 GitHub Star：开启了自动同步且已配置访问凭证（Token）时做一次增量同步
    void (async () => {
      try {
        const cfg = await window.capybara.invoke('github:config') as {
          hasToken: boolean; autoSync: boolean
        }
        if (cfg?.autoSync && cfg.hasToken) {
          await useStore.getState().fetchGithubStars('incremental')
        }
      } catch { /* 错误已在 fetchGithubStars 中记录到 ghSyncError */ }
    })()
  }, [load, loadFeeds, loadBoards])

  // 全局轻触音效：仅在可交互元素上触发，随设置开关；首次手势预热音频上下文
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const s = useStore.getState()
      if (!s.soundEnabled) return
      primeAudio()
      const t = e.target as HTMLElement
      if (t.closest('button, a, [role="button"], .side-item, .card, .chip, .tag-chip, .rail-btn, .bc-title')) {
        playSound('tap')
      }
    }
    window.addEventListener('pointerdown', onDown)
    return () => window.removeEventListener('pointerdown', onDown)
  }, [])

  useEffect(() => {
    const cb = () => { void useStore.getState().load(); void useStore.getState().loadFeeds() }
    window.capybara.onSourcesUpdated(cb)
    const offSync = window.capybara.onSyncState((st) => setSyncState(st))
    return () => offSync()
  }, [setSyncState])

  // Cmd+K / Ctrl+K：弹出全局搜索
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || document.querySelector('dialog:modal')) return
      if ((e.metaKey || e.ctrlKey) && e.key === 'k') {
        e.preventDefault()
        setCmdkOpen(true)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [setCmdkOpen])

  // 全局快捷键：使用「设置 → 快捷键」中可配置的组合键
  useEffect(() => {
    const runAction = (action: ShortcutAction, st: ReturnType<typeof useStore.getState>) => {
      const item = st.items.find((i) => i.id === st.selectedId)
      switch (action) {
        case 'openSettings': st.openSettings('appearance'); break
        case 'focusSearch': setCmdkOpen(true); break
        case 'refresh': void st.refreshAll(); break
        case 'quickAdd': st.setQuickAddOpen(true); break
        case 'goRss': st.setView('rss'); break
        case 'goLater': st.setView('later'); break
        case 'goFavorite': st.setView('favorite'); break
        case 'goArchived': st.setView('archived'); break
        case 'goAll': st.setView('all'); break
        case 'toggleBoard':
          if (st.screen === 'board') st.setScreen('library')
          else if (st.boards.length) void st.openBoard(st.boards[0].id)
          else void st.createBoard()
          break
        case 'nextItem': st.moveSelection(1); break
        case 'prevItem': st.moveSelection(-1); break
        case 'archiveItem': if (item) void st.setStatus(item.id, 'archived'); break
        case 'laterItem': if (item) void st.setStatus(item.id, 'later'); break
        case 'favoriteItem': if (item) void st.setStatus(item.id, 'favorite'); break
        case 'openLink': if (item) st.openInBrowser(item.url); break
        case 'help': st.openSettings('shortcuts'); break
        case 'close':
          (document.activeElement as HTMLElement | null)?.blur?.()
          if (st.settingsOpen) st.closeSettings()
          if (st.quickAddOpen) st.setQuickAddOpen(false)
          break
      }
    }

    const onKey = (e: KeyboardEvent) => {
      // Let the topmost native dialog own Escape, including nested collection dialogs.
      if (e.defaultPrevented || document.querySelector('dialog:modal')) return
      const target = e.target as HTMLElement
      const typing = target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable

      // Esc：优先退出 Zen 模式，其次关闭设置模态 / 弹层
      if (e.key === 'Escape') {
        ;(target as HTMLElement).blur?.()
        const st = useStore.getState()
        if (st.zenMode) { st.exitZenMode(); e.preventDefault(); return }
        if (st.settingsOpen) st.closeSettings()
        if (st.quickAddOpen) st.setQuickAddOpen(false)
        e.preventDefault()
        return
      }

      // 「/」便利键：聚焦搜索（与可配置快捷键并存，且输入时不触发）
      if (e.key === '/' && !typing) { e.preventDefault(); setCmdkOpen(true); return }

      const st = useStore.getState()
      const combo = eventToCombo(e)
      const byCombo = new Map<string, ShortcutAction>()
      for (const k of Object.keys(st.shortcuts) as ShortcutAction[]) byCombo.set(st.shortcuts[k], k)
      const action = byCombo.get(combo)
      if (!action) return
      if (st.screen === 'bookmarks' && ['nextItem', 'prevItem', 'archiveItem', 'laterItem', 'favoriteItem', 'openLink'].includes(action)) return
      // 带 ⌘/Ctrl 的全局快捷键即使在输入框中也生效；单键快捷键仅在非输入时触发
      if (!isGlobalCombo(combo) && typing) return
      e.preventDefault()
      runAction(action, st)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const onDividerDown = (which: DividerWhich) => (e: ReactPointerEvent) => {
    dragRef.current = { which, startX: e.clientX, startW: which === 'side' ? (sideCollapsed ? 56 : sideW) : listW }
    setDragging(true)
    ;(e.currentTarget as HTMLElement).setPointerCapture(e.pointerId)
  }
  const onDividerMove = (e: ReactPointerEvent) => {
    const d = dragRef.current
    if (!d) return
    const dx = e.clientX - d.startX
    if (d.which === 'side') {
      const nw = d.startW + dx
      if (nw <= 96) { setSideCollapsed(true) }
      else { setSideCollapsed(false); setSideW(Math.min(320, Math.max(160, nw))) }
    } else {
      setListW(Math.min(420, Math.max(260, d.startW + dx)))
    }
  }
  const onDividerUp = () => {
    const d = dragRef.current
    dragRef.current = null
    setDragging(false)
    if (!d) return
    void window.capybara.invoke('settings:set', 'side_w', String(sideW))
    void window.capybara.invoke('settings:set', 'list_w', String(listW))
    void window.capybara.invoke('settings:set', 'side_collapsed', sideCollapsed ? '1' : '0')
  }

  const toggleSidebarCollapsed = () => {
    setSideCollapsed((prev) => {
      const next = !prev
      void window.capybara.invoke('settings:set', 'side_collapsed', next ? '1' : '0')
      return next
    })
  }

  const handleRefreshAll = async () => {
    if (refreshingAll) return
    setRefreshingAll(true)
    try { await refreshAll() } finally { setRefreshingAll(false) }
  }

  const sidebarStyle: CSSProperties = { width: sideCollapsed ? 56 : sideW }

  // Zen 模式下隐藏全部左侧列
  const isZen = zenMode && screen === 'library'
  const isBusyTop = itemsLoading || syncState.syncing || ghSyncing || refreshingAll
  const failedFeedCount = feeds.filter((f) => f.type === 'rss' && f.error_count > 0).length

  return (
    <div className="app">
      <div className="titlebar">
        {isBusyTop && <div className="top-progress" aria-label="加载中" />}
        <div className="tb-left">
          <button className="titlebar-hamburger" title={sideCollapsed ? '展开侧边栏' : '收起为图标轨'}
            {...pressBtn(toggleSidebarCollapsed)}>
            <Icon name={sideCollapsed ? 'panelLeftOpen' : 'panelLeftClose'} size={16} />
          </button>
        </div>

        <button className="tb-cmd" title="全局搜索与快速跳转 (⌘K)" {...pressBtn(() => setCmdkOpen(true))}>
          <Icon name="search" size={13} />
          <span>搜索文章、网站、书签或跳转…</span>
          <kbd>⌘K</kbd>
        </button>

        <div className="tb-right">
          {/* 全局实时同步状态胶囊：明确告知用户正在同步 / 已就绪 / 有异常源 */}
          {syncState.syncing ? (
            <span className="tb-sync-pill syncing" title="后台正在同步订阅源">
              <span className="sync-dot" />
              同步中 {syncState.total > 0 ? `${syncState.done}/${syncState.total}` : '…'}
            </span>
          ) : ghSyncing ? (
            <span className="tb-sync-pill syncing" title="正在同步 GitHub">
              <span className="sync-dot" />
              GitHub 同步中…
            </span>
          ) : failedFeedCount > 0 ? (
            <button className="tb-sync-pill warn" title="点击前往订阅源管理查看异常原因" onClick={() => openSettings('rss')}>
              <span className="sync-dot" />
              {failedFeedCount} 个源异常
            </button>
          ) : (
            <span className="tb-sync-pill ok" title={syncState.lastSyncAt ? `上次同步：${new Date(syncState.lastSyncAt).toLocaleTimeString('zh-CN')}` : '本地数据已就绪'}>
              <span className="sync-dot" />
              已就绪
            </span>
          )}

          <button className="tb-btn" title="快速收集链接 (N)" {...pressBtn(() => setQuickAddOpen(true))}>
            <Icon name="plus" size={14} />
            <span>收集</span>
          </button>
          <button className="tb-btn" title="全部刷新 (R)" disabled={refreshingAll || syncState.syncing} {...pressBtn(() => void handleRefreshAll())}>
            <Icon name="refresh" size={14} className={(refreshingAll || syncState.syncing) ? 'spin' : ''} />
          </button>
          {screen === 'library' && (
            <button className={`tb-btn ${isZen ? 'active' : ''}`} title={isZen ? '退出专注阅读 (Esc)' : '专注阅读'} {...pressBtn(toggleZenMode)}>
              <Icon name="maximize" size={14} />
            </button>
          )}
          <span className="hint">{version || 'v0.7.235'}</span>
        </div>
      </div>
      <div className="main">
        {!isZen && <Sidebar collapsed={sideCollapsed} style={sidebarStyle} dragging={dragging} />}
        {!isZen && <div className="divider v" onPointerDown={onDividerDown('side')} onPointerMove={onDividerMove} onPointerUp={onDividerUp} />}
        <div className="content">
          <ErrorBoundary>
            {screen === 'library' && activeSourceType === 'x_bookmark' && (
              <XHubView />
            )}
            {screen === 'library' && activeSourceType !== 'x_bookmark' && (
              <>
                {!isZen && <div className="list-pane" style={{ width: listW }}>
                  <ItemList />
                </div>}
                {!isZen && <div className="divider v" onPointerDown={onDividerDown('list')} onPointerMove={onDividerMove} onPointerUp={onDividerUp} />}
                <ReaderPane />
              </>
            )}
            {screen === 'board' && <BoardView />}
            {screen === 'bookmarks' && <BookmarkView />}
          </ErrorBoundary>
        </div>
      </div>
      <QuickAdd />
      <CommandSearch />
      {settingsOpen && <ErrorBoundary><SettingsView /></ErrorBoundary>}
      {toastMsg && (
        <div className="toast">
          <span>{toastMsg}</span>
          {toastAction && (
            <button className="toast-action" onClick={toastAction.onClick}>{toastAction.label}</button>
          )}
        </div>
      )}
      {developerMode && <NetPanel />}
    </div>
  )
}

/** 开发者模式下的浮动网络诊断面板：实时显示每个 RSS 请求的状态/耗时/字节/错误 */
function NetPanel() {
  const { netLog, setDeveloperMode } = useStore()
  const shown = netLog.slice(-80).reverse()
  const failed = netLog.filter((e) => !e.ok).length
  return (
    <div className="net-panel">
      <div className="net-head">
        <span>网络诊断{netLog.length ? ` · ${netLog.length} 条` : ''}{failed ? <b className="net-bad"> · {failed} 失败</b> : ''}</span>
        <button className="net-db" title="查看数据库" onClick={() => useStore.getState().openSettings('data')}>数据库查看 →</button>
        <button className="net-close" title="关闭开发者模式" onClick={() => setDeveloperMode(false)}>×</button>
      </div>
      <div className="net-body">
        {shown.length === 0 && <div className="net-empty">暂无请求。点「立即刷新全部源」或等待调度器抓取即可看到日志。</div>}
        {shown.map((e, i) => (
          <div key={(e.time) + '-' + i} className={`net-row ${e.ok ? '' : 'fail'}`}>
            <span className="net-status">{e.ok ? (e.status || 'OK') : (e.status || 'ERR')}</span>
            <span className="net-method">{e.method || 'GET'}</span>
            <span className="net-url" title={e.url}>{e.url}</span>
            <span className="net-meta">{e.ms}ms · {e.bytes}B</span>
            {e.error && <span className="net-err" title={e.error}>{e.error}</span>}
          </div>
        ))}
      </div>
    </div>
  )
}
