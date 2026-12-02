import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import type { DiscoverFeed, DiscoverRole } from '../env'
import { Icon } from './icons'

const PAGE_SIZE = 18
const DEFAULT_VISIBLE_TAGS = 12

/** 信源发现：从预置 2200+ RSS 源库按角色/标签/语言/关键词实时筛选，点击即一键订阅 */
export function DiscoverPanel() {
  const { addFeed, showToast } = useStore()

  const [roles, setRoles] = useState<DiscoverRole[]>([])
  const [tags, setTags] = useState<string[]>([])
  const [showAllTags, setShowAllTags] = useState(false)

  // 筛选条件
  const [roleId, setRoleId] = useState(0)
  const [selTags, setSelTags] = useState<string[]>([])
  const [lang, setLang] = useState<'all' | 'zh' | 'en'>('all')
  const [keyword, setKeyword] = useState('')
  const [debouncedKw, setDebouncedKw] = useState('')

  // 结果与分页
  const [rows, setRows] = useState<DiscoverFeed[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(0)
  const [pageInput, setPageInput] = useState('1')
  const [loaded, setLoaded] = useState(false)
  const [addingIds, setAddingIds] = useState<Set<number>>(new Set())

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const hasFilters = roleId !== 0 || selTags.length > 0 || lang !== 'all' || keyword.trim() !== ''

  const roleGroups = useMemo(() => {
    const m = new Map<string, DiscoverRole[]>()
    for (const r of roles) {
      const list = m.get(r.domain) ?? []
      list.push(r)
      m.set(r.domain, list)
    }
    return [...m.entries()]
  }, [roles])

  useEffect(() => {
    void (window.capybara.invoke('discover:roles') as Promise<DiscoverRole[]>).then(setRoles)
    void (window.capybara.invoke('discover:tags') as Promise<string[]>).then(setTags)
  }, [])

  // 关键词 250ms 防抖实时搜索，无需手动按回车
  const timerRef = useRef<number>(0)
  useEffect(() => {
    window.clearTimeout(timerRef.current)
    timerRef.current = window.setTimeout(() => setDebouncedKw(keyword.trim()), 250)
    return () => window.clearTimeout(timerRef.current)
  }, [keyword])

  const query = useCallback(async (p: number) => {
    try {
      const r = await window.capybara.invoke('discover:feeds', {
        roleIds: roleId ? [roleId] : [],
        tags: selTags,
        languages: lang === 'all' ? [] : [lang],
        keyword: debouncedKw || undefined,
        page: p,
        pageSize: PAGE_SIZE
      }) as { rows: DiscoverFeed[]; total: number }
      setRows(r.rows)
      setTotal(r.total)
      setPage(p)
      setPageInput(String(p + 1))
      setLoaded(true)
    } catch (e) {
      showToast('筛选失败：' + (e as Error).message)
    }
  }, [roleId, selTags, lang, debouncedKw, showToast])

  useEffect(() => { void query(0) }, [query])

  const toggleTag = (t: string) => {
    setSelTags((prev) => (prev.includes(t) ? prev.filter((x) => x !== t) : [...prev, t]))
  }

  const resetFilters = () => {
    setRoleId(0)
    setSelTags([])
    setLang('all')
    setKeyword('')
    setDebouncedKw('')
  }

  /** 一键直接订阅，不再弹窗强迫人工选择图文/播客/视频 */
  const quickSubscribe = async (feed: DiscoverFeed) => {
    if (addingIds.has(feed.id)) return
    setAddingIds((prev) => new Set(prev).add(feed.id))
    try {
      await addFeed('rss', feed.title, feed.xml_url, 120, 'article')
      showToast(`已订阅「${feed.title}」`)
      setRows((prev) => prev.map((x) => (x.id === feed.id ? { ...x, subscribed: 1 } : x)))
    } catch (e) {
      showToast('订阅失败：' + (e as Error).message)
    } finally {
      setAddingIds((prev) => {
        const next = new Set(prev)
        next.delete(feed.id)
        return next
      })
    }
  }

  const gotoPage = (targetPage?: number) => {
    const raw = targetPage !== undefined ? targetPage : (parseInt(pageInput, 10) - 1)
    if (Number.isNaN(raw)) { setPageInput(String(page + 1)); return }
    const clamped = Math.max(0, Math.min(totalPages - 1, raw))
    if (clamped !== page) void query(clamped)
    else setPageInput(String(page + 1))
  }

  const visibleTags = showAllTags ? tags : tags.slice(0, DEFAULT_VISIBLE_TAGS)

  return (
    <div className="set-card">
      <div className="src-head-row" style={{ marginBottom: 10 }}>
        <p className="src-label">发现精选源（{loaded ? total : '…'} 个匹配）</p>
        {hasFilters && (
          <button type="button" className="mini-btn" onClick={resetFilters}>
            <Icon name="refresh" size={12} /> 重置筛选
          </button>
        )}
      </div>

      {/* 紧凑单行主筛选栏：实时搜索 + 角色 + 语言 */}
      <div className="disc-toolbar">
        <div className="disc-search-box">
          <Icon name="search" size={13} />
          <input
            placeholder="实时搜索标题 / 网址 / 描述…"
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
          />
          {keyword && (
            <button type="button" className="disc-clear-kw" onClick={() => setKeyword('')} title="清空搜索">×</button>
          )}
        </div>

        <select className="disc-role-select" value={roleId} onChange={(e) => setRoleId(Number(e.target.value))} aria-label="按角色筛选">
          <option value={0}>全部角色</option>
          {roleGroups.map(([domain, list]) => (
            <optgroup key={domain} label={domain}>
              {list.map((r) => (
                <option key={r.id} value={r.id}>{r.name}</option>
              ))}
            </optgroup>
          ))}
        </select>

        <div className="seg disc-lang-seg">
          {([['all', '全部'], ['zh', '中文'], ['en', '英文']] as const).map(([v, l]) => (
            <button key={v} type="button" className={`seg-btn ${lang === v ? 'active' : ''}`} onClick={() => setLang(v)}>{l}</button>
          ))}
        </div>
      </div>

      {/* 折叠式分类标签栏，不挤压下方候选源卡片 */}
      {tags.length > 0 && (
        <div className="disc-chips" style={{ marginTop: 10, marginBottom: 12 }}>
          {visibleTags.map((t) => (
            <button key={t} type="button" className={`chip ${selTags.includes(t) ? 'active' : ''}`} onClick={() => toggleTag(t)}>{t}</button>
          ))}
          {tags.length > DEFAULT_VISIBLE_TAGS && (
            <button type="button" className="chip disc-more-tags" onClick={() => setShowAllTags((v) => !v)}>
              {showAllTags ? '收起标签' : `+${tags.length - DEFAULT_VISIBLE_TAGS} 更多`}
            </button>
          )}
        </div>
      )}

      {/* 候选源网格（一键直订） */}
      <div className="disc-grid">
        {!loaded && <p className="src-hint">加载中…</p>}
        {loaded && rows.length === 0 && <p className="src-hint">无匹配结果，试试放宽筛选条件或点击右上角「重置筛选」。</p>}
        {rows.map((f) => {
          const isAdding = addingIds.has(f.id)
          const host = (() => { try { return new URL(f.xml_url).hostname.replace(/^www\./, '') } catch { return f.xml_url } })()
          return (
            <div key={f.id} className={`disc-card ${f.subscribed ? 'added' : ''}`}>
              <div className="disc-card-head">
                <div className="feed-info">
                  <span className="feed-title" title={f.title}>{f.title}</span>
                  <span className="feed-url" title={f.xml_url}>{host}</span>
                </div>
                {f.subscribed ? (
                  <span className="feed-mark subscribed">✓ 已订阅</span>
                ) : (
                  <button
                    type="button"
                    className="disc-sub-btn"
                    disabled={isAdding}
                    onClick={() => void quickSubscribe(f)}
                  >
                    <Icon name={isAdding ? 'refresh' : 'plus'} size={12} className={isAdding ? 'spin' : ''} />
                    <span>{isAdding ? '添加中' : '订阅'}</span>
                  </button>
                )}
              </div>
              <span className="fr-tags">
                <span className="badge tier">{f.source_type} · {f.tier}</span>
                {f.tags.slice(0, 3).map((t) => <span key={t} className="badge">{t}</span>)}
              </span>
            </div>
          )
        })}
      </div>

      {/* 清晰直观的分页器：上一页 / 第 X / Y 页 / 下一页 */}
      {totalPages > 1 && (
        <div className="disc-pager">
          <button type="button" disabled={page <= 0} onClick={() => gotoPage(page - 1)}>
            上一页
          </button>
          <span className="disc-pager-info">
            第
            <input
              className="pager-jump"
              type="number"
              min={1}
              max={totalPages}
              value={pageInput}
              onChange={(e) => setPageInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') gotoPage() }}
              onBlur={() => gotoPage()}
            />
            / {totalPages} 页
          </span>
          <button type="button" disabled={page >= totalPages - 1} onClick={() => gotoPage(page + 1)}>
            下一页
          </button>
        </div>
      )}
    </div>
  )
}
