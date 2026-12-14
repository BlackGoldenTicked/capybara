import { useEffect, useRef, useState, useCallback, useMemo } from 'react'
import { useStore } from '../store'
import type { ItemRow } from '../env'
import { Icon } from './icons'
import { press } from '../lib/press'
import { indexWebsites, websiteResults, type Website } from '../lib/bookmark-library'

export function CommandSearch() {
  const { cmdkOpen, setCmdkOpen, setSearch, select, setSourceType, setView } = useStore()
  const [query, setQuery] = useState('')
  const [results, setResults] = useState<ItemRow[]>([])
  const [loading, setLoading] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)

  const tree = useStore(s => s.bookmarkTree)
  const sites = useMemo(() => cmdkOpen ? indexWebsites(tree).sites : [], [cmdkOpen, tree])
  const matches = useMemo(() => query.trim() ? websiteResults(sites, 'all', query, 'new').slice(0, 20) : [], [sites, query])
  const siteFirst = useStore(s => s.screen === 'bookmarks')
  const split = siteFirst ? 0 : 5
  const all: (Website | ItemRow)[] = [...results.slice(0, split), ...matches, ...results.slice(split)]

  // 打开时聚焦输入框
  useEffect(() => {
    if (cmdkOpen) {
      if (!tree.length) void useStore.getState().loadBookmarkTree()
      setQuery('')
      setResults([])
      setActiveIndex(0)
      setLoading(false)
      setTimeout(() => inputRef.current?.focus(), 30)
    }
  }, [cmdkOpen])

  // 防抖搜索
  useEffect(() => {
    if (!cmdkOpen) return
    let alive = true
    setResults([])
    if (!query.trim()) { setResults([]); setLoading(false); return }
    setLoading(true)
    const searchTimer = setTimeout(async () => {
      try {
        const rows = await window.capybara.invoke('items:list', 'all', query.trim(), '__search_all__', null) as ItemRow[]
        if (alive) setResults(rows.slice(0, 50))
      } catch { if (alive) setResults([]) }
      if (alive) setLoading(false)
    }, 200)
    return () => { alive = false; clearTimeout(searchTimer) }
  }, [query, cmdkOpen])

  // 滚动到激活项
  useEffect(() => {
    const el = listRef.current?.querySelector<HTMLElement>(`[data-idx="${activeIndex}"]`)
    el?.scrollIntoView({ block: 'nearest' })
  }, [activeIndex, results, matches])

  const handleSelect = useCallback((item: ItemRow) => {
    // 根据来源类型导航到对应视图
    if (item.source_type === 'github') {
      setSourceType('github')
    } else if (item.source_type === 'x_bookmark') {
      setSourceType('x_bookmark')
    } else {
      setSourceType(null)
      setView('all')
    }
    // 设置搜索词以便列表中过滤到该项
    setSearch('')
    // 选中该条目并跳到阅读视图
    setTimeout(() => select(item.id, { click: true }), 50)
    setCmdkOpen(false)
  }, [setSourceType, setView, setSearch, select, setCmdkOpen])

  const choose = (item: Website | ItemRow) => {
    if (!('ancestors' in item)) return handleSelect(item)
    setCmdkOpen(false)
    useStore.setState({ bookmarkTarget: item.id })
    useStore.getState().setScreen('bookmarks')
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.nativeEvent.isComposing) return
    if (e.key === 'ArrowDown') { e.preventDefault(); setActiveIndex(i => Math.max(0, Math.min(i + 1, all.length - 1))) }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActiveIndex(i => Math.max(i - 1, 0)) }
    else if (e.key === 'Enter') { e.preventDefault(); const item = all[activeIndex]; if (item) choose(item) }
    else if (e.key === 'Escape') { e.preventDefault(); setCmdkOpen(false) }
  }

  if (!cmdkOpen) return null

  const typeLabel = (t: string): string => {
    const map: Record<string, string> = { github: 'GitHub', x_bookmark: 'Twitter', rss: 'RSS', wechat: '微信', tophub: '热榜', manual: '手动' }
    return map[t] || t
  }

  return (
    <div className="cmdk-mask" {...press(() => setCmdkOpen(false))}>
      <div className="cmdk-panel" onPointerDown={(e) => e.stopPropagation()}>
        <div className="cmdk-input-wrap">
          <Icon name="search" size={18} />
          <input
            ref={inputRef}
            className="cmdk-input"
            placeholder="搜索文章、网站、书签…"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setActiveIndex(0) }}
            onKeyDown={onKeyDown}
          />
          {loading && <Icon name="refresh" size={16} className="spin" />}
          <kbd className="cmdk-kbd">ESC</kbd>
        </div>
        <div className="cmdk-results" ref={listRef}>
          {all.length === 0 && !loading && query.trim() && (
            <div className="cmdk-empty">未找到「{query}」相关条目</div>
          )}
          {all.length === 0 && !loading && !query.trim() && (
            <div className="cmdk-empty">输入关键词搜索全部条目</div>
          )}
          {all.map((item, i) => 'ancestors' in item ? (
            <div key={'website-' + item.id}>
              {item === matches[0] && <div className="cmdk-sites">网站收藏</div>}
              <div data-idx={i} className={`cmdk-item ${i === activeIndex ? 'active' : ''}`}
                onMouseEnter={() => setActiveIndex(i)} onClick={() => choose(item)}>
                <span className="cmdk-item-type"><Icon name="bookmark" size={14} /></span>
                <div className="cmdk-item-body">
                  <span className="cmdk-item-title">{item.title}</span>
                  <span className="cmdk-item-summary">{item.address} · {item.path}</span>
                </div>
                <span className="cmdk-item-source">定位</span>
              </div>
            </div>
          ) : (
            <div key={item.id} data-idx={i}
              className={`cmdk-item ${i === activeIndex ? 'active' : ''}`}
              onMouseEnter={() => setActiveIndex(i)}
              onClick={() => handleSelect(item)}
            >
              <span className="cmdk-item-type">{typeLabel(item.source_type)}</span>
              <div className="cmdk-item-body">
                <span className="cmdk-item-title">{item.title}</span>
                {item.summary && <span className="cmdk-item-summary">{item.summary.slice(0, 80)}</span>}
              </div>
              <span className="cmdk-item-source">{item.source_name}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
