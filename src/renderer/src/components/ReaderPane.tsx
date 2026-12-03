import { useEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import type { Item, XCardMeta } from '../env'
import { Icon } from './icons'
import { cleanArticleHtml, renderArticleHtml, plainTextFromHtml, buildToc, type TocHeading } from '../lib/reader'
import { getAllReadingThemes, FOLLOW_UI_ID, getReadingThemeById } from '../lib/reading-themes'
import { resolveDark, READING_FONT_OPTIONS, type ReadingLineHeight, type ReadingWidth } from '../lib/appearance'
import {
  computeReadingStats, formatArticleDate, extractHost,
  saveArticleToBoard, saveExcerptToBoard, generateMindMapBoard
} from '../lib/reader-kit'
import { feedColor } from '../lib/feedColor'
import { extractTweetId } from '../lib/tweet'
import { TweetEmbed } from './TweetEmbed'
import { XCard } from './XCard'

/** 秒数 → "mm:ss" / "h:mm:ss" */
function fmtDuration(sec: number): string {
  if (!sec || sec < 0) return ''
  const s = Math.floor(sec % 60)
  const m = Math.floor((sec / 60) % 60)
  const h = Math.floor(sec / 3600)
  const mm = String(m).padStart(2, '0')
  const ss = String(s).padStart(2, '0')
  return h > 0 ? `${h}:${mm}:${ss}` : `${m}:${ss}`
}

interface SelectionBarState {
  text: string
  x: number
  y: number
}

export function ReaderPane() {
  const {
    selectedId, openInBrowser, appearance, updateAppearance, toggleZenMode, zenMode,
    setStatus, boards, loadBoards, openBoard, showToast
  } = useStore()
  const [item, setItem] = useState<Item | null>(null)
  const [loading, setLoading] = useState(false)
  const [noImg, setNoImg] = useState(false)
  const [coverBroken, setCoverBroken] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [cleanHtml, setCleanHtml] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const [activeId, setActiveId] = useState('')
  const [tocOpen, setTocOpen] = useState(false)
  const [scrollPct, setScrollPct] = useState(0)
  const [showBackTop, setShowBackTop] = useState(false)

  const [fetchingReadme, setFetchingReadme] = useState(false)
  const [readmeErr, setReadmeErr] = useState('')
  const [readmeRetryTick, setReadmeRetryTick] = useState(0)

  // Aa 排版浮层 & 存入白板浮层
  const [aaOpen, setAaOpen] = useState(false)
  const aaRef = useRef<HTMLDivElement>(null)
  const [boardMenuOpen, setBoardMenuOpen] = useState(false)
  const boardMenuRef = useRef<HTMLDivElement>(null)
  const [makingMindMap, setMakingMindMap] = useState(false)

  // 划词摘录悬浮条
  const [selBar, setSelBar] = useState<SelectionBarState | null>(null)

  // X 推文原生缓存卡片（彻底消除暗色模式 iframe 白边；仍保留一键切换官方嵌入的选项）
  const [tweetMeta, setTweetMeta] = useState<XCardMeta | null>(null)
  const [tweetMetaLoading, setTweetMetaLoading] = useState(false)
  const [useOfficialTweetEmbed, setUseOfficialTweetEmbed] = useState(false)

  useEffect(() => {
    setTweetMeta(null)
    setUseOfficialTweetEmbed(false)
    if (!item || item.source_type !== 'x_bookmark') return
    const id = extractTweetId(item.url)
    if (!id) return
    let cancelled = false
    void (async () => {
      try {
        const cached = await window.capybara.invoke('x:getCachedCards', [id]) as Record<string, XCardMeta>
        if (!cancelled && cached && cached[id]) {
          setTweetMeta(cached[id])
          return
        }
        setTweetMetaLoading(true)
        const fetched = await window.capybara.invoke('x:fetchCard', id, false) as XCardMeta | null
        if (!cancelled && fetched) setTweetMeta(fetched)
      } finally {
        if (!cancelled) setTweetMetaLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [item?.id, item?.source_type, item?.url])

  useEffect(() => {
    if (!aaOpen && !boardMenuOpen) return
    const onDown = (e: MouseEvent) => {
      if (aaOpen && aaRef.current && !aaRef.current.contains(e.target as Node)) setAaOpen(false)
      if (boardMenuOpen && boardMenuRef.current && !boardMenuRef.current.contains(e.target as Node)) setBoardMenuOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [aaOpen, boardMenuOpen])

  // 按需取单条完整数据
  useEffect(() => {
    setSelBar(null)
    setCoverBroken(false)
    setScrollPct(0)
    setShowBackTop(false)
    if (selectedId == null) { setItem(null); return }
    let alive = true
    setLoading(true)
    window.capybara.invoke('items:get', selectedId).then((r) => {
      if (alive) { setItem((r as Item) ?? null); setLoading(false) }
    }).catch(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [selectedId])

  // 切换文章时滚回顶部
  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0
  }, [item?.id])

  // GitHub 条目：若 content_html 为空，自动拉取 README 并填充正文
  useEffect(() => {
    setReadmeErr('')
    if (!item || item.source_type !== 'github') return
    if (item.content_html) return
    let alive = true
    setFetchingReadme(true)
    window.capybara.invoke('github:fetchReadme', item.id).then((r) => {
      if (!alive) return
      const { html, error } = r as { html: string; error?: string }
      if (html) {
        setItem((prev) => prev && prev.id === item.id ? { ...prev, content_html: html } : prev)
      } else if (error) {
        setReadmeErr(error)
      }
      setFetchingReadme(false)
    }).catch((e) => {
      if (alive) {
        setReadmeErr((e as Error).message || '拉取 README 失败')
        setFetchingReadme(false)
      }
    })
    return () => { alive = false }
  }, [item?.id, item?.source_type, item?.content_html, readmeRetryTick])

  // 异步清洗正文 HTML（Web Worker）
  useEffect(() => {
    if (!item) { setCleanHtml(''); return }
    const rawHtml = item.content_html
    if (!rawHtml) { setCleanHtml(''); return }
    let alive = true
    void cleanArticleHtml(rawHtml).then((clean) => { if (alive) setCleanHtml(clean) })
    return () => { alive = false }
  }, [item])

  useEffect(() => {
    void (window.capybara.invoke('settings:get', 'reader_noimg') as Promise<string>).then((r) => setNoImg(r === '1'))
  }, [selectedId])

  const { html, toc } = useMemo(() => {
    const raw = cleanHtml || (item?.content_html ? renderArticleHtml(item.content_html) : '')
    if (!raw) return { html: '', toc: [] as TocHeading[] }
    const built = buildToc(raw)
    if (item?.source_type === 'x_bookmark') return { html: built.html, toc: [] as TocHeading[] }
    return built
  }, [cleanHtml, item])

  // 字数与预计阅读时间
  const stats = useMemo(
    () => computeReadingStats(html, item?.content_text || item?.summary || ''),
    [html, item?.content_text, item?.summary]
  )

  // 正文渲染后自动为每个 <pre> 代码块注入「复制」按钮
  useEffect(() => {
    const root = contentRef.current
    if (!root) return
    const pres = Array.from(root.querySelectorAll('pre'))
    const cleanups: Array<() => void> = []
    for (const pre of pres) {
      if (pre.querySelector('.code-copy-btn')) continue
      pre.style.position = 'relative'
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'code-copy-btn'
      btn.textContent = '复制'
      const onClick = async (e: MouseEvent) => {
        e.stopPropagation()
        const code = pre.querySelector('code')?.textContent ?? pre.textContent ?? ''
        try {
          await navigator.clipboard.writeText(code.trim())
          btn.textContent = '已复制 ✓'
          btn.classList.add('copied')
          setTimeout(() => { btn.textContent = '复制'; btn.classList.remove('copied') }, 1600)
        } catch { /* ignore */ }
      }
      btn.addEventListener('click', onClick)
      pre.appendChild(btn)
      cleanups.push(() => { btn.removeEventListener('click', onClick); btn.remove() })
    }
    return () => { cleanups.forEach((fn) => fn()) }
  }, [html])

  // 滚动监听：同步 2px 阅读进度条 + 回到顶部胶囊 + 章节尺 scroll-spy
  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    let raf = 0
    const compute = () => {
      raf = 0
      const maxScroll = body.scrollHeight - body.clientHeight
      const pct = maxScroll > 20 ? Math.min(100, Math.max(0, Math.round((body.scrollTop / maxScroll) * 100))) : 0
      setScrollPct(pct)
      setShowBackTop(body.scrollTop > 320)

      if (toc.length > 0) {
        const bTop = body.getBoundingClientRect().top
        const threshold = 110
        let cur = toc[0]?.id || ''
        for (const h of toc) {
          const el = body.querySelector<HTMLElement>(`#${CSS.escape(h.id)}`)
          if (!el) continue
          const rel = el.getBoundingClientRect().top - bTop
          if (rel - threshold <= 0) cur = h.id
          else break
        }
        setActiveId((prev) => (prev === cur ? prev : cur))
      } else {
        setActiveId('')
      }
    }
    const onScroll = () => {
      setSelBar(null)
      if (!raf) raf = requestAnimationFrame(compute)
    }
    body.addEventListener('scroll', onScroll, { passive: true })
    compute()
    return () => { body.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf) }
  }, [toc, item?.id, html])

  // 划词摘录：在正文内选中文字松手后弹出悬浮工具条
  const handleMouseUp = () => {
    const sel = window.getSelection()
    if (!sel || sel.isCollapsed) { setSelBar(null); return }
    const text = sel.toString().trim()
    if (text.length < 2) { setSelBar(null); return }
    const container = contentRef.current
    if (!container || !sel.anchorNode || !container.contains(sel.anchorNode)) {
      setSelBar(null)
      return
    }
    try {
      const rect = sel.getRangeAt(0).getBoundingClientRect()
      const wrapRect = bodyRef.current?.getBoundingClientRect()
      if (!wrapRect || rect.width === 0) return
      const x = Math.min(wrapRect.width - 130, Math.max(130, rect.left - wrapRect.left + rect.width / 2))
      const y = Math.max(14, rect.top - wrapRect.top - 44)
      setSelBar({ text, x, y })
    } catch {
      setSelBar(null)
    }
  }

  const scrollToHeading = (id: string) => {
    const body = bodyRef.current
    if (!body) return
    const el = body.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
    if (!el) return
    const top = el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 20
    body.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    setActiveId(id)
  }

  const handleSaveToBoard = async (boardId?: number | null) => {
    if (!item) return
    setBoardMenuOpen(false)
    try {
      const { board } = await saveArticleToBoard(item, boardId)
      await loadBoards()
      showToast(`已存入白板「${board.name}」`)
    } catch (e) {
      showToast('存入白板失败：' + (e as Error).message)
    }
  }

  const handleCreateAndSaveBoard = async () => {
    if (!item) return
    setBoardMenuOpen(false)
    try {
      const name = `${(item.title || '知识笔记').slice(0, 14)}`
      const board = await window.capybara.invoke('boards:create', name) as { id: number; name: string }
      await saveArticleToBoard(item, board.id)
      await loadBoards()
      showToast(`已新建白板「${board.name}」并存入文章`)
    } catch (e) {
      showToast('创建白板失败：' + (e as Error).message)
    }
  }

  const handleExcerptToBoard = async () => {
    if (!item || !selBar) return
    const quote = selBar.text
    setSelBar(null)
    window.getSelection()?.removeAllRanges()
    try {
      const { board } = await saveExcerptToBoard(item, quote)
      await loadBoards()
      showToast(`已摘录金句到白板「${board.name}」`)
    } catch (e) {
      showToast('摘录失败：' + (e as Error).message)
    }
  }

  const handleCopyQuote = async () => {
    if (!item || !selBar) return
    const md = `> ${selBar.text}\n\n— [${item.title}](${item.url})`
    setSelBar(null)
    window.getSelection()?.removeAllRanges()
    try {
      await navigator.clipboard.writeText(md)
      showToast('已复制 Markdown 引用')
    } catch { /* ignore */ }
  }

  const handleSearchSelection = () => {
    if (!selBar) return
    const q = encodeURIComponent(selBar.text.slice(0, 120))
    setSelBar(null)
    openInBrowser(`https://www.google.com/search?q=${q}`)
  }

  const handleGenerateMindMap = async () => {
    if (!item || makingMindMap) return
    setMakingMindMap(true)
    try {
      const { board, nodeCount } = await generateMindMapBoard(item, html)
      await loadBoards()
      await openBoard(board.id)
      showToast(`已生成知识花园脑图「${board.name}」（${nodeCount} 个节点）`)
    } catch (e) {
      showToast('生成脑图失败：' + (e as Error).message)
    } finally {
      setMakingMindMap(false)
    }
  }

  const handleToggleStatus = async (status: 'later' | 'favorite') => {
    if (!item) return
    const next = item.status === status ? 'inbox' : status
    await setStatus(item.id, next)
    setItem((prev) => prev ? { ...prev, status: next } : prev)
  }

  if (loading && selectedId != null) {
    return (
      <section className="reader">
        <div className="reader-skeleton" aria-busy="true" aria-label="正在加载正文">
          <div className="sk-line sk-r-title" />
          <div className="sk-line sk-r-meta" />
          <div className="sk-line sk-r-p" />
          <div className="sk-line sk-r-p" />
          <div className="sk-line sk-r-p short" />
          <div className="sk-line sk-r-p" />
          <div className="sk-line sk-r-p short" />
        </div>
      </section>
    )
  }

  if (selectedId == null || !item) {
    return (
      <section className="reader">
        <div className="reader-empty">
          <div className="reader-empty-inner">
            <Icon name="book" size={28} />
            <p className="re-title">选择左侧任意条目开始阅读</p>
            <p className="re-sub">J / K 快速切换 · 划词可摘录到白板 · 支持一键生成知识花园脑图</p>
          </div>
        </div>
      </section>
    )
  }

  const isTweet = item.source_type === 'x_bookmark'
  const embedTheme: 'dark' | 'light' = (() => {
    const rt = appearance.readingTheme
    if (rt && rt !== FOLLOW_UI_ID) { const t = getReadingThemeById(rt); if (t) return t.mode }
    return resolveDark(appearance.theme) ? 'dark' : 'light'
  })()

  const showReadmeLoading = item.source_type === 'github' && !html && fetchingReadme
  const toggleNoImg = () => { const v = !noImg; setNoImg(v); void window.capybara.invoke('settings:set', 'reader_noimg', v ? '1' : '0') }

  const onContentClick = (e: React.MouseEvent) => {
    const img = (e.target as HTMLElement).closest('img[data-zoom]') as HTMLImageElement | null
    if (img && img.getAttribute('src')) {
      e.preventDefault()
      setLightbox(img.getAttribute('src'))
      return
    }
    const a = (e.target as HTMLElement).closest('a')
    if (a && a.getAttribute('href')) {
      e.preventDefault()
      openInBrowser(a.getAttribute('href')!, { x: e.clientX, y: e.clientY })
    }
  }

  const contentClass = `reader-content ${noImg ? 'no-img' : ''}`
  const allThemes = getAllReadingThemes()
  const darkThemes = allThemes.filter((t) => t.mode === 'dark')
  const lightThemes = allThemes.filter((t) => t.mode === 'light')
  const curFontPx = Math.min(24, Math.max(13, Math.round(appearance.fontScale * 14)))
  const stepFontPx = (delta: number) => {
    const next = Math.min(24, Math.max(13, curFontPx + delta))
    updateAppearance({ fontScale: next / 14 })
  }

  const sourceLabel = item.source_name || extractHost(item.url) || '来源'
  const pubDate = formatArticleDate(item.published_at || item.fetched_at)
  const coverSrc = !noImg && !coverBroken && !isTweet && item.source_type !== 'github' && item.cover_path
    ? `capybara-img://${item.cover_path}`
    : ''

  return (
    <section className="reader">
      {/* 顶部工具栏 + 2px 实时阅读进度条 */}
      <div className="reader-bar">
        <button className={`rb-toggle ${zenMode ? 'on' : ''}`} onClick={toggleZenMode} title="专注模式：隐藏侧栏与列表，全屏阅读 (Esc 退出)">
          <Icon name="maximize" size={14} /> <span>{zenMode ? '退出专注' : '专注'}</span>
        </button>
        <button className={`rb-toggle ${noImg ? 'on' : ''}`} onClick={toggleNoImg} title="隐藏正文中的图片 / 视频，纯文字阅读">
          <Icon name={noImg ? 'eye' : 'eyeOff'} size={14} /> <span>无图</span>
        </button>

        <div className="rb-spacer" />

        {/* 快捷状态操作 */}
        <button
          className={`rb-toggle ${item.status === 'later' ? 'on' : ''}`}
          onClick={() => void handleToggleStatus('later')}
          title="稍后读"
        >
          <Icon name="later" size={14} />
        </button>
        <button
          className={`rb-toggle ${item.status === 'favorite' ? 'on' : ''}`}
          onClick={() => void handleToggleStatus('favorite')}
          title="标星收藏"
        >
          <Icon name="favorite" size={14} fill={item.status === 'favorite' ? 'currentColor' : 'none'} />
        </button>

        <span className="rb-sep" />

        {/* 存入白板 */}
        <div className="rb-pop-wrap" ref={boardMenuRef}>
          <button
            className={`rb-toggle ${boardMenuOpen ? 'on' : ''}`}
            onClick={() => { void loadBoards(); setBoardMenuOpen((v) => !v) }}
            title="将本文作为卡片存入知识白板"
          >
            <Icon name="board" size={14} /> <span>存到白板</span>
          </button>
          {boardMenuOpen && (
            <div className="rb-board-menu" onClick={(e) => e.stopPropagation()}>
              <div className="rb-menu-title">选择目标白板</div>
              {boards.length === 0 ? (
                <button className="rb-menu-item" onClick={() => void handleSaveToBoard(null)}>
                  <Icon name="plus" size={13} /> 自动创建「知识花园」并存入
                </button>
              ) : (
                boards.map((b) => (
                  <button key={b.id} className="rb-menu-item" onClick={() => void handleSaveToBoard(b.id)}>
                    <Icon name="board" size={13} /> <span>{b.name || '未命名白板'}</span>
                  </button>
                ))
              )}
              <div className="rb-menu-sep" />
              <button className="rb-menu-item accent" onClick={() => void handleCreateAndSaveBoard()}>
                <Icon name="plus" size={13} /> 新建白板并存入
              </button>
            </div>
          )}
        </div>

        {/* 一键生成知识花园脑图 */}
        <button
          className="rb-toggle rb-mindmap-btn"
          onClick={() => void handleGenerateMindMap()}
          disabled={makingMindMap}
          title="自动提炼文章大纲与要点，在白板中生成可编辑的知识花园脑图"
        >
          <Icon name={makingMindMap ? 'refresh' : 'sparkles'} size={14} className={makingMindMap ? 'spin' : ''} />
          <span>{makingMindMap ? '生成中…' : '知识脑图'}</span>
        </button>

        <button
          className="rb-toggle"
          onClick={(e) => openInBrowser(item.url, { x: e.clientX, y: e.clientY })}
          title="在系统默认浏览器中打开原网页"
        >
          <Icon name="external" size={14} /> <span>原文</span>
        </button>

        {/* Aa 实时阅读排版浮层 */}
        <div className="rb-aa-wrap" ref={aaRef}>
          <button
            className={`rb-toggle ${aaOpen ? 'on' : ''}`}
            onClick={() => setAaOpen((v) => !v)}
            title="阅读排版（字体、字号、行距、栏宽、护眼纸感配色）"
          >
            <Icon name="type" size={14} /> Aa
          </button>
          {aaOpen && (
            <div className="rb-aa-popover" onClick={(e) => e.stopPropagation()}>
              <div className="aa-row">
                <span className="aa-label">字体</span>
                <div className="aa-seg">
                  {READING_FONT_OPTIONS.filter((o) => o.key !== 'custom').map((o) => (
                    <button
                      key={o.key}
                      className={appearance.readingFont === o.key ? 'active' : ''}
                      onClick={() => updateAppearance({ readingFont: o.key })}
                    >
                      {o.label}
                    </button>
                  ))}
                </div>
              </div>
              <div className="aa-row">
                <span className="aa-label">字号</span>
                <div className="aa-stepper">
                  <button onClick={() => stepFontPx(-1)} disabled={curFontPx <= 13}>A-</button>
                  <span>{curFontPx}px</span>
                  <button onClick={() => stepFontPx(1)} disabled={curFontPx >= 24}>A+</button>
                </div>
              </div>
              <div className="aa-row">
                <span className="aa-label">行距</span>
                <div className="aa-seg">
                  {([['compact', '紧凑'], ['normal', '标准'], ['relaxed', '宽松']] as Array<[ReadingLineHeight, string]>).map(([k, lbl]) => (
                    <button
                      key={k}
                      className={appearance.readingLineHeight === k ? 'active' : ''}
                      onClick={() => updateAppearance({ readingLineHeight: k })}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <div className="aa-row">
                <span className="aa-label">栏宽</span>
                <div className="aa-seg">
                  {([['narrow', '窄'], ['medium', '适中'], ['wide', '宽']] as Array<[ReadingWidth, string]>).map(([k, lbl]) => (
                    <button
                      key={k}
                      className={appearance.readingWidth === k ? 'active' : ''}
                      onClick={() => updateAppearance({ readingWidth: k })}
                    >
                      {lbl}
                    </button>
                  ))}
                </div>
              </div>
              <div className="aa-row aa-row-col">
                <span className="aa-label">阅读纸感配色</span>
                <div className="aa-themes">
                  <button
                    className={`aa-theme-chip ${(appearance.readingTheme || FOLLOW_UI_ID) === FOLLOW_UI_ID ? 'active' : ''}`}
                    onClick={() => updateAppearance({ readingTheme: FOLLOW_UI_ID })}
                  >
                    跟随界面
                  </button>
                  {[...lightThemes, ...darkThemes].map((t) => (
                    <button
                      key={t.id}
                      className={`aa-theme-chip ${appearance.readingTheme === t.id ? 'active' : ''}`}
                      onClick={() => updateAppearance({ readingTheme: t.id })}
                    >
                      <span className="aa-swatch" style={{ background: t.colors['--rt-bg'], borderColor: t.colors['--rt-link'] }} />
                      {t.name}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
        </div>

        {/* 2px 实时阅读进度条 */}
        {scrollPct > 0 && (
          <div className="reader-progress" aria-hidden="true">
            <div className="reader-progress-fill" style={{ width: `${scrollPct}%` }} />
          </div>
        )}
      </div>

      <div className="reader-body-wrap">
        <div className="reader-body" ref={bodyRef} onMouseUp={handleMouseUp}>
          {/* 杂志级文章头（Hero Header） */}
          <header className="reader-hero">
            <div className="reader-meta-bar">
              <span className="rm-source">
                <span className="rm-dot" style={{ background: feedColor(sourceLabel) }} />
                {sourceLabel}
              </span>
              {item.author && item.author !== sourceLabel && (
                <span className="rm-item">· {item.author}</span>
              )}
              {pubDate && <span className="rm-item">· {pubDate}</span>}
              {stats.chars > 0 && (
                <span className="rm-item">· 约 {stats.minutes} 分钟（{stats.chars.toLocaleString()} 字）</span>
              )}
            </div>

            <a
              className="reader-title-link"
              href={item.url}
              onClick={(e) => { e.preventDefault(); openInBrowser(item.url, { x: e.clientX, y: e.clientY }) }}
              title="点击在系统默认浏览器打开原文"
            >
              <h1 className="reader-title">{item.title}</h1>
            </a>

            {coverSrc && (
              <figure className="reader-cover">
                <img
                  src={coverSrc}
                  alt={item.title}
                  onError={() => setCoverBroken(true)}
                  onClick={() => setLightbox(coverSrc)}
                />
              </figure>
            )}
          </header>

          {/* 正文渲染区 */}
          {isTweet ? (
            <div className="reader-x-wrap">
              {!useOfficialTweetEmbed ? (
                <>
                  <XCard
                    item={item}
                    meta={tweetMeta}
                    variant="reader"
                    refreshing={tweetMetaLoading}
                    onOpenExternal={(u, orig) => openInBrowser(u, orig)}
                    onZoomImage={(src) => setLightbox(src)}
                    onRefreshMeta={async () => {
                      const id = extractTweetId(item.url)
                      if (!id) return
                      setTweetMetaLoading(true)
                      try {
                        const fresh = await window.capybara.invoke('x:fetchCard', id, true) as XCardMeta | null
                        if (fresh) { setTweetMeta(fresh); showToast('已刷新推文缓存') }
                      } finally { setTweetMetaLoading(false) }
                    }}
                  />
                  <div className="reader-x-switch">
                    <button type="button" onClick={() => setUseOfficialTweetEmbed(true)}>
                      切换到 X 官方嵌入视图
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <TweetEmbed
                    url={item.url}
                    theme={embedTheme}
                    hideMedia={noImg}
                    width="100%"
                    onOpenExternal={(u) => openInBrowser(u)}
                    fallback={
                      html
                        ? <div ref={contentRef} className={contentClass} onClick={onContentClick} dangerouslySetInnerHTML={{ __html: html }} />
                        : <div ref={contentRef} className={`${contentClass} plain`} onClick={onContentClick}>{plainTextFromHtml(item.content_text || item.summary) || '（无正文快照）'}</div>
                    }
                  />
                  <div className="reader-x-switch">
                    <button type="button" onClick={() => setUseOfficialTweetEmbed(false)}>
                      返回原生缓存卡片视图
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : item.kind === 'podcast' ? (
            <div className="media-podcast">
              {item.media_url ? (
                <audio controls preload="metadata" src={item.media_url} className="podcast-player" />
              ) : (
                <p className="media-empty">该条目未包含可播放音频链接。</p>
              )}
              {item.duration > 0 && <p className="podcast-meta">时长 {fmtDuration(item.duration)}</p>}
              {html && <div ref={contentRef} className={contentClass} onClick={onContentClick} dangerouslySetInnerHTML={{ __html: html }} />}
              {item.transcript && (
                <details className="podcast-transcript">
                  <summary>转录文稿（ASR）</summary>
                  <div className="podcast-transcript-body">{item.transcript}</div>
                </details>
              )}
            </div>
          ) : item.kind === 'video' ? (
            <div className="media-video">
              {item.media_url ? (
                <div className="video-frame">
                  <iframe src={item.media_url} title={item.title} allowFullScreen
                    allow="accelerometer; autoplay; encrypted-media; gyroscope; picture-in-picture" referrerPolicy="no-referrer" />
                </div>
              ) : (
                <a className="video-fallback" href={item.url} onClick={(e) => { e.preventDefault(); openInBrowser(item.url, { x: e.clientX, y: e.clientY }) }}>无法内嵌播放，用浏览器打开</a>
              )}
              {html && <div ref={contentRef} className={contentClass} onClick={onContentClick} dangerouslySetInnerHTML={{ __html: html }} />}
            </div>
          ) : (
            html
              ? <div ref={contentRef} className={contentClass} onClick={onContentClick} dangerouslySetInnerHTML={{ __html: html }} />
              : showReadmeLoading
                ? <div className={`${contentClass} plain`}><p style={{ color: 'var(--ds-text-secondary)' }}>正在从 GitHub 拉取 README…</p></div>
                : item.source_type === 'github' && readmeErr
                  ? (
                    <div className={`${contentClass} plain`}>
                      <p style={{ color: 'var(--ds-text-secondary)' }}>README 加载失败：{readmeErr}</p>
                      <button className="mini" style={{ marginTop: 8 }} onClick={() => setReadmeRetryTick((n) => n + 1)}>重试拉取 README</button>
                      {(item.content_text || item.summary) && <p style={{ marginTop: 14 }}>{plainTextFromHtml(item.content_text || item.summary)}</p>}
                    </div>
                  )
                  : <div ref={contentRef} className={`${contentClass} plain`} onClick={onContentClick}>{plainTextFromHtml(item.content_text || item.summary) || '（无正文快照，可点击右上角「原文」在浏览器查看）'}</div>
          )}

          {/* 文末阅读收尾与知识沉淀卡 */}
          {!showReadmeLoading && (
            <footer className="reader-end-card">
              <div className="re-end-tip">
                <span className="re-end-title">阅读收尾 · 沉淀到知识花园</span>
                <span className="re-end-hint">提示：在正文中任意划词，可直接摘录金句到白板</span>
              </div>
              <div className="re-end-actions">
                <button className={item.status === 'later' ? 'active' : ''} onClick={() => void handleToggleStatus('later')}>
                  <Icon name="later" size={13} /> {item.status === 'later' ? '已在稍后读' : '稍后读'}
                </button>
                <button className={item.status === 'favorite' ? 'active' : ''} onClick={() => void handleToggleStatus('favorite')}>
                  <Icon name="favorite" size={13} fill={item.status === 'favorite' ? 'currentColor' : 'none'} /> {item.status === 'favorite' ? '已收藏' : '标星收藏'}
                </button>
                <button onClick={() => void handleSaveToBoard(null)}>
                  <Icon name="board" size={13} /> 存入白板
                </button>
                <button className="primary" onClick={() => void handleGenerateMindMap()} disabled={makingMindMap}>
                  <Icon name={makingMindMap ? 'refresh' : 'sparkles'} size={13} className={makingMindMap ? 'spin' : ''} />
                  {makingMindMap ? '生成脑图中…' : '一键生成知识脑图'}
                </button>
                <button onClick={(e) => openInBrowser(item.url, { x: e.clientX, y: e.clientY })}>
                  <Icon name="external" size={13} /> 原网页
                </button>
              </div>
            </footer>
          )}

          {/* 划词摘录悬浮工具条 */}
          {selBar && (
            <div
              className="reader-sel-bar"
              style={{ left: selBar.x, top: selBar.y }}
              onMouseDown={(e) => e.preventDefault()}
            >
              <button onClick={() => void handleExcerptToBoard()} title="将选中金句保存到知识白板">
                <Icon name="board" size={13} /> 摘录到白板
              </button>
              <button onClick={() => void handleCopyQuote()} title="复制为带来源链接的 Markdown 引用">
                <Icon name="link" size={13} /> 复制引用
              </button>
              <button onClick={handleSearchSelection} title="在系统浏览器中搜索选中内容">
                <Icon name="search" size={13} /> 搜索
              </button>
            </div>
          )}

          {lightbox && (
            <div className="lightbox" onClick={() => setLightbox(null)}>
              <img src={lightbox} alt="" onClick={(e) => e.stopPropagation()} />
              <span className="lightbox-hint">点击任意处关闭</span>
            </div>
          )}
        </div>

        {/* 右下角悬浮回到顶部 + 阅读进度胶囊 */}
        {showBackTop && (
          <button
            className="reader-back-top"
            onClick={() => bodyRef.current?.scrollTo({ top: 0, behavior: 'smooth' })}
            title="回到文章顶部"
          >
            <span>↑ {scrollPct}%</span>
          </button>
        )}

        {/* 左侧悬浮章节大纲尺 */}
        {toc.length > 0 && (
          <nav
            className={`reader-toc-rail ${tocOpen ? 'is-open' : ''}`}
            aria-label="正文快速跳转"
            onMouseEnter={() => setTocOpen(true)}
            onMouseLeave={() => setTocOpen(false)}
            onFocus={() => setTocOpen(true)}
            onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setTocOpen(false) }}
          >
            <div className="reader-toc-track">
              <div className="toc-rail-head">
                <span>文章大纲</span>
                <span className="toc-rail-count">{toc.length} 节</span>
              </div>
              {toc.map((h) => {
                const w = Math.max(12, Math.min(28, 12 + Math.floor(h.sectionChars / 80)))
                const isActive = activeId === h.id
                return (
                  <button
                    key={h.id}
                    type="button"
                    className={`toc-tick toc-lv-${h.level} ${isActive ? 'is-active' : ''}`}
                    onClick={() => scrollToHeading(h.id)}
                    title={h.preview ? `${h.text}\n${h.preview}` : h.text}
                    aria-current={isActive ? 'location' : undefined}
                  >
                    <span className="toc-tick__bar" style={{ width: w }} />
                    <span className="toc-tick__body">
                      <span className="toc-tick__label">{h.text}</span>
                      {h.preview && <span className="toc-tick__preview">{h.preview}</span>}
                    </span>
                  </button>
                )
              })}
            </div>
          </nav>
        )}
      </div>
    </section>
  )
}
