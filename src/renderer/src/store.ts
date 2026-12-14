import { create } from 'zustand'
import type { Item, ItemRow, View, Screen, Feed, Board, Card, BoardLink, NetLogEntry, MediaKind, BookmarkTreeNode, BookmarkLink } from './env'
import { applyAppearance, persistAppearance, watchSystemTheme, DEFAULT_APPEARANCE, type Appearance } from './lib/appearance'
import { DEFAULT_SHORTCUTS, parseShortcuts, type ShortcutAction } from './lib/shortcuts'
import { setSoundEnabled as audioSetEnabled, setSoundVolume as audioSetVolume, playSound } from './lib/sound'
import { setIconTheme as applyIconTheme, getIconThemeId } from './lib/icon-themes'
import { setSoundTheme as applySoundTheme, getSoundThemeId } from './lib/sound-themes'
import { isKnownMenuPalette } from './lib/menu-palettes'
import type { BoardLayoutChange } from '../../shared/board-layout'

/** 设置页标签（含新增的「快捷键」）。 */
export type SettingsTab = 'appearance' | 'rss' | 'github' | 'twitter' | 'bookmarks' | 'actions' | 'shortcuts' | 'data' | 'diag' | 'thanks' | 'ai'

interface State {
  screen: Screen
  view: View
  items: ItemRow[]
  itemsLoading: boolean
  itemsPage: number
  itemsDone: boolean
  itemsLoadingMore: boolean
  syncState: { syncing: boolean; done: number; total: number; added: number; failed: number; lastSyncAt?: string }
  setSyncState: (s: { syncing: boolean; done: number; total: number; added: number; failed: number; lastSyncAt?: string }) => void
  counts: Record<View, number>
  sourceCounts: Record<string, number>
  feeds: Feed[]
  boards: Board[]
  selectedId: number | null
  search: string
  quickAddOpen: boolean
  cmdkOpen: boolean
  activeBoardId: number | null
  boardFocusCardId: number | null
  activeSourceType: string | null
  activeFeed: string | null
  cards: Card[]
  links: BoardLink[]
  toast: string
  toastAction: { label: string; onClick: () => void } | null
  zenMode: boolean
  ghSyncing: boolean
  ghSyncError: string

  appearance: Appearance
  soundEnabled: boolean
  soundVolume: number
  logo: string

  /** 当前图标库 ID（与音效库彼此独立） */
  iconThemeId: string
  setIconTheme: (id: string) => void
  /** 当前音效库 ID */
  soundThemeId: string
  setSoundTheme: (id: string) => void
  /** 当前菜单配色方案 ID（侧边栏图标着色，与图标库正交） */
  menuPaletteId: string
  setMenuPalette: (id: string) => void

  developerMode: boolean
  netLog: NetLogEntry[]
  setDeveloperMode: (v: boolean) => void

  dbPath: string
  setDbPath: (path: string) => Promise<{ ok: boolean; error?: string }>

  settingsTab: SettingsTab
  settingsOpen: boolean
  shortcuts: Record<ShortcutAction, string>

  setScreen: (s: Screen) => void
  setView: (v: View) => void
  setSourceType: (t: string | null) => void
  setSearch: (s: string) => void
  setQuickAddOpen: (open: boolean) => void
  setCmdkOpen: (open: boolean) => void
  setActiveFeed: (name: string | null) => void
  showToast: (msg: string) => void
  toggleZenMode: () => void
  exitZenMode: () => void
  load: () => Promise<void>
  loadMoreItems: () => Promise<void>
  loadFeeds: () => Promise<void>
  loadBoards: () => Promise<void>
  select: (id: number | null, opts?: { click?: boolean }) => void
  moveSelection: (delta: number) => void
  setStatus: (id: number, status: Item['status']) => Promise<void>
  quickAdd: (url: string) => Promise<void>
  refreshAll: () => Promise<void>
  addFeed: (type: string, name: string, url: string, scheduleMin: number, kind?: MediaKind) => Promise<void>
  addManyFeeds: (list: Array<{ type: string; name: string; url: string; schedule_min?: number }>) => Promise<number>
  deleteFeed: (id: number) => Promise<void>
  refreshFeed: (id: number) => Promise<void>
  markAllRead: (view: View) => Promise<void>
  clearInbox: () => Promise<void>
  openInBrowser: (url: string, origin?: { x: number; y: number }) => void
  deleteItem: (id: number) => Promise<void>
  toggleRead: (id: number) => Promise<void>
  openBoard: (id: number, focusCardId?: number) => Promise<void>
  createBoard: () => Promise<void>
  addRefCard: (itemId: number, x: number, y: number) => void
  addCard: (partial: Partial<Card> & { _sourcePath?: string }) => Promise<Card>
  updateCard: (id: number, patch: Partial<Card> & { _sourcePath?: string }) => Promise<void>
  moveCard: (id: number, x: number, y: number) => Promise<void>
  applyBoardLayout: (boardId: number, changes: BoardLayoutChange[]) => Promise<void>
  deleteCard: (id: number) => Promise<void>
  renameBoard: (id: number, name: string) => Promise<void>
  deleteBoard: (id: number) => Promise<void>
  loadLinks: (boardId: number) => Promise<void>
  addLink: (fromId: number, toId: number, label?: string) => Promise<void>
  deleteLink: (id: number) => Promise<void>
  updateLink: (id: number, label: string) => Promise<void>
  autoPos: () => { x: number; y: number }
  fetchGithubStars: (mode?: 'incremental' | 'full') => Promise<{ added: number; updated: number; total: number; mode: 'incremental' | 'full'; rateLimit?: { limit: number; remaining: number; reset: number } }>
  retryGithubStars: () => Promise<void>
  importTwitterBookmarks: () => Promise<{ added: number; total: number }>
  xStatus: () => Promise<{ loggedIn: boolean; handle: string }>
  loginX: () => Promise<{ handle: string }>
  logoutX: () => Promise<void>
  importXBookmarks: () => Promise<{ added: number; total: number }>

  initAppearance: () => Promise<void>
  updateAppearance: (patch: Partial<Appearance>) => void
  setSoundEnabled: (enabled: boolean) => void
  setSettingsTab: (t: SettingsTab) => void
  openSettings: (tab?: SettingsTab) => void
  closeSettings: () => void
  setShortcuts: (next: Record<ShortcutAction, string>) => void
  resetShortcuts: () => void
  setSoundVolume: (volume: number) => void
  setLogo: (id: string) => void
  purge: (keepArchivedDays: number, maxItems: number) => Promise<void>

  // ===== 浏览器收藏夹 =====
  bookmarkTree: BookmarkTreeNode[]
  bookmarkLoading: boolean
  activeBookmarkFolderId: number | null
  activeBookmarkLink: BookmarkLink | null
  bookmarkRandomLink: BookmarkLink | null
  aiClassifying: boolean
  loadBookmarkTree: () => Promise<void>
  setBookmarkFolder: (folderId: number | null) => void
  selectBookmarkLink: (link: BookmarkLink | null) => void
  importBookmarks: () => Promise<{ added: number; total: number; folders: number }>
  importBrowserBookmarks: (opts: { profileId: string; groupByProfile?: boolean }) => Promise<{ added: number; total: number; folders: number }>
  createBookmarkFolder: (parentId: number, title: string) => Promise<void>
  renameBookmarkFolder: (id: number, title: string) => Promise<void>
  deleteBookmarkFolder: (id: number) => Promise<void>
  deleteBookmarkLink: (id: number) => Promise<void>
  bookmarkRandomWalk: () => Promise<void>
  aiClassifyBookmarks: () => Promise<{ ok: boolean; error: string; classified: number }>
}

/** 信息流每次分页加载条目数（滚动到底部翻页浏览历史） */
const PAGE_SIZE = 15

const emptyCounts: Record<View, number> = { rss: 0, podcast: 0, video: 0, later: 0, favorite: 0, archived: 0, all: 0 }

let loadSeq = 0

export const useStore = create<State>((set, get) => ({
  screen: 'library',
  view: 'all',
  items: [], itemsLoading: true, itemsPage: 0, itemsDone: false, itemsLoadingMore: false, counts: emptyCounts, sourceCounts: {}, feeds: [], boards: [],
  syncState: { syncing: false, done: 0, total: 0, added: 0, failed: 0 },
  setSyncState: (syncState) => set({ syncState }),
  quickAddOpen: false,
  cmdkOpen: false,
  activeBoardId: null,
  boardFocusCardId: null,
  activeSourceType: null, activeFeed: null, cards: [], links: [], toast: '', toastAction: null, zenMode: false,
  ghSyncing: false, ghSyncError: '',

  bookmarkTree: [], bookmarkLoading: false, activeBookmarkFolderId: null, activeBookmarkLink: null, bookmarkRandomLink: null, aiClassifying: false,

  appearance: DEFAULT_APPEARANCE,
  soundEnabled: false,
  soundVolume: 0.7,
  logo: '默认.png',

  iconThemeId: 'default',
  soundThemeId: 'crystal',
  menuPaletteId: 'default',

  developerMode: false,
  netLog: [],
  dbPath: '',

  settingsTab: 'appearance',
  settingsOpen: false,
  shortcuts: { ...DEFAULT_SHORTCUTS },

  setScreen: (screen) => {
    set({ screen, activeSourceType: null })
    if (screen === 'board') void get().loadBoards()
    if (screen === 'bookmarks') void get().loadBookmarkTree()
  },
  setView: (view) => { set({ view, selectedId: null, activeSourceType: null, activeFeed: null, screen: 'library', items: [], itemsLoading: true }); void get().load() },
  setSourceType: (t) => {
    // 按来源过滤时展示该来源全部条目（view=all），不再受 inbox/later 等状态限制
    set({ activeSourceType: t, view: 'all', selectedId: null, activeFeed: null, screen: 'library', items: [], itemsLoading: true })
    void get().load()
  },
  setSearch: (search) => { set({ search, itemsLoading: true }); void get().load() },
  setQuickAddOpen: (quickAddOpen) => set({ quickAddOpen }),
  setCmdkOpen: (cmdkOpen) => set({ cmdkOpen }),
  setActiveFeed: (name) => {
    const next = get().activeFeed === name ? null : name
    set({ activeFeed: next, selectedId: null, items: [], itemsLoading: true })
    void get().load()
  },
  showToast: (msg) => {
    set({ toast: msg, toastAction: null })
    setTimeout(() => { if (get().toast === msg) set({ toast: '', toastAction: null }) }, 2000)
  },

  toggleZenMode: () => set((s) => ({ zenMode: !s.zenMode })),
  exitZenMode: () => set({ zenMode: false }),

  load: async () => {
    const seq = ++loadSeq
    const { view, search, activeSourceType, activeFeed } = get()
    set({ itemsLoading: true })
    try {
      const [counts, sourceCounts, page0] = await Promise.all([
        window.capybara.invoke('items:counts') as Promise<Record<View, number>>,
        window.capybara.invoke('items:sourceCounts') as Promise<Record<string, number>>,
        window.capybara.invoke('items:listPage', view, search, activeSourceType, activeFeed, 0, PAGE_SIZE) as Promise<ItemRow[]>
      ])
      // 丢弃过期请求结果，防止快速切换视图时旧数据覆盖新视图
      if (seq !== loadSeq) return
      set({ items: page0, itemsLoading: false, itemsPage: 0, itemsDone: page0.length < PAGE_SIZE, itemsLoadingMore: false, counts, sourceCounts })
    } catch (e) {
      if (seq !== loadSeq) return
      set({ itemsLoading: false })
      const msg = (e as Error).message || String(e)
      console.error('[load] 失败:', msg, { view, activeSourceType, activeFeed })
      get().showToast('加载失败：' + msg)
    }
  },
  loadMoreItems: async () => {
    const { itemsDone, itemsLoadingMore, itemsPage, view, search, activeSourceType, activeFeed } = get()
    if (itemsDone || itemsLoadingMore) return
    set({ itemsLoadingMore: true })
    try {
      const more = await window.capybara.invoke('items:listPage', view, search, activeSourceType, activeFeed, itemsPage + 1, PAGE_SIZE) as Promise<ItemRow[]>
      if (more.length < PAGE_SIZE) set({ itemsDone: true })
      if (more.length > 0) {
        const existing = new Set(get().items.map((i) => i.id))
        const merged = get().items.concat(more.filter((i) => !existing.has(i.id)))
        set({ items: merged, itemsPage: get().itemsPage + 1 })
      }
    } finally {
      set({ itemsLoadingMore: false })
    }
  },
  loadFeeds: async () => { set({ feeds: await window.capybara.invoke('feeds:list') as Feed[] }) },
  loadBoards: async () => { set({ boards: await window.capybara.invoke('boards:list') as Board[] }) },

  // 点击条目仅选中、打开阅读面板，不再自动标记已读（已读需手动点「已读」图标或「标为已读」）
  select: (id) => {
    set({ selectedId: id })
  },
  moveSelection: (delta) => {
    const { items, selectedId } = get()
    if (!items.length) return
    const idx = items.findIndex((i) => i.id === selectedId)
    const next = idx === -1 ? 0 : Math.min(items.length - 1, Math.max(0, idx + delta))
    get().select(items[next].id)
  },
  setStatus: async (id, status) => {
    const item = get().items.find((i) => i.id === id)
    // 若已是目标状态（如在「已收藏」视图再点收藏），则取消——退回收集箱
    const canceling = item != null && item.status === status && status !== 'inbox'
    const effective = canceling ? 'inbox' : status
    const label = canceling
      ? ({ favorite: '已取消收藏', later: '已取消稍后读', archived: '已取消归档' } as Record<string, string>)[status]
      : ({ favorite: '已收藏', later: '已稍后读', archived: '已归档', inbox: '已退回收集箱' } as Record<string, string>)[status]
    try {
      const counts = await window.capybara.invoke('items:updateStatus', id, effective) as Record<View, number>
      set({ counts })
      const { items } = get()
      const next = items.filter((i) => i.id !== id)
      const removedIdx = items.findIndex((i) => i.id === id)
      const nextSel = next[Math.min(removedIdx, next.length - 1)]
      set({ items: get().view === 'all' ? items : next, selectedId: nextSel?.id ?? null })
      if (label) { get().showToast(label); playSound('mark') }
    } catch (e) {
      get().showToast('操作失败：' + (e as Error).message)
    }
  },
  quickAdd: async (url) => { await window.capybara.invoke('items:quickAdd', url); set({ quickAddOpen: false }); await get().load() },
  refreshAll: async () => {
    try {
      const r = await window.capybara.invoke('sources:refreshAll') as { total?: number; added?: number; failed?: number }
      await Promise.all([get().load(), get().loadFeeds()])
      const added = r?.added ?? 0
      const failed = r?.failed ?? 0
      if (added > 0 && failed > 0) {
        get().showToast(`刷新完成：新增 ${added} 条（${failed} 个源异常）`)
      } else if (added > 0) {
        get().showToast(`刷新完成，新增 ${added} 条内容`)
      } else if (failed > 0) {
        get().showToast(`刷新完成，${failed} 个源异常（点击顶栏状态查看）`)
      } else {
        get().showToast('全部订阅已是最新')
      }
    } catch (e) {
      get().showToast('刷新失败：' + ((e as Error).message || '未知错误'))
    }
  },

  addFeed: async (type, name, url, scheduleMin, kind) => {
    const existed = get().feeds.some((f) => f.url === url)
    try {
      const feed = await window.capybara.invoke('feeds:add', type, name, url, scheduleMin, kind ?? 'article') as Feed
      await get().loadFeeds()
      if (existed) { get().showToast('该 RSS 源已存在，已跳过'); return }
      // 新增即抓取：用户添加后立刻拉取，无需等待 ≤60s 调度（修复 RSS 逻辑：新增即刷新）
      if (feed?.id) await get().refreshFeed(feed.id)
      else get().showToast('添加失败：地址可能无效')
    } catch (e) { get().showToast('添加失败：' + (e as Error).message) }
  },
  addManyFeeds: async (list) => {
    const n = await window.capybara.invoke('feeds:addMany', list) as number
    await get().loadFeeds()
    // 批量新增后强制刷新全部（含新源），立即见效（修复 RSS 逻辑：Discover 一键添加即抓取）
    if (n > 0) await get().refreshAll()
    return n
  },
  deleteFeed: async (id) => { await window.capybara.invoke('feeds:delete', id); await get().loadFeeds() },
  refreshFeed: async (id) => {
    const n = await window.capybara.invoke('feeds:refresh', id) as number
    if (n < 0) {
      const bad = get().feeds.find((f) => f.id === id)
      get().showToast('无法获取数据：' + (bad?.last_error || '未知错误'))
    }
    await Promise.all([get().load(), get().loadFeeds()])
  },
  markAllRead: async (view) => { const counts = await window.capybara.invoke('items:markAllRead', view) as Record<View, number>; set({ counts }); playSound('complete'); await get().load() },
  clearInbox: async () => { const counts = await window.capybara.invoke('items:clearInbox') as Record<View, number>; set({ counts }); playSound('complete'); await get().load() },

  openInBrowser: (url, origin) => {
    if (url) {
      void window.capybara.invoke('shell:openExternal', url)
      playSound('open')
    }
  },
  deleteItem: async (id) => {
    const prevItems = get().items
    const idx = prevItems.findIndex((i) => i.id === id)
    if (idx < 0) return
    const removed = prevItems[idx]
    const prevSelected = get().selectedId
    playSound('delete')

    // 乐观移除，提供 4.5 秒「撤销」窗口，避免误删不可逆
    const nextItems = prevItems.filter((i) => i.id !== id)
    const nextSel = prevSelected === id ? (nextItems[Math.min(idx, nextItems.length - 1)]?.id ?? null) : prevSelected
    set({ items: nextItems, selectedId: nextSel })

    let undone = false
    const timer = window.setTimeout(async () => {
      if (undone) return
      try {
        await window.capybara.invoke('items:delete', id)
        await get().load()
      } catch { /* ignore */ }
      if (get().toast === '已删除条目') set({ toast: '', toastAction: null })
    }, 4500)

    set({
      toast: '已删除条目',
      toastAction: {
        label: '撤销',
        onClick: () => {
          undone = true
          window.clearTimeout(timer)
          const cur = get().items
          if (!cur.some((i) => i.id === removed.id)) {
            const restored = [...cur]
            restored.splice(Math.min(idx, restored.length), 0, removed)
            set({ items: restored, selectedId: prevSelected ?? removed.id })
          }
          set({ toast: '已撤销删除', toastAction: null })
          setTimeout(() => { if (get().toast === '已撤销删除') set({ toast: '' }) }, 1500)
        }
      }
    })
  },
  toggleRead: async (id) => {
    const it = get().items.find((i) => i.id === id)
    const next = !(it?.is_read)
    await window.capybara.invoke('items:setRead', id, next)
    set({ items: get().items.map((i) => i.id === id ? { ...i, is_read: next ? 1 : 0 } : i) })
    // RSS（未读）视图中标记为已读后，立即重载使其离开未读列表
    if (get().view === 'rss' && next) void get().load()
  },

  openBoard: async (id, focusCardId) => {
    const [cards, links] = await Promise.all([
      window.capybara.invoke('boards:cards', id) as Promise<Card[]>,
      window.capybara.invoke('boards:links', id) as Promise<BoardLink[]>
    ])
    set({ activeBoardId: id, boardFocusCardId: focusCardId ?? null, cards, links, screen: 'board' })
  },
  createBoard: async () => {
    const b = await window.capybara.invoke('boards:create', '未命名白板') as Board
    set({ activeBoardId: b.id, boardFocusCardId: null, cards: [], links: [], screen: 'board' })
    await get().loadBoards()
  },
  addRefCard: (itemId, x?, y?) => {
    // 自包含：把引用条目的标题/摘要直接写进卡片，避免白板再去整库 join（修复 #9）
    const it = get().items.find((i) => i.id === itemId)
    const pos = (x != null && y != null) ? { x, y } : get().autoPos()
    void get().addCard({
      kind: 'ref', item_id: itemId, x: pos.x, y: pos.y, w: 240, h: 140,
      title: it?.title ?? '', body: it?.summary ?? ''
    })
  },
  addCard: async (partial) => {
    const id = get().activeBoardId
    if (id == null) { get().showToast('请先打开一个白板'); throw new Error('no active board') }
    const card = await window.capybara.invoke('boards:addCard', {
      board_id: id,
      kind: partial.kind ?? 'text',
      item_id: partial.item_id ?? null,
      x: partial.x ?? 80, y: partial.y ?? 80, w: partial.w ?? 240, h: partial.h ?? 140,
      title: partial.title ?? '', body: partial.body ?? '', payload: partial.payload ?? '{}',
      _sourcePath: (partial as { _sourcePath?: string })._sourcePath
    }) as Card
    set({ cards: [...get().cards, card] })
    playSound('lift')
    return card
  },
  updateCard: async (cid, patch) => {
    const card = await window.capybara.invoke('boards:updateCard', cid, {
      title: patch.title, body: patch.body, payload: patch.payload,
      w: patch.w, h: patch.h, kind: patch.kind, item_id: patch.item_id
    }, (patch as { _sourcePath?: string })._sourcePath) as Card
    set({ cards: get().cards.map((c) => c.id === cid ? card : c) })
  },
  moveCard: async (cid, x, y) => {
    await window.capybara.invoke('boards:moveCard', cid, x, y)
    set({ cards: get().cards.map((c) => c.id === cid ? { ...c, x, y } : c) })
  },
  applyBoardLayout: async (boardId, changes) => {
    const cards = await window.capybara.invoke('boards:applyLayout', boardId, changes) as Card[]
    if (get().activeBoardId !== boardId) return
    const updated = new Map(cards.map((card) => [card.id, card]))
    set({ cards: get().cards.map((card) => updated.get(card.id) ?? card) })
  },
  deleteCard: async (cid) => {
    await window.capybara.invoke('boards:deleteCard', cid)
    set({ cards: get().cards.filter((c) => c.id !== cid), links: get().links.filter((l) => l.from_id !== cid && l.to_id !== cid) })
  },
  loadLinks: async (boardId) => { set({ links: await window.capybara.invoke('boards:links', boardId) as BoardLink[] }) },
  addLink: async (fromId, toId, label = '') => {
    const id = get().activeBoardId
    if (id == null) return
    const link = await window.capybara.invoke('boards:addLink', id, fromId, toId, label) as BoardLink | null
    if (link) set({ links: [...get().links, link] })
    else get().showToast('已存在该连线')
  },
  deleteLink: async (lid) => { await window.capybara.invoke('boards:deleteLink', lid); set({ links: get().links.filter((l) => l.id !== lid) }) },
  updateLink: async (lid, label) => {
    await window.capybara.invoke('boards:updateLink', lid, label)
    set({ links: get().links.map((l) => l.id === lid ? { ...l, label } : l) })
  },
  autoPos: () => {
    const cards = get().cards
    const W = 240, H = 140, gap = 24, ox = 40, oy = 40, cols = 4
    for (let row = 0; row < 60; row++) {
      for (let col = 0; col < cols; col++) {
        const x = ox + col * (W + gap), y = oy + row * (H + gap)
        const hit = cards.some((c) => c.x < x + W && x < c.x + W && c.y < y + H && y < c.y + H)
        if (!hit) return { x, y }
      }
    }
    return { x: ox, y: oy }
  },
  renameBoard: async (id, name) => {
    try {
      await window.capybara.invoke('boards:rename', id, name)
      set({ boards: get().boards.map((b) => b.id === id ? { ...b, name } : b) })
    } catch (err) {
      get().showToast('重命名失败：' + (err instanceof Error ? err.message : String(err)))
    }
  },
  deleteBoard: async (id) => {
    await window.capybara.invoke('boards:delete', id)
    const boards = get().boards.filter((b) => b.id !== id)
    const wasActive = get().activeBoardId === id
    set({
      boards,
      activeBoardId: wasActive ? null : get().activeBoardId,
      screen: wasActive ? 'library' : get().screen,
      cards: wasActive ? [] : get().cards,
      links: wasActive ? [] : get().links
    })
  },

  fetchGithubStars: async (mode = 'incremental') => {
    set({ ghSyncing: true, ghSyncError: '' })
    try {
      const r = await window.capybara.invoke('github:fetchStars', { mode }) as {
        added: number; updated: number; total: number; mode: 'incremental' | 'full'; rateLimit?: { limit: number; remaining: number; reset: number }
      }
      await get().load()
      if (r.added > 0) {
        get().showToast(`GitHub 已同步，新增 ${r.added} 条`)
      } else if (r.updated > 0) {
        get().showToast(`GitHub 已更新 ${r.updated} 条仓库信息`)
      } else {
        get().showToast('GitHub 已是最新')
      }
      return r
    } catch (e) {
      const msg = (e as Error).message || 'GitHub Star 同步失败'
      set({ ghSyncError: msg })
      throw e
    } finally {
      set({ ghSyncing: false })
    }
  },

  retryGithubStars: async () => {
    try {
      await get().fetchGithubStars('incremental')
    } catch (e) {
      get().showToast('同步失败：' + ((e as Error).message || '未知错误'))
    }
  },
  importTwitterBookmarks: async () => {
    const r = await window.capybara.invoke('twitter:importBookmarks') as { added: number; total: number }
    await get().load()
    return r
  },
  xStatus: async () => {
    return await window.capybara.invoke('x:status') as { loggedIn: boolean; handle: string }
  },
  loginX: async () => {
    const r = await window.capybara.invoke('x:login') as { handle: string }
    return r
  },
  logoutX: async () => {
    await window.capybara.invoke('x:logout')
  },
  importXBookmarks: async () => {
    const r = await window.capybara.invoke('x:importBookmarks') as { added: number; total: number }
    await get().load()
    return r
  },

  initAppearance: async () => {
    // 一次性拉取启动所需的全部设置（外观 / 音效 / 快捷键 / 开发者模式），把原先多次顺序 IPC 合并为 1 次，缩短首屏
    const boot = await window.capybara.invoke('app:bootstrap') as {
      appearance: Appearance
      soundEnabled: boolean
      soundVolume: number
      shortcuts?: string | null
      developerMode: boolean
      logo?: string | null
      iconTheme?: string | null
      soundTheme?: string | null
      menuPalette?: string | null
    }
    const a = boot.appearance
    applyAppearance(a)
    audioSetEnabled(boot.soundEnabled)
    audioSetVolume(boot.soundVolume)
    set({ appearance: a, soundEnabled: boot.soundEnabled, soundVolume: boot.soundVolume, shortcuts: parseShortcuts(boot.shortcuts), developerMode: boot.developerMode, logo: boot.logo || '默认.png' })
    // 恢复图标库 / 音效库（两者彼此独立，各自持久化）
    const iconId = boot.iconTheme || 'default'
    const soundId = boot.soundTheme || 'crystal'
    applyIconTheme(iconId)
    applySoundTheme(soundId)
    // 菜单配色：非法 ID 兜底为默认（跟随界面配色）
    const menuPaletteId = boot.menuPalette && isKnownMenuPalette(boot.menuPalette) ? boot.menuPalette : 'default'
    // 音效主题：已删除的主题（如 laser / metal）回退到 crystal
    const resolvedSoundId = getSoundThemeId()
    if (resolvedSoundId !== soundId) {
      void window.capybara.invoke('settings:set', 'sound_theme', resolvedSoundId)
    }
    set({ iconThemeId: getIconThemeId(), soundThemeId: resolvedSoundId, menuPaletteId })
    // 加载当前数据库路径配置
    void window.capybara.invoke('settings:getDbPath').then((p: unknown) => { if (typeof p === 'string') set({ dbPath: p }) })
    // 系统亮暗偏好变化时，system 模式下跟随切换（重新应用 .dark 类）
    watchSystemTheme(() => {
      if (get().appearance.theme === 'system') applyAppearance(get().appearance)
    })
    // 网络诊断日志：开发者模式下持续追加，供应用内浮动面板显示（最多保留 300 条）
    window.capybara.onNetLog((entry) => {
      if (!get().developerMode) return
      const next = get().netLog.concat(entry)
      if (next.length > 300) next.splice(0, next.length - 300)
      set({ netLog: next })
    })
  },
  setDeveloperMode: (v) => {
    void window.capybara.invoke('settings:set', 'developer_mode', v ? '1' : '0')
    void window.capybara.invoke('devtools:toggle')
    set({ developerMode: v })
  },
  setDbPath: async (pathVal) => {
    const r = await window.capybara.invoke('settings:setDbPath', pathVal) as { ok: boolean; error?: string }
    if (r.ok) set({ dbPath: pathVal })
    return r
  },
  updateAppearance: (patch) => {
    const next = { ...get().appearance, ...patch }
    persistAppearance(patch)
    applyAppearance(next)
    set({ appearance: next })
    playSound('style')
  },
  setSoundEnabled: (enabled) => {
    audioSetEnabled(enabled)
    void window.capybara.invoke('settings:set', 'sound_enabled', enabled ? '1' : '0')
    set({ soundEnabled: enabled })
    if (enabled) playSound('toggle')
  },
  setSoundVolume: (v) => {
    audioSetVolume(v)
    void window.capybara.invoke('settings:set', 'sound_volume', String(v))
    set({ soundVolume: v })
  },
  setIconTheme: (id) => {
    applyIconTheme(id)
    // 未注册的主题 ID 会被 applyIconTheme 忽略，此处以实际生效值为准
    if (getIconThemeId() !== id) return
    void window.capybara.invoke('settings:set', 'icon_theme', id)
    set({ iconThemeId: id })
    playSound('style')
  },
  setSoundTheme: (id) => {
    applySoundTheme(id)
    if (getSoundThemeId() !== id) return
    void window.capybara.invoke('settings:set', 'sound_theme', id)
    set({ soundThemeId: id })
    playSound('style')
  },
  setMenuPalette: (id) => {
    // 未注册的方案 ID 直接忽略，避免持久化脏值
    if (!isKnownMenuPalette(id)) return
    void window.capybara.invoke('settings:set', 'menu_palette', id)
    set({ menuPaletteId: id })
    playSound('style')
  },
  setLogo: async (id) => {
    try {
      const saved = await window.capybara.invoke('app:setLogo', id)
      set({ logo: id })
      playSound('style')
      if (!saved) get().showToast('已更新运行中的图标。无法保存退出后的图标，请检查应用写入权限。')
    } catch {
      get().showToast('图标切换失败，请重新选择')
    }
  },
  setSettingsTab: (t) => set({ settingsTab: t }),
  openSettings: (tab) => {
    set({ settingsTab: tab ?? 'appearance', settingsOpen: true })
  },
  closeSettings: () => set({ settingsOpen: false }),
  setShortcuts: (next) => {
    void window.capybara.invoke('settings:set', 'shortcuts', JSON.stringify(next))
    set({ shortcuts: next })
  },
  resetShortcuts: () => {
    void window.capybara.invoke('settings:set', 'shortcuts', JSON.stringify(DEFAULT_SHORTCUTS))
    set({ shortcuts: { ...DEFAULT_SHORTCUTS } })
  },
  purge: async (keepDays, maxItems) => {
    const r = await window.capybara.invoke('settings:purge', keepDays, maxItems) as { purged: number }
    playSound('complete')
    get().showToast(`已清理 ${r.purged} 条归档内容`)
    await get().load()
  },

  // ===== 浏览器收藏夹 =====
  loadBookmarkTree: async () => {
    set({ bookmarkLoading: true })
    try {
      const tree = await window.capybara.invoke('bookmarks:tree') as BookmarkTreeNode[]
      set({ bookmarkTree: tree })
    } finally {
      set({ bookmarkLoading: false })
    }
  },
  setBookmarkFolder: (folderId) => {
    set({ activeBookmarkFolderId: folderId, activeBookmarkLink: null, bookmarkRandomLink: null })
  },
  selectBookmarkLink: (link) => {
    set({ activeBookmarkLink: link, bookmarkRandomLink: null })
  },
  importBrowserBookmarks: async (opts) => {
    try {
      const r = await window.capybara.invoke('bookmarks:importFromBrowser', opts) as { added: number; total: number; folders: number }
      await get().loadBookmarkTree()
      if (r.total === 0) {
        get().showToast('该浏览器 Profile 中没有可导入的书签')
      } else {
        set({ activeBookmarkFolderId: 1, activeBookmarkLink: null, bookmarkRandomLink: null })
        get().showToast(
          r.added > 0
            ? `已从浏览器导入 ${r.added} 个新书签（共解析 ${r.total} 个，${r.folders} 个文件夹）`
            : `已是最新（共扫描 ${r.total} 个书签，均已存在）`
        )
      }
      return r
    } catch (e) {
      get().showToast('浏览器导入失败：' + (e as Error).message)
      throw e
    }
  },
  importBookmarks: async () => {
    try {
      const r = await window.capybara.invoke('bookmarks:import') as { added: number; total: number; folders: number }
      await get().loadBookmarkTree()
      if (r.total === 0) {
        get().showToast('未解析到任何书签，请检查文件格式是否为浏览器导出的 HTML')
      } else {
        // 导入成功后自动选中根文件夹，让右栏立即显示数据
        set({ activeBookmarkFolderId: 1, activeBookmarkLink: null, bookmarkRandomLink: null })
        get().showToast(`已导入 ${r.added} 个书签（共 ${r.total} 个，${r.folders} 个文件夹）`)
      }
      return r
    } catch (e) {
      get().showToast('导入失败：' + (e as Error).message)
      throw e
    }
  },
  createBookmarkFolder: async (parentId, title) => {
    await window.capybara.invoke('bookmarks:createFolder', parentId, title)
    await get().loadBookmarkTree()
  },
  renameBookmarkFolder: async (id, title) => {
    await window.capybara.invoke('bookmarks:renameFolder', id, title)
    await get().loadBookmarkTree()
  },
  deleteBookmarkFolder: async (id) => {
    await window.capybara.invoke('bookmarks:deleteFolder', id)
    await get().loadBookmarkTree()
    get().showToast('已删除文件夹')
  },
  deleteBookmarkLink: async (id) => {
    await window.capybara.invoke('bookmarks:deleteLink', id)
    await get().loadBookmarkTree()
    if (get().activeBookmarkLink?.id === id) set({ activeBookmarkLink: null })
    get().showToast('已删除书签')
  },
  bookmarkRandomWalk: async () => {
    const tree = get().bookmarkTree
    if (!tree.length) return
    const allLinks: BookmarkLink[] = []
    const collect = (nodes: BookmarkTreeNode[]) => {
      for (const node of nodes) {
        allLinks.push(...node.links)
        collect(node.children)
      }
    }
    collect(tree)
    if (allLinks.length === 0) { get().showToast('暂无书签'); return }
    const random = allLinks[Math.floor(Math.random() * allLinks.length)]
    set({ bookmarkRandomLink: random, activeBookmarkLink: random })
    get().showToast(`🎲 ${random.title.slice(0, 20)}`)
  },
  aiClassifyBookmarks: async () => {
    set({ aiClassifying: true })
    try {
      const r = await window.capybara.invoke('bookmarks:aiClassify') as { ok: boolean; error: string; classified: number }
      if (r.ok) {
        get().showToast(`AI 已归类 ${r.classified} 个书签`)
        await get().loadBookmarkTree()
      } else {
        get().showToast(`归类失败：${r.error}`)
      }
      return r
    } finally {
      set({ aiClassifying: false })
    }
  }
}))
