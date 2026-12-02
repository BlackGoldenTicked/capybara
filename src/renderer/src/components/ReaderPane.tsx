import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useStore } from '../store'
import type { Item } from '../env'
import { Icon } from './icons'
import { cleanArticleHtml, renderArticleHtml, plainTextFromHtml, buildToc, type TocHeading } from '../lib/reader'
import { getAllReadingThemes, FOLLOW_UI_ID, getReadingThemeById } from '../lib/reading-themes'
import { resolveDark, READING_FONT_OPTIONS, type ReadingLineHeight, type ReadingWidth } from '../lib/appearance'
import { TweetEmbed } from './TweetEmbed'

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

export function ReaderPane() {
  const { selectedId, openInBrowser, appearance, updateAppearance, toggleZenMode } = useStore()
  const [item, setItem] = useState<Item | null>(null)
  const [loading, setLoading] = useState(false)
  const [noImg, setNoImg] = useState(false)
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [cleanHtml, setCleanHtml] = useState('')
  const bodyRef = useRef<HTMLDivElement>(null)
  const [activeId, setActiveId] = useState('')
  // 章节尺展开态：悬浮 / 聚焦时整列横条展开为文字
  const [tocOpen, setTocOpen] = useState(false)

  const [fetchingReadme, setFetchingReadme] = useState(false)
  const [aaOpen, setAaOpen] = useState(false)
  const aaRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!aaOpen) return
    const onDown = (e: MouseEvent) => {
      if (aaRef.current && !aaRef.current.contains(e.target as Node)) setAaOpen(false)
    }
    window.addEventListener('mousedown', onDown)
    return () => window.removeEventListener('mousedown', onDown)
  }, [aaOpen])

  // 按需取单条完整数据（含正文），列表不再全量传正文（性能优化 #1）
  useEffect(() => {
    if (selectedId == null) { setItem(null); return }
    let alive = true
    setLoading(true)
    window.capybara.invoke('items:get', selectedId).then((r) => {
      if (alive) { setItem((r as Item) ?? null); setLoading(false) }
    }).catch(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [selectedId])

  // GitHub 条目：若 content_html 为空，自动拉取 README 并填充正文
  const [readmeErr, setReadmeErr] = useState('')
  const [readmeRetryTick, setReadmeRetryTick] = useState(0)
  useEffect(() => {
    setReadmeErr('')
    if (!item || item.source_type !== 'github') return
    if (item.content_html) return // 已有正文（之前拉取过），直接用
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

  // 异步清洗正文 HTML（Web Worker），避免大文章卡顿渲染线程
  useEffect(() => {
    if (!item) { setCleanHtml(''); return }
    const html = item.content_html
    if (!html) { setCleanHtml(''); return }
    let alive = true
    void cleanArticleHtml(html).then((clean) => { if (alive) setCleanHtml(clean) })
    return () => { alive = false }
  }, [item])

  useEffect(() => {
    void (window.capybara.invoke('settings:get', 'reader_noimg') as Promise<string>).then((r) => setNoImg(r === '1'))
  }, [selectedId])

  // 正文目录：从（清洗后的）正文 HTML 抽取标题或段落区块，并注入锚点 id
  // 注意：useMemo 必须在 early return 之前执行（hooks 规则），但 item 在 selectedId 切换瞬间仍为 null；
  // 这里用 `item?.content_html` 安全访问，避免在初次渲染时崩。
  const { html, toc } = useMemo(() => {
    const raw = cleanHtml || (item?.content_html ? renderArticleHtml(item.content_html) : '')
    if (!raw) return { html: '', toc: [] as TocHeading[] }
    const built = buildToc(raw)
    // X 书签走官方 Embed 渲染，正文快照仅作失败兜底，不需要悬浮目录尺
    if (item?.source_type === 'x_bookmark') return { html: built.html, toc: [] as TocHeading[] }
    return built
  }, [cleanHtml, item])

  // 点击目录项：平滑滚动到对应章节（与正文顶部留 18px 余白）
  const scrollToHeading = (id: string) => {
    const body = bodyRef.current
    if (!body) return
    const el = body.querySelector<HTMLElement>(`#${CSS.escape(id)}`)
    if (!el) return
    const top = el.getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 18
    body.scrollTo({ top: Math.max(0, top), behavior: 'smooth' })
    setActiveId(id)
  }

  // scroll-spy：正文滚动时高亮当前所在章节
  useEffect(() => {
    const body = bodyRef.current
    if (!body) return
    if (toc.length === 0) { setActiveId(''); return }
    let raf = 0
    const compute = () => {
      raf = 0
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
    }
    const onScroll = () => { if (!raf) raf = requestAnimationFrame(compute) }
    body.addEventListener('scroll', onScroll, { passive: true })
    compute()
    return () => { body.removeEventListener('scroll', onScroll); if (raf) cancelAnimationFrame(raf) }
  }, [toc])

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
    return (<section className="reader"><div className="reader-empty">选择左侧条目开始阅读 · J / K 快速切换 · ⌘K 全局搜索</div></section>)
  }

  // X（Twitter）书签：改用官方 Embedded Post 渲染（区别于 RSS 的文章式正文）
  const isTweet = item.source_type === 'x_bookmark'
  // Embed 明暗跟随阅读主题；阅读主题为「跟随界面」或无效时回退到 UI 明暗
  const embedTheme: 'dark' | 'light' = (() => {
    const rt = appearance.readingTheme
    if (rt && rt !== FOLLOW_UI_ID) { const t = getReadingThemeById(rt); if (t) return t.mode }
    return resolveDark(appearance.theme) ? 'dark' : 'light'
  })()

  // GitHub 条目正在拉取 README 时的提示
  const showReadmeLoading = item.source_type === 'github' && !html && fetchingReadme

  const toggleNoImg = () => { const v = !noImg; setNoImg(v); void window.capybara.invoke('settings:set', 'reader_noimg', v ? '1' : '0') }

  // 正文内点击：图片 → 灯箱；链接 → 系统默认浏览器打开（不在应用内跳转）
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

  return (
    <section className="reader">
      <div className="reader-bar">
        <button className="rb-toggle" onClick={toggleZenMode} title="专注模式：隐藏侧栏与列表，全屏阅读"><Icon name="maximize" size={14} /> 专注</button>
        <button className={`rb-toggle ${noImg ? 'on' : ''}`} onClick={toggleNoImg} title="隐藏正文中的图片 / 视频，纯文字阅读"><Icon name={noImg ? 'eye' : 'eyeOff'} size={14} /> 无图模式</button>
        <div className="rb-spacer" />

        {/* Aa 实时阅读排版浮层：阅读字体 / 字号 / 行距 / 栏宽 / 纸感配色 */}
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
      </div>
      <div className="reader-body-wrap">
        <div className="reader-body" ref={bodyRef}>
          <a className="reader-title-link" href={item.url} onClick={(e) => { e.preventDefault(); openInBrowser(item.url, { x: e.clientX, y: e.clientY }) }} title="用系统默认浏览器打开"><h2 className="reader-title">{item.title}</h2></a>
          <p className="reader-meta">{item.author || item.source_name}</p>

          {isTweet ? (
            <TweetEmbed
              url={item.url}
              theme={embedTheme}
              hideMedia={noImg}
              width="100%"
              onOpenExternal={(u) => openInBrowser(u)}
              fallback={
                html
                  ? <div className={contentClass} onClick={onContentClick} dangerouslySetInnerHTML={{ __html: html }} />
                  : <div className={`${contentClass} plain`} onClick={onContentClick}>{plainTextFromHtml(item.content_text || item.summary) || '（无正文快照）'}</div>
              }
            />
          ) : item.kind === 'podcast' ? (
            <div className="media-podcast">
              {item.media_url
                ? <audio controls src={item.media_url} className="podcast-player" preload="none" />
                : <p className="media-empty">该期暂无音频链接</p>}
              {item.duration > 0 && <div className="podcast-meta">时长 {fmtDuration(item.duration)}</div>}
              {html && <div className={contentClass} onClick={onContentClick} dangerouslySetInnerHTML={{ __html: html }} />}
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
              {html && <div className={contentClass} onClick={onContentClick} dangerouslySetInnerHTML={{ __html: html }} />}
            </div>
          ) : (
            html
              ? <div className={contentClass} onClick={onContentClick} dangerouslySetInnerHTML={{ __html: html }} />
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
                  : <div className={`${contentClass} plain`} onClick={onContentClick}>{plainTextFromHtml(item.content_text || item.summary) || '（无正文快照，等待采集器抓取全文）'}</div>
          )}

          {lightbox && (
            <div className="lightbox" onClick={() => setLightbox(null)}>
              <img src={lightbox} alt="" onClick={(e) => e.stopPropagation()} />
              <span className="lightbox-hint">点击任意处关闭</span>
            </div>
          )}
        </div>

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
              {toc.map((h) => {
                // 折叠态横条宽度正比于该章节内容字符数（章节体量提示），clamp 12–30px
                const w = Math.max(12, Math.min(30, 12 + Math.floor(h.sectionChars / 60)))
                const isActive = activeId === h.id
                return (
                  <button
                    key={h.id}
                    type="button"
                    className={`toc-tick ${isActive ? 'is-active' : ''}`}
                    style={{ '--tick-w': `${w}px` } as React.CSSProperties}
                    aria-label={h.text}
                    aria-current={isActive ? 'true' : undefined}
                    onClick={() => scrollToHeading(h.id)}
                  >
                    <span className="toc-tick__bar" aria-hidden="true" />
                    <span className="toc-tick__label">{h.text}</span>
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
