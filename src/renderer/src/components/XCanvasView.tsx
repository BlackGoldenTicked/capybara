/**
 * X（Twitter）书签大画布视图（Masonry 瀑布流社交卡片墙）
 *
 * - 类似 Mymind / Readwise Reader 视觉画布：每条推文都是独立、精致的原生社交卡片；
 * - 100% 匹配当前明暗主题表面色，彻底解决暗色主题下 iframe 白色大边框的问题；
 * - 本地持久化磁盘缓存（x-cards-cache.json）：首次进入秒读缓存，后台温和补全未缓存卡片，
 *   二次打开瞬间加载，支持一键补全全部缓存、筛选、搜索、大图 Lightbox、卡片详情浮窗与一键存白板。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import type { Item, ItemRow, XCardMeta } from '../env'
import { extractTweetId } from '../lib/tweet'
import { saveArticleToBoard } from '../lib/reader-kit'
import { XCard, resolveCardPhotos } from './XCard'
import { Icon } from './icons'

type FilterKind = 'all' | 'media' | 'favorite' | 'later'
type DensityKind = 'auto' | '3' | '4'

const DENSITY_STORAGE_KEY = 'capybara_x_canvas_density'

function loadSavedDensity(): DensityKind {
  try {
    const v = localStorage.getItem(DENSITY_STORAGE_KEY)
    if (v === '3' || v === '4' || v === 'auto') return v
  } catch { /* ignore */ }
  return 'auto'
}

export function XCanvasView() {
  const {
    sourceCounts,
    openInBrowser,
    setStatus,
    deleteItem,
    importTwitterBookmarks,
    openSettings,
    loadBoards,
    showToast
  } = useStore()

  const [items, setItems] = useState<ItemRow[]>([])
  const [loading, setLoading] = useState(true)
  const [metaMap, setMetaMap] = useState<Record<string, XCardMeta>>({})
  const [query, setQuery] = useState('')
  const [filter, setFilter] = useState<FilterKind>('all')
  const [density, setDensity] = useState<DensityKind>(loadSavedDensity)
  const [enriching, setEnriching] = useState(false)
  const [enrichProgress, setEnrichProgress] = useState<{ done: number; total: number } | null>(null)
  const [refreshingIds, setRefreshingIds] = useState<Record<string, boolean>>({})
  const [activeItem, setActiveItem] = useState<ItemRow | null>(null)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)

  const autoEnrichedRef = useRef(false)
  const abortEnrichRef = useRef(false)
  const xCount = sourceCounts['x_bookmark'] ?? 0

  /** 加载全部 X 书签 + 瞬间命中本地磁盘缓存 */
  const fetchItemsAndCache = useCallback(async () => {
    setLoading(true)
    try {
      const rows = await window.capybara.invoke('items:list', 'all', '', 'x_bookmark') as ItemRow[]
      const list = Array.isArray(rows) ? rows : []
      setItems(list)

      const ids = list
        .map((r) => extractTweetId(r.url))
        .filter((id): id is string => Boolean(id))

      if (ids.length > 0) {
        const cached = await window.capybara.invoke('x:getCachedCards', ids) as Record<string, XCardMeta>
        if (cached && typeof cached === 'object') {
          setMetaMap((prev) => ({ ...prev, ...cached }))
        }
      }
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void fetchItemsAndCache()
  }, [fetchItemsAndCache, xCount])

  useEffect(() => {
    return () => { abortEnrichRef.current = true }
  }, [])

  /** 批量并发拉取未缓存的推文元数据并落盘缓存 */
  const enrichCards = useCallback(async (tweetIds: string[], opts?: { silent?: boolean }) => {
    if (tweetIds.length === 0 || enriching) return
    abortEnrichRef.current = false
    setEnriching(true)
    setEnrichProgress({ done: 0, total: tweetIds.length })

    let done = 0
    let okCount = 0
    const queue = [...tweetIds]
    const workers = Array.from({ length: Math.min(3, queue.length) }, async () => {
      while (queue.length > 0 && !abortEnrichRef.current) {
        const id = queue.shift()!
        try {
          const meta = await window.capybara.invoke('x:fetchCard', id, false) as XCardMeta | null
          if (meta) {
            okCount++
            setMetaMap((prev) => ({ ...prev, [id]: meta }))
          }
        } catch { /* 单条失败跳过 */ }
        done++
        setEnrichProgress({ done, total: tweetIds.length })
      }
    })

    await Promise.all(workers)
    setEnriching(false)
    setEnrichProgress(null)
    if (!opts?.silent && okCount > 0) {
      showToast(`已缓存 ${okCount} 张 X 卡片详情，后续打开将瞬间加载`)
    }
  }, [enriching, showToast])

  /** 首次打开画布时，自动温和补全前 15 张尚未缓存的卡片 */
  useEffect(() => {
    if (loading || items.length === 0 || autoEnrichedRef.current) return
    autoEnrichedRef.current = true
    const missing: string[] = []
    for (const r of items) {
      const id = extractTweetId(r.url)
      if (id && !metaMap[id]) {
        missing.push(id)
        if (missing.length >= 15) break
      }
    }
    if (missing.length > 0) {
      void enrichCards(missing, { silent: true })
    }
  }, [loading, items, metaMap, enrichCards])

  /** Esc 关闭大图或详情浮窗 */
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (lightbox) { setLightbox(null); e.stopPropagation() }
      else if (activeItem) { setActiveItem(null); e.stopPropagation() }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [lightbox, activeItem])

  const changeDensity = (d: DensityKind) => {
    setDensity(d)
    try { localStorage.setItem(DENSITY_STORAGE_KEY, d) } catch { /* ignore */ }
  }

  /** 统计已缓存进度 */
  const { cachedCount, uncachedIds } = useMemo(() => {
    let cached = 0
    const missing: string[] = []
    for (const r of items) {
      const id = extractTweetId(r.url)
      if (!id) continue
      if (metaMap[id]) cached++
      else missing.push(id)
    }
    return { cachedCount: cached, uncachedIds: missing }
  }, [items, metaMap])

  /** 过滤与即时搜索 */
  const filteredItems = useMemo(() => {
    const q = query.trim().toLowerCase()
    return items.filter((item) => {
      const id = extractTweetId(item.url)
      const meta = id ? metaMap[id] : undefined

      if (filter === 'favorite' && item.status !== 'favorite') return false
      if (filter === 'later' && item.status !== 'later') return false
      if (filter === 'media' && resolveCardPhotos(item, meta).length === 0) return false

      if (q) {
        const hay = [
          item.title,
          item.summary,
          item.author,
          item.url,
          meta?.name,
          meta?.screenName,
          meta?.text,
          meta?.quote?.text,
          meta?.quote?.name
        ].filter(Boolean).join('\n').toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [items, metaMap, filter, query])

  const handleToggleStatus = async (item: ItemRow, target: 'later' | 'favorite') => {
    const next = item.status === target ? 'inbox' : target
    setItems((prev) => prev.map((r) => (r.id === item.id ? { ...r, status: next } : r)))
    setActiveItem((prev) => (prev && prev.id === item.id ? { ...prev, status: next } : prev))
    await setStatus(item.id, next)
  }

  const handleSaveToBoard = async (item: ItemRow) => {
    const id = extractTweetId(item.url)
    const meta = id ? metaMap[id] : undefined
    const enrichedItem: Item = {
      ...item,
      title: meta?.name ? `${meta.name} (@${meta.screenName})` : item.title,
      author: meta?.name || item.author,
      summary: meta?.text || item.summary,
      content_text: meta?.text || item.summary,
      content_html: '',
      transcript: ''
    }
    const { board } = await saveArticleToBoard(enrichedItem, null)
    await loadBoards()
    showToast(`已将该推文卡片存入白板「${board.name || '知识花园'}」`)
  }

  const handleDelete = async (item: ItemRow) => {
    setItems((prev) => prev.filter((r) => r.id !== item.id))
    if (activeItem?.id === item.id) setActiveItem(null)
    await deleteItem(item.id)
  }

  const handleRefreshSingle = async (item: ItemRow) => {
    const id = extractTweetId(item.url)
    if (!id) return
    setRefreshingIds((prev) => ({ ...prev, [id]: true }))
    try {
      const meta = await window.capybara.invoke('x:fetchCard', id, true) as XCardMeta | null
      if (meta) {
        setMetaMap((prev) => ({ ...prev, [id]: meta }))
        showToast('已更新该卡片详情并写入本地缓存')
      } else {
        showToast('暂未获取到该推文详情（可能受网络或删帖限制）')
      }
    } finally {
      setRefreshingIds((prev) => ({ ...prev, [id]: false }))
    }
  }

  const handleImport = async () => {
    if (importing) return
    setImporting(true)
    try {
      const r = await importTwitterBookmarks()
      if (r && r.added > 0) {
        autoEnrichedRef.current = false
        await fetchItemsAndCache()
      }
    } finally {
      setImporting(false)
    }
  }

  const activeMeta = activeItem ? (() => {
    const id = extractTweetId(activeItem.url)
    return id ? metaMap[id] : undefined
  })() : undefined

  return (
    <section className="x-canvas">
      {/* 顶部大画布工具栏 */}
      <header className="x-canvas-toolbar">
        <div className="xct-left">
          <div className="xct-title-wrap">
            <Icon name="twitter" size={16} />
            <h2 className="xct-title">X 书签画布</h2>
            <span className="xct-count">{filteredItems.length}</span>
            {items.length > 0 && (
              <span className="xct-cache-pill" title="已持久化缓存到本地磁盘，再次打开瞬间加载">
                <span className="xct-cache-dot" />
                已缓存 {cachedCount}/{items.length}
              </span>
            )}
          </div>

          <div className="xct-filters">
            {([
              ['all', '全部'],
              ['media', '含图片'],
              ['favorite', '标星收藏'],
              ['later', '稍后读']
            ] as Array<[FilterKind, string]>).map(([k, label]) => (
              <button
                key={k}
                className={`xct-chip ${filter === k ? 'active' : ''}`}
                onClick={() => setFilter(k)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>

        <div className="xct-right">
          <div className="xct-search">
            <Icon name="search" size={13} />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="搜索推文、@作者、引用内容…"
            />
            {query && (
              <button className="xct-search-clear" onClick={() => setQuery('')} title="清空搜索">
                <Icon name="close" size={12} />
              </button>
            )}
          </div>

          <div className="xct-density" title="切换画布列数">
            {([['auto', '自动'], ['3', '3列'], ['4', '4列']] as Array<[DensityKind, string]>).map(([d, label]) => (
              <button
                key={d}
                className={density === d ? 'active' : ''}
                onClick={() => changeDensity(d)}
              >
                {label}
              </button>
            ))}
          </div>

          {uncachedIds.length > 0 && (
            <button
              className="xct-btn"
              disabled={enriching}
              onClick={() => void enrichCards(uncachedIds)}
              title="批量拉取剩余推文的头像、多图和互动数据并缓存在本地"
            >
              <Icon name="refresh" size={13} className={enriching ? 'spin' : ''} />
              <span>
                {enriching && enrichProgress
                  ? `缓存中 ${enrichProgress.done}/${enrichProgress.total}`
                  : `补全缓存 (${uncachedIds.length})`}
              </span>
            </button>
          )}

          <button
            className="xct-btn primary"
            disabled={importing}
            onClick={() => void handleImport()}
            title="从本地导入 X 书签 JSON / HTML / CSV 文件"
          >
            <Icon name="upload" size={13} />
            <span>{importing ? '导入中…' : '导入文件'}</span>
          </button>

          <button
            className="xct-btn icon-only"
            onClick={() => openSettings('twitter')}
            title="X 书签导入说明与管理"
          >
            <Icon name="settings" size={14} />
          </button>
        </div>
      </header>

      {/* 画布滚动区 */}
      <div className="x-canvas-body">
        {loading && items.length === 0 ? (
          <div className="x-canvas-empty">
            <span className="te-spinner" />
            <p>正在加载 X 书签画布…</p>
          </div>
        ) : items.length === 0 ? (
          <div className="x-canvas-empty">
            <div className="xce-icon"><Icon name="twitter" size={28} /></div>
            <h3>你的 X 社交灵感画布还是空的</h3>
            <p>导入导出的 X 书签文件（JSON / CSV / HTML），即可在这里以瀑布流大画布卡片形式浏览，并自动本地缓存，随时秒开。</p>
            <div className="xce-actions">
              <button className="xct-btn primary" onClick={() => void handleImport()} disabled={importing}>
                <Icon name="upload" size={14} /> 选择文件导入 X 书签
              </button>
              <button className="xct-btn" onClick={() => openSettings('twitter')}>
                查看导出与导入说明
              </button>
            </div>
          </div>
        ) : filteredItems.length === 0 ? (
          <div className="x-canvas-empty">
            <h3>没有匹配的 X 卡片</h3>
            <p>试试调整筛选条件或清空搜索关键词。</p>
            <button className="xct-btn" onClick={() => { setQuery(''); setFilter('all') }}>
              重置筛选
            </button>
          </div>
        ) : (
          <div className={`x-masonry x-masonry--${density}`}>
            {filteredItems.map((item) => {
              const id = extractTweetId(item.url)
              const meta = id ? metaMap[id] : undefined
              return (
                <div key={item.id} className="x-masonry-cell">
                  <XCard
                    item={item}
                    meta={meta}
                    variant="canvas"
                    refreshing={Boolean(id && refreshingIds[id])}
                    onOpenDetail={() => setActiveItem(item)}
                    onOpenExternal={openInBrowser}
                    onZoomImage={(src) => setLightbox(src)}
                    onToggleStatus={(st) => void handleToggleStatus(item, st)}
                    onSaveToBoard={() => void handleSaveToBoard(item)}
                    onDelete={() => void handleDelete(item)}
                    onRefreshMeta={id ? () => void handleRefreshSingle(item) : undefined}
                  />
                </div>
              )
            })}
          </div>
        )}
      </div>

      {/* 卡片聚焦阅读浮窗 */}
      {activeItem && (
        <div className="x-modal-backdrop" onClick={() => setActiveItem(null)}>
          <div className="x-modal" onClick={(e) => e.stopPropagation()}>
            <div className="x-modal-bar">
              <span className="x-modal-title">推文详情</span>
              <div className="x-modal-bar-actions">
                <button
                  className="xct-btn"
                  onClick={() => void handleSaveToBoard(activeItem)}
                >
                  <Icon name="board" size={13} /> 存入白板
                </button>
                <button
                  className="xct-btn"
                  onClick={(e) => openInBrowser(activeItem.url, { x: e.clientX, y: e.clientY })}
                >
                  <Icon name="external" size={13} /> 在 X 中打开
                </button>
                <button
                  className="xct-btn icon-only"
                  onClick={() => setActiveItem(null)}
                  title="关闭 (Esc)"
                >
                  <Icon name="close" size={14} />
                </button>
              </div>
            </div>
            <div className="x-modal-body">
              <XCard
                item={activeItem}
                meta={activeMeta}
                variant="modal"
                refreshing={Boolean(extractTweetId(activeItem.url) && refreshingIds[extractTweetId(activeItem.url)!])}
                onOpenExternal={openInBrowser}
                onZoomImage={(src) => setLightbox(src)}
                onToggleStatus={(st) => void handleToggleStatus(activeItem, st)}
                onSaveToBoard={() => void handleSaveToBoard(activeItem)}
                onDelete={() => void handleDelete(activeItem)}
                onRefreshMeta={() => void handleRefreshSingle(activeItem)}
              />
            </div>
          </div>
        </div>
      )}

      {/* 高清图片 Lightbox */}
      {lightbox && (
        <div className="lightbox" onClick={() => setLightbox(null)}>
          <img src={lightbox} alt="" onClick={(e) => e.stopPropagation()} />
          <span className="lightbox-hint">点击任意处或按 Esc 关闭</span>
        </div>
      )}
    </section>
  )
}
