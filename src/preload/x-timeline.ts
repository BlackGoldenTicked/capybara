import type { ReaderTarget } from '../shared/x-reader-actions'
import { ipcRenderer } from 'electron'
import type { TimelineEntry, TimelineMedia, TimelinePost, TimelinePreferences, TimelinePublication, TimelineReaderAction } from '../shared/x-timeline'
import { nativeUpdateButton } from './x-timeline-native'

import { cardGap, placeCards, visibleCards } from './x-timeline-layout'

const css = `
:host{position:fixed!important;top:0!important;bottom:0!important;z-index:2147483646!important;isolation:isolate;direction:ltr}
:host([hidden]),[hidden]{display:none!important}
.shell{height:100%;display:grid;grid-template-rows:38px minmax(0,1fr);background:var(--bg);color:var(--text);font:15px/1.55 -apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif;user-select:text}
.bar{display:flex;align-items:center;gap:8px;border-bottom:1px solid var(--line);padding:0 16px;white-space:nowrap}
.bar span{overflow:hidden;text-overflow:ellipsis;color:var(--muted);font-size:12px}
button{border:0;background:transparent;color:var(--muted);border-radius:6px;padding:4px 8px;font:inherit;font-weight:500;cursor:pointer}
button:hover{background:var(--hover);color:var(--text)}
button:focus-visible,a:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
button:disabled{opacity:.55;cursor:default}
.primary{color:var(--accent);font-weight:600}
.primary.fresh{background:color-mix(in srgb,var(--accent) 13%,transparent)}
.native{margin-inline-start:auto}
.scroller{overflow-y:auto;overflow-x:hidden;overscroll-behavior:contain;overflow-anchor:none;scrollbar-gutter:stable both-edges;padding-inline:14px;outline:none}
.list{position:relative;margin:auto;min-height:1px}
.card{position:absolute;top:0;left:0;width:var(--card-width);border:1px solid var(--line);background:var(--card);border-radius:13px;padding:15px 16px 10px;overflow-wrap:anywhere;box-sizing:border-box;contain:layout style}
.card:hover{border-color:color-mix(in srgb,var(--muted) 40%,var(--line))}
.person{display:flex;align-items:center;gap:10px;margin-bottom:9px;min-width:0;line-height:1.35}
.avatar{width:36px;height:36px;border-radius:100%;background:var(--hover);object-fit:cover;flex:none}
.person div{min-width:0}
.person strong{font-size:14px;font-weight:650}
small,.metadata{color:var(--muted);font-size:12px;line-height:1.5}
.body{white-space:pre-wrap;margin:0 0 9px;line-height:1.58;cursor:text}
a{color:var(--accent);text-decoration:none}
a:hover{text-decoration:underline}
.quote{cursor:pointer;padding:11px 13px;border:1px solid var(--line);border-radius:9px;margin:9px 0;font-size:14px}
.quote:hover,.quote:focus-within{border-color:var(--accent)}
.quote-open{display:block;color:var(--accent);font-size:12px;padding:2px 0 7px}
.media{display:flex;flex-wrap:wrap;gap:8px;margin:10px 0;align-items:center}
.asset{position:relative;border:0;padding:0;background:transparent;max-width:100%;display:inline-grid;place-items:center;cursor:zoom-in}
.asset.attachment{cursor:pointer;padding:6px 10px;background:var(--hover);color:var(--accent)}
.asset img{display:block;max-width:100%;height:auto;max-height:180px;object-fit:contain;border-radius:9px}
.asset span{position:absolute;inset:auto 6px 6px auto;background:#000c;color:white;border-radius:5px;padding:2px 6px;font-size:11px}
.actions{display:flex;align-items:center;gap:4px;margin-top:7px;margin-inline:-6px}
.actions button,.bar button{font-size:12px}
.actions button:first-child{margin-right:auto}
.actions button:nth-child(2){color:var(--accent)}
.actions button:last-child{font-size:15px;line-height:18px;letter-spacing:1px}
.menu{position:fixed;display:grid;gap:4px;z-index:4;min-width:132px;padding:5px;background:var(--card);border:1px solid var(--line);border-radius:9px;box-shadow:0 4px 18px #0003}
.menu button{text-align:left}
.edge{display:flex;align-items:center;justify-content:center;gap:8px;min-height:32px;padding:7px;text-align:center;color:var(--muted);font-size:12px}
.edge button,.gap button{color:var(--accent);background:color-mix(in srgb,var(--accent) 8%,transparent)}
.edge button:hover,.gap button:hover{background:var(--hover)}
.gap{color:var(--muted);padding:5px;text-align:center;font-size:12px}
`

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text = '') {
  const node = document.createElement(tag)
  node.className = className
  node.textContent = text
  return node
}

function link(url: string, label: string) {
  const a = element('a', '', label)
  a.href = url
  a.target = '_blank'
  a.rel = 'noopener noreferrer'
  return a
}

function textContent(body: HTMLElement, text: string) {
  let tail = 0
  for (const match of text.matchAll(/https:\/\/[^\s<>「」]+/g)) {
    const index = match.index ?? 0
    const word = match[0].replace(/[.,!?;。！？、，）)]+$/, '')
    if (!URL.canParse(word)) continue
    body.append(text.slice(tail, index), link(word, word))
    tail = index + word.length
  }
  body.append(text.slice(tail))
}

type Anchor = { key: string; y: number; character?: number; neighbours: string[]; focus?: string }
type Info = Omit<TimelinePublication, 'kind'>
type Action = (action: TimelineReaderAction) => void
const isHome = () => location.origin === 'https://x.com' && /^\/home\/?$/.test(location.pathname)

class Reader {
  private host = element('div')
  private root = this.host.attachShadow({ mode: 'closed' })
  private shell = element('section', 'shell')
  private bar = element('div', 'bar')
  private scroller = element('div', 'scroller')
  private edge = element('div', 'edge')
  private list = element('div', 'list')
  private layout = placeCards([], 1)
  private cardWidth = 0
  private cards = new Map<string, { element: HTMLElement; entry: TimelineEntry }>()
  private measured = new Map<string, number>()
  private entries: TimelineEntry[] = []
  private indices = new Map<string, number>()
  private cols = 1
  private width = 0
  private gutter = 0
  private pinned?: { anchor: Anchor; scrollTop: number }
  private historyAnchor = new Map<string, Anchor>()
  private info?: Info
  private prefs?: TimelinePreferences
  private active = false
  private motion = 0
  private layoutFrame = 0
  private historyTimer?: ReturnType<typeof setTimeout>
  private newerButton = element('button', 'primary')
  private backButton = element('button', '', '回到刚才位置')
  private latestButton = element('button', '', '回到最新 ↑')
  private status = element('span')
  private menu?: HTMLElement
  private restore?: Anchor
  private pointerTarget?: Element
  private retryTimer?: ReturnType<typeof setTimeout>
  private requestPending = false
  private lastAutomaticUpdate = ''
  private atLatest = false
  private sentHistory = new Set<string>()
  private lastHint = ''
  private pagesSinceInput = 0
  private covered?: HTMLElement
  private coverWasInert = false
  private resize = new ResizeObserver(() => this.size())
  private cardObserver = new ResizeObserver((records) => {
    if (!this.active) return
    const cards = records.flatMap(({ target }) => target instanceof HTMLElement && target.isConnected ? [target] : [])
    if (!this.measure(cards)) return
    this.reflow(this.atLatest ? undefined : this.capture(), this.atLatest)
  })

  private measure(cards: HTMLElement[]) {
    let changed = false
    for (const card of cards) {
      const current = this.cards.get(card.dataset.key || '')
      if (current?.element !== card) continue
      const key = this.measureKey(current.entry)
      const height = card.getBoundingClientRect().height
      if (!height || Math.abs((this.measured.get(key) || 0) - height) < 0.25) continue
      if (this.measured.size >= 8000) this.measured.delete(this.measured.keys().next().value || '')
      this.measured.set(key, height)
      changed = true
    }
    if (changed) this.cachedLayouts.delete(this.cols)
    return changed
  }

  constructor() {
    this.host.id = 'capybara-x-reader'
    this.shell.setAttribute('aria-label', 'X 卡片时间线')
    this.scroller.tabIndex = 0
    this.scroller.setAttribute('aria-label', '时间线帖子')
    this.status.setAttribute('role', 'status')
    this.edge.setAttribute('role', 'status')
    const sheet = new CSSStyleSheet()
    sheet.replaceSync(css)
    this.root.adoptedStyleSheets = [sheet]
    const native = this.button('原生页', () => this.send({ kind: 'native' }))
    native.className = 'native'
    this.latestButton.hidden = true
    this.latestButton.onclick = () => {
      this.motion = 0
      this.restore = this.capture()
      this.backButton.hidden = !this.restore
      this.refresh(this.info?.generation, true)
      this.reflow(undefined, true)
    }
    this.backButton.hidden = true
    this.backButton.onclick = () => {
      this.motion = 0
      if (this.restore) this.reflow(this.restore)
      this.restore = undefined
      this.backButton.hidden = true
    }
    this.newerButton.onclick = (event) => { if (event.isTrusted) this.refresh() }
    this.bar.append(this.newerButton, this.backButton, this.latestButton, this.status, native)
    this.scroller.append(this.list, this.edge)
    this.shell.append(this.bar, this.scroller)
    this.root.append(this.shell)
    this.list.addEventListener('pointerover', event => {
      this.pointerTarget = event.target instanceof Element ? event.target : undefined
    })
    this.list.addEventListener('pointerleave', () => { this.pointerTarget = undefined })
    let previousTop = 0
    let pointerScrolling = false
    this.scroller.addEventListener('pointerdown', () => { pointerScrolling = true })
    window.addEventListener('pointerup', () => { pointerScrolling = false })
    this.scroller.addEventListener('scroll', () => {
      if (pointerScrolling) {
        this.motion = Math.sign(this.scroller.scrollTop - previousTop)
        if (this.motion > 0) this.pagesSinceInput = 0
      }
      this.atLatest = this.scroller.scrollTop <= 2
      this.latestButton.hidden = this.scroller.scrollTop < this.scroller.clientHeight
      this.closeMenu()
      previousTop = this.scroller.scrollTop
      cancelAnimationFrame(this.layoutFrame)
      this.layoutFrame = requestAnimationFrame(() => {
        this.paint()
        this.scheduleHistory()
        this.checkBoundary()
      })
    }, { passive: true })
    document.addEventListener('visibilitychange', () => {
      if (document.hidden || !this.active) return
      this.motion = 0
      this.size()
      this.paint()
      this.scheduleHistory()
    })
    this.scroller.addEventListener('wheel', (event) => {
      if (!event.deltaY) return
      this.motion = Math.sign(event.deltaY)
      if (this.motion > 0) this.pagesSinceInput = 0
      this.checkBoundary()
    }, { passive: true })
    this.scroller.addEventListener('keydown', (event) => {
      if (['ArrowUp', 'PageUp', 'Home'].includes(event.key)) {
        this.motion = -1
        this.checkBoundary()
      } else if (['ArrowDown', 'PageDown', 'End'].includes(event.key)) {
        this.motion = 1
        this.pagesSinceInput = 0
        this.checkBoundary()
      }
    })
    this.root.addEventListener('pointerdown', (event) => {
      if (this.menu && !event.composedPath().includes(this.menu)) this.closeMenu()
    })
    this.root.addEventListener('keydown', (event) => {
      if (!(event instanceof KeyboardEvent)) return
      if (event.key === 'Escape') this.closeMenu(true)
      if (!event.isTrusted || !event.altKey || !event.shiftKey || event.repeat || event.ctrlKey || event.metaKey) return
      if (event.code === 'KeyB' || event.code === 'KeyD') {
        event.preventDefault()
        event.stopImmediatePropagation()
        this.shortcut(event.code === 'KeyB' ? 'collect' : 'download')
      }
    })
    new MutationObserver(() => {
      if (!isHome()) this.detach()
      else if (this.active && !this.observeFrame) this.observeFrame = requestAnimationFrame(() => {
        this.observeFrame = 0
        if (!this.active) return
        this.size()
        this.readHint()
      })
    }).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ['hidden', 'aria-label', 'data-testid', 'data-capybara-hide-navigation', 'data-capybara-hide-sidebar'] })
  }

  private readHint() {
    const control = nativeUpdateButton()
    const label = control ? String(control.count ?? 'available') : ''
    if (label === this.lastHint) return
    this.lastHint = label
    this.send({ kind: 'hint', available: !!control, count: control?.count })
  }

  refresh(generation = this.info?.generation, checkLatest = false) {
    if (!this.active || generation !== this.info?.generation) return
    const position = this.scroller.scrollTop > 2 ? this.capture() : undefined
    this.send({ kind: 'refresh', position, checkLatest })
  }

  columns(columns: 1 | 2, generation: number) {
    if (!this.active || !this.prefs || !this.info || this.info.generation !== generation) {
      this.send({ kind: 'snapshot' })
      return
    }
    if (this.prefs.config.readerColumns === columns) return
    const anchor = this.capture()
    this.prefs.config.readerColumns = columns
    this.motion = 0
    this.closeMenu()
    this.size(false)
    this.reflow(anchor, !anchor)
    this.scheduleHistory()
  }

  shortcut(kind: 'collect' | 'download') {
    if (!this.active || this.menu) return
    const focused = this.root.activeElement
    const point = this.pointerTarget
    const source = focused?.matches(':focus-visible') && focused.closest('.card') ? focused
      : point?.matches(':hover') ? point : undefined
    const target = this.target(source)
    if (target) this.send({ kind, ...target })
  }

  private target(node?: Element | null): ReaderTarget | undefined {
    if (!node || !this.list.contains(node)) return
    const key = node.closest<HTMLElement>('.card')?.dataset.key
    const postId = node.closest<HTMLElement>('[data-post-id]')?.dataset.postId
    const media = node.closest<HTMLElement>('[data-media]')?.dataset.media
    if (key && postId) return { key, postId, media }
  }

  private observeFrame = 0
  private send: Action = (action) => ipcRenderer.send('x-timeline:action', { ...action, generation: this.info?.generation })
  private button(label: string, click: () => void) {
    const button = element('button', '', label)
    button.type = 'button'
    button.onclick = (event) => { if (event.isTrusted) click() }
    return button
  }

  receive(publication: TimelinePublication | null, prefs: TimelinePreferences, visible: boolean) {
    if (!isHome() || !publication) {
      if (this.info && this.active) this.remember()
      this.detach()
      return
    }
    const same = this.info?.tab === publication.tab
    const resume = publication.resume && { ...publication.resume, neighbours: [] }
    const anchor = same && this.active
      ? this.scroller.scrollTop <= 2 ? undefined : this.capture()
      : resume ?? this.historyAnchor.get(publication.tab)
    if (!same && this.info) this.remember()
    const changesStyle = this.prefs?.config.quietMetrics !== prefs.config.quietMetrics ||
      this.prefs?.config.showReadVelocity !== prefs.config.showReadVelocity ||
      this.prefs?.config.readVelocityDensity !== prefs.config.readVelocityDensity
    const changedLayout = this.prefs?.config.readerColumns !== prefs.config.readerColumns ||
      this.prefs?.config.hideNavigation !== prefs.config.hideNavigation
    this.prefs = prefs
    if (publication.kind === 'patch') {
      if (this.info?.generation !== publication.generation || this.info.revision !== publication.base) {
        this.send({ kind: 'snapshot' })
        return
      }
      const updates = new Map(publication.update.map((entry) => [entry.key, entry]))
      if (publication.prepend.length || publication.append.length || updates.size) {
        this.entries = publication.prepend.concat(this.entries.map((entry) => updates.get(entry.key) ?? entry), publication.append)
      }
    } else this.entries = publication.entries
    const entriesChanged = this.entries !== this.indexed
    const wasRefreshing = this.info?.refreshing
    const previousStatus = this.info?.status
    const previousGap = this.info?.gap
    const wasVisible = this.active && this.host.isConnected
    const previousWidth = this.width
    const previousCols = this.cols
    const previousGutter = this.gutter
    this.info = publication
    if (entriesChanged || this.info.gap !== previousGap) this.cachedLayouts.clear()
    if (entriesChanged) {
      this.indexed = this.entries
      this.indices = new Map(this.entries.map((entry, index) => [entry.key, index]))
    }
    if (!same) {
      this.pinned = undefined
      this.pointerTarget = undefined
      this.pagesSinceInput = 0
      this.lastAutomaticUpdate = ''
      this.requestPending = false
      this.backButton.hidden = true
      this.restore = undefined
      this.lastHint = ''
    }
    if (!same || changesStyle) {
      this.measured.clear()
      this.cachedLayouts.clear()
      this.clearCards()
      this.motion = 0
    }
    const previousCards = this.active && visible && same && changedLayout
      ? new Map([...this.cards].map(([key, card]) => [key, card.element.getBoundingClientRect().left])) : undefined
    this.active = visible
    this.attach()
    this.host.hidden = !visible
    this.theme()
    this.controls()
    this.size(false)
    if (!visible) {
      this.closeMenu()
      this.motion = 0
      clearTimeout(this.historyTimer)
      if (anchor) this.historyAnchor.set(publication.tab, anchor)
      else this.historyAnchor.delete(publication.tab)
      return
    }
    if (!same || !wasVisible) this.readHint()
    if (resume) this.send({ kind: 'resumed' })
    if (previousCols !== this.cols || !same) this.motion = 0
    if (publication.status !== 'loading') this.requestPending = false
    if (!publication.hint && !publication.pending) this.lastAutomaticUpdate = ''
    if (publication.jump) this.pagesSinceInput = 0
    if (publication.jump && (!publication.jumpIfAtTop || this.scroller.scrollTop <= 2)) {
      this.motion = 0
      if (resume || this.scroller.scrollTop > 2) this.restore = resume ?? anchor
      this.backButton.hidden = !this.restore
      this.reflow(undefined, true)
    } else if (!same || !wasVisible || entriesChanged || changesStyle || previousGap !== publication.gap ||
        previousWidth !== this.width || previousCols !== this.cols || previousGutter !== this.gutter || previousStatus !== publication.status) {
      this.reflow(anchor, !anchor)
    }
    if (previousCards && (previousCols !== this.cols || previousGutter !== this.gutter) &&
        !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      const left = this.list.getBoundingClientRect().left
      for (const [key, from] of previousCards) {
        const card = this.cards.get(key)
        const index = this.indices.get(key)
        if (!card || index === undefined) continue
        const delta = from - left - this.layout.positions[index].column * (this.cardWidth + cardGap)
        if (Math.abs(delta) <= 1) continue
        card.element.getAnimations().forEach(animation => animation.cancel())
        // Stay within half the gutter, so neighbours never overlap or cross hit targets.
        const shift = Math.sign(delta) * Math.min(Math.abs(delta), cardGap / 2)
        card.element.animate([{ translate: shift + 'px 0' }, { translate: '0 0' }], { duration: 96, easing: 'ease-out' })
      }
    }
    const shortPage = this.layout.height < this.scroller.clientHeight
    const needsMore = this.motion > 0 && this.bottomDistance() < this.scroller.clientHeight * 1.5
    if (publication.status === 'idle' && !publication.refreshing &&
        (shortPage || needsMore && (previousStatus === 'loading' || wasRefreshing))) this.older()
    if (previousStatus === 'loading' && this.motion < 0 && !publication.refreshMessage) this.checkBoundary()
    this.scheduleHistory()
  }

  private indexed?: TimelineEntry[]

  private attach() {
    if (!this.host.isConnected) {
      document.body.append(this.host)
      this.resize.observe(document.documentElement)
      this.resize.observe(this.scroller)
    }
    const primary = document.querySelector<HTMLElement>('[data-testid="primaryColumn"], [data-capybara-feed], main')
    if (primary && this.covered !== primary) {
      this.restoreCover()
      this.covered = primary
      this.coverWasInert = primary.inert
      primary.inert = true
    }
  }

  private restoreCover() {
    if (this.covered) this.covered.inert = this.coverWasInert
    this.covered = undefined
  }

  private detach() {
    if (!this.host.isConnected) return
    this.active = false
    clearTimeout(this.retryTimer)
    this.resize.disconnect()
    clearTimeout(this.historyTimer)
    cancelAnimationFrame(this.layoutFrame)
    this.closeMenu()
    this.restoreCover()
    this.host.remove()
    this.clearCards()
    this.prefs = undefined
  }

  private theme() {
    const theme = this.prefs?.theme
    const native = matchMedia('(prefers-color-scheme: dark)').matches
    const colors = theme ? [theme.bgPrimary, theme.bgSecondary, theme.bgTertiary, theme.textPrimary, theme.textSecondary, theme.borderColor, theme.accentColor]
      : native ? ['#161719','#212225','#2b2d32','#f2f3f4','#a7acb6','#34363b','#6bbcff']
        : ['#fafafa','#fff','#f0f1f3','#202124','#656b76','#e2e4e8','#1367b9']
    ;['bg', 'card', 'hover', 'text', 'muted', 'line', 'accent'].forEach((key, i) => this.shell.style.setProperty('--' + key, colors[i]))
    this.shell.style.colorScheme = (theme?.isDark ?? native) ? 'dark' : 'light'
  }

  private size(reflow = true) {
    if (!this.prefs || !this.active) return
    const config = this.prefs.config
    // X centers its own main column. Only visible navigation can reserve space here.
    const nav = document.querySelector<HTMLElement>('[data-capybara-navigation] nav, header[role="banner"] nav')
      ?? document.querySelector<HTMLElement>('[data-capybara-navigation]')
    const sidebar = document.querySelector('[data-testid="sidebarColumn"], [data-capybara-sidebar]')?.getBoundingClientRect()
    const navRect = !config.hideNavigation && nav && getComputedStyle(nav).visibility === 'visible' ? nav.getBoundingClientRect() : null
    const gutter = navRect && navRect.width > 0 && navRect.right < innerWidth * .45 ? Math.ceil(navRect.right) : 0
    const right = !config.hideSidebar && sidebar?.width && sidebar.left > gutter + 335 ? innerWidth - sidebar.left : 0
    if (this.host.style.left !== gutter + 'px') this.host.style.left = gutter + 'px'
    if (this.host.style.right !== right + 'px') this.host.style.right = right + 'px'
    const available = this.scroller.clientWidth
    const cols = available >= 684 && config.readerColumns === 2 ? 2 : 1
    const limit = config.widenContent ? config.contentWidth : 600
    const width = Math.max(20, Math.min(available - 28, cols * limit + (cols - 1) * cardGap))
    const space = Math.max(0, available - 28 - width)
    const centered = (innerWidth - width) / 2 - gutter - 14 - this.scroller.clientLeft
    const margin = Math.max(0, Math.min(space, centered)) + 'px'
    if (this.list.style.marginLeft !== margin) this.list.style.marginLeft = margin
    if (width === this.width && cols === this.cols && gutter === this.gutter) return
    const anchor = reflow ? this.capture() : undefined
    this.cardWidth = (width - (cols - 1) * cardGap) / cols
    this.list.style.setProperty('--card-width', this.cardWidth + 'px')
    this.motion = 0
    this.cols = cols
    this.gutter = gutter
    this.width = width
    this.list.style.width = width + 'px'
    this.list.style.setProperty('--cols', String(cols))
    if (reflow) this.reflow(anchor)
  }

  private controls() {
    const info = this.info
    if (!info) return
    clearTimeout(this.retryTimer)
    const cooldown = (info.retryAt ?? 0) - Date.now()
    const waiting = cooldown > 0
    const loading = info.status === 'loading'
    const fresh = Boolean(info.pending || info.hint)
    this.newerButton.textContent = info.refreshing ? '正在检查更新…'
      : info.pending ? '有 ' + info.pending + ' 条新推文' : info.hint || '检查更新'
    this.newerButton.disabled = info.refreshing || (waiting && !info.pending)
    this.newerButton.classList.toggle('fresh', fresh && !info.refreshing)
    this.status.textContent = waiting ? 'X 限流，' + Math.ceil(cooldown / 1000) + ' 秒后可重试'
      : info.refreshMessage || (loading ? '正在加载历史…' : '')
    if (waiting && this.active) this.retryTimer = setTimeout(() => this.controls(), Math.min(cooldown, 1000))
    this.scroller.setAttribute('aria-busy', String(loading || info.refreshing))
    this.edge.textContent = loading ? '正在加载历史…'
      : info.message || (!this.entries.length ? '当前没有可显示的推文' : info.status === 'end' ? '已到当前时间线最早处' : '')
    if (!loading && info.status !== 'end' && !info.refreshing) {
      const next = this.button(info.status === 'error' ? '重试加载历史' : '继续加载历史', () => this.older(true))
      next.disabled = waiting
      this.edge.append(next)
    }
  }

  private bottomDistance() {
    return this.scroller.scrollHeight - this.scroller.clientHeight - this.scroller.scrollTop
  }

  private checkBoundary() {
    if (!this.active || !this.info || this.requestPending || this.info.refreshing || this.info.status === 'loading') return
    if (this.motion > 0 && this.bottomDistance() < this.scroller.clientHeight * 1.5) {
      this.older()
    } else if (this.motion < 0 && this.scroller.scrollTop <= 2) {
      const batch = this.info.pending ? String(this.info.pending) : this.info.hint
      if (!batch || batch === this.lastAutomaticUpdate || (!this.info.pending && (this.info.retryAt ?? 0) > Date.now())) return
      this.lastAutomaticUpdate = batch
      this.motion = 0
      this.send({ kind: 'refresh', automatic: true })
    }
  }

  private older(manual = false) {
    if (!this.active || this.requestPending || !this.info || (this.info.status !== 'idle' && !(manual && this.info.status === 'error'))) return
    if (this.info.refreshing || (this.info.retryAt ?? 0) > Date.now()) return
    // A re-ranked page can grow above the last card, leaving us at the edge.
    // Limit unattended work, never the number of pages the user can scroll.
    if (manual) this.pagesSinceInput = 0
    if (this.pagesSinceInput >= (this.layout.height < this.scroller.clientHeight ? 6 : 2)) return
    this.pagesSinceInput++
    this.requestPending = true
    this.send({ kind: 'older' })
  }

  private measureKey(entry: TimelineEntry) {
    return this.cardWidth + ':' + entry.key
  }

  private clearCards() {
    this.cardObserver.disconnect()
    this.cards.clear()
    this.list.replaceChildren()
  }

  // At most two placements for the current version. Entries, metrics and measured sizes invalidate them.
  private cachedLayouts = new Map<number, { width: number; layout: ReturnType<typeof placeCards> }>()
  private estimates = new WeakMap<TimelineEntry, { width: number; height: number }>()

  private layoutCards() {
    const cachedLayout = this.cachedLayouts.get(this.cols)
    if (cachedLayout?.width === this.cardWidth) {
      this.layout = cachedLayout.layout
      this.list.style.height = this.layout.height + 'px'
      return
    }
    const heights = this.entries.map((entry) => {
      const height = this.measured.get(this.measureKey(entry))
      if (height) return height
      const cached = this.estimates.get(entry)
      if (cached?.width === this.cardWidth) return cached.height
      const { text, media, quoted } = entry.post
      const lines = text.split('\n').reduce((total, line) => total + Math.max(1, Math.ceil(line.length * 10 / Math.max(100, this.cardWidth - 32))), 0)
      const estimate = 112 + lines * 24 + (media.length ? 155 : 0) + (quoted ? 145 : 0)
      this.estimates.set(entry, { width: this.cardWidth, height: estimate })
      return estimate
    })
    this.layout = placeCards(heights, this.cols)
    this.cachedLayouts.set(this.cols, { width: this.cardWidth, layout: this.layout })
    this.list.style.height = this.layout.height + 'px'
  }

  private reflow(anchor?: Anchor, latest = false) {
    if (!this.active) return
    this.atLatest = latest
    this.layoutCards()
    const key = anchor && [anchor.key, ...anchor.neighbours].find((id) => this.indices.has(id))
    const index = key ? this.indices.get(key) : undefined
    const restore = () => {
      if (latest) {
        this.scroller.scrollTop = 0
      } else if (index !== undefined && anchor) {
        const card = this.cards.get(this.entries[index].key)?.element
        let offset = 0
        if (card && key === anchor.key && anchor.character !== undefined) {
          const rect = this.characterRect(card, anchor.character)
          if (rect) offset = rect.top - card.getBoundingClientRect().top
        }
        this.scroller.scrollTop = this.layout.positions[index].top + offset - anchor.y
      }
    }
    restore()
    this.paint(index)
    // Measure mounted cards together before presenting a new width or a new batch.
    if (this.measure([...this.cards.values()].map(({ element }) => element))) this.layoutCards()
    restore()
    this.paint()
    this.latestButton.hidden = this.scroller.scrollTop < this.scroller.clientHeight
    this.pinned = undefined
    if (!latest && anchor && key === anchor.key && this.cards.has(key)) {
      const card = this.cards.get(key)!.element
      const ref = anchor.character !== undefined ? this.characterRect(card, anchor.character) : card.getBoundingClientRect()
      const top = this.scroller.getBoundingClientRect().top
      if (ref && Math.abs(ref.top - top - anchor.y) <= 1) this.pinned = { anchor, scrollTop: this.scroller.scrollTop }
    }
    if (anchor?.focus && key) {
      this.cards.get(key)?.element.querySelector<HTMLElement>('[data-focus="' + anchor.focus + '"]')?.focus({ preventScroll: true })
    }
  }

  private paint(keep?: number) {
    if (!this.active) return
    const h = this.scroller.clientHeight
    const top = this.scroller.scrollTop
    const indices = visibleCards(this.layout.lanes, top - h, top + h * 2)
    if (keep !== undefined && !indices.includes(keep)) {
      indices.push(keep)
      indices.sort((a, b) => a - b)
    }
    const wanted = new Set(indices.map((index) => this.entries[index].key))
    for (const [key, card] of this.cards) {
      if (!wanted.has(key) || this.entries[this.indices.get(key) ?? -1] !== card.entry) {
        this.cardObserver.unobserve(card.element)
        card.element.remove()
        this.cards.delete(key)
      }
    }
    let before: Element | null = null
    for (let i = indices.length - 1; i >= 0; i--) {
      const index = indices[i]
      const entry = this.entries[index]
      const { top, column } = this.layout.positions[index]
      const card = this.card(entry)
      if (card.parentNode !== this.list || card.nextElementSibling !== before) this.list.insertBefore(card, before)
      before = card
      const transform = 'translate(' + column * (this.cardWidth + cardGap) + 'px,' + top + 'px)'
      if (card.style.transform !== transform) card.style.transform = transform
      if (entry.key === this.info?.gap) {
        let gap = card.querySelector<HTMLElement>('.gap')
        if (!gap) {
          gap = element('div', 'gap', '此处有部分推文等待 X 提供 ')
          gap.append(this.button('继续接续', () => this.older(true)))
          card.prepend(gap)
        }
        gap.querySelector('button')!.hidden = this.info.status === 'end'
      } else card.querySelector('.gap')?.remove()
    }
  }

  private capture(): Anchor | undefined {
    if (!this.info || !this.active || !this.host.isConnected) return
    const top = this.scroller.getBoundingClientRect().top
    const candidate = this.root.activeElement?.closest<HTMLElement>('[data-key]')
    const bounds = candidate?.getBoundingClientRect()
    const focused = bounds && bounds.bottom > top && bounds.top < top + this.scroller.clientHeight ? candidate : undefined
    // Repeated rewraps must retain the very same character, even if its new line
    // begins with an earlier character or a tall neighbour now crosses the edge.
    const pin = this.pinned
    if (!focused && pin && Math.abs(pin.scrollTop - this.scroller.scrollTop) < .5 && this.cards.has(pin.anchor.key)) {
      return pin.anchor
    }
    const bottom = top + this.scroller.clientHeight
    const card = focused ?? [...this.list.querySelectorAll<HTMLElement>('[data-key]')].find((node) => {
      const bounds = node.getBoundingClientRect()
      return bounds.bottom > top + 2 && bounds.top < bottom
    })
    const key = card?.dataset.key
    if (!card || !key) {
      // A network reply may arrive between a fast scroll and the next paint.
      // Use the current scroll offset, never a saved position from a previous tab visit.
      const y = this.scroller.scrollTop
      const [index] = visibleCards(this.layout.lanes, y, y + this.scroller.clientHeight)
      const entry = this.entries[index]
      if (!entry) return
      return { key: entry.key, y: this.layout.positions[index].top - y, neighbours: [] }
    }
    const index = this.indices.get(key) ?? 0
    const body = card.querySelector('.body')
    let character: number | undefined
    let y = card.getBoundingClientRect().top - top
    if (body && y < 0 && !focused && body.getBoundingClientRect().bottom > top) {
      let low = 0
      let high = Math.max(0, (body.textContent?.length ?? 0) - 1)
      while (low < high) {
        const middle = (low + high) >>> 1
        const rect = this.characterRect(card, middle)
        if (rect && rect.bottom > top + 2) high = middle
        else low = middle + 1
      }
      const rect = this.characterRect(card, low)
      if (rect) { character = low; y = rect.top - top }
    }
    const focus = focused && this.root.activeElement instanceof HTMLElement ? this.root.activeElement.dataset.focus : undefined
    return { key, y, character, focus, neighbours: [this.entries[index + 1]?.key, this.entries[index - 1]?.key].filter(Boolean) }
  }

  private characterRect(card: HTMLElement, offset: number) {
    const body = card.querySelector('.body')
    if (!body) return
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
    for (let text = walker.nextNode(); text; text = walker.nextNode()) {
      const length = text.textContent?.length ?? 0
      if (offset < length) {
        const range = document.createRange()
        range.setStart(text, offset)
        range.setEnd(text, offset + 1)
        return range.getBoundingClientRect()
      }
      offset -= length
    }
    return
  }

  private remember() {
    if (!this.active || !this.info) return
    const anchor = this.scroller.scrollTop > 2 ? this.capture() : undefined
    if (anchor) this.historyAnchor.set(this.info.tab, anchor)
    else this.historyAnchor.delete(this.info.tab)
    this.closeMenu()
  }

  private card(entry: TimelineEntry) {
    const previous = this.cards.get(entry.key)
    if (previous?.entry === entry) return previous.element
    const { post, key } = entry
    const node = element('article', 'card')
    node.dataset.key = key
    node.dataset.postId = post.id
    node.dataset.publishedAt = post.publishedAt
    if (entry.promoted || entry.repostedBy) node.append(element('small', '', entry.promoted ? '推广' : '@' + entry.repostedBy + ' 转发'))
    node.append(this.post(post, key))
    const actions = element('div', 'actions')
    const open = this.button('查看原帖', () => this.send({ kind: 'open', key, postId: post.id }))
    open.dataset.focus = 'open'
    const collect = this.button('收集', () => this.send({ kind: 'collect', key, postId: post.id }))
    collect.dataset.focus = 'collect'
    const more = this.button('···', () => {
      const bounds = more.getBoundingClientRect()
      this.showMenu(bounds.left, bounds.bottom, { key, postId: post.id }, more)
    })
    more.setAttribute('aria-label', '推文操作')
    more.dataset.focus = 'more'
    actions.append(open, collect, more)
    node.append(actions)
    node.addEventListener('click', (event) => {
      if (!event.isTrusted || !(event.target instanceof Element) || event.target.closest('button') || window.getSelection()?.toString()) return
      const link = event.target.closest('a')
      if (link) {
        if (!post.quoted || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return
        const url = new URL(link.href)
        if (!['x.com', 'twitter.com', 'www.x.com', 'www.twitter.com'].includes(url.hostname) ||
            url.pathname.match(/\/status\/(\d+)\/?$/)?.[1] !== post.quoted.id) return
        event.preventDefault()
        this.send({ kind: 'open', key, postId: post.quoted.id })
        return
      }
      const target = this.target(event.target)
      if (target) this.send({ kind: 'open', ...target })
    })
    node.addEventListener('contextmenu', (event) => {
      if (!event.isTrusted || !(event.target instanceof Element)) return
      const target = this.target(event.target)
      if (!target) return
      event.preventDefault()
      this.showMenu(event.clientX, event.clientY, target, event.target.closest<HTMLElement>('button') ?? undefined)
    })
    this.cards.set(key, { element: node, entry })
    this.cardObserver.observe(node)
    return node
  }

  private post(post: TimelinePost, key: string, quote = false) {
    const fragment = document.createDocumentFragment()
    const person = element('div', 'person')
    if (post.avatar) {
      const avatar = element('img', 'avatar')
      avatar.src = post.avatar
      avatar.alt = ''
      avatar.loading = 'lazy'
      person.append(avatar)
    }
    const author = element('div')
    if (post.name) author.append(element('strong', '', post.name))
    const date = post.publishedAt ? new Date(post.publishedAt).toLocaleString(undefined, { month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit' }) : ''
    author.append(element('div', 'metadata', [post.handle && '@' + post.handle, date].filter(Boolean).join(' · ')))
    person.append(author)
    fragment.append(person)
    if (post.replyTo) fragment.append(element('small', '', '回复 @' + post.replyTo))
    if (post.text || post.incomplete) {
      const body = element('p', 'body')
      textContent(body, post.text || '此推文的内容需在 X 中查看')
      fragment.append(body)
    }
    if (post.incomplete && !quote) fragment.append(this.button('查看全文', () => this.send({ kind: 'open', key, postId: post.id })))
    if (post.link) fragment.append(link(post.link.url, post.link.label))
    if (post.poll?.length) {
      const poll = element('ul')
      for (const label of post.poll) poll.append(element('li', '', label))
      fragment.append(poll)
    }
    if (post.media.length) {
      const gallery = element('div', 'media')
      for (const media of post.media) gallery.append(this.asset(media, key, post.id))
      fragment.append(gallery)
    }
    if (post.quoted && !quote) {
      const content = element('aside', 'quote')
      const postId = post.quoted.id
      content.dataset.postId = postId
      const open = this.button('查看引用原帖 ↗', () => this.send({ kind: 'open', key, postId }))
      open.className = 'quote-open'
      open.dataset.focus = 'quote'
      content.append(open, this.post(post.quoted, key, true))
      fragment.append(content)
    }
    if (!quote && !this.prefs?.config.quietMetrics && [post.replies, post.reposts, post.likes, post.bookmarks].some((value) => value !== undefined)) {
      fragment.append(element('div', 'metadata', [['回复',post.replies],['转发',post.reposts],['赞',post.likes],['收藏',post.bookmarks]]
        .filter(([, value]) => value !== undefined).map(([label,value]) => label + ' ' + value).join(' · ')))
    }
    if (!quote && this.prefs?.config.showReadVelocity && post.views !== undefined && post.publishedAt) {
      const hours = Math.max(1, (Date.now() - Date.parse(post.publishedAt)) / 3_600_000)
      const count = Math.round(post.views / hours).toLocaleString()
      fragment.append(element('div', 'metadata', this.prefs.config.readVelocityDensity === 'compact' ? count + ' / 小时' : '平均每小时 ' + count + ' 次浏览'))
    }
    return fragment
  }

  private asset(media: TimelineMedia, key: string, postId: string) {
    const label = media.kind === 'image' ? '查看图片' : media.kind === 'video' ? '播放视频' : media.kind === 'audioLink' ? '收集音频链接' : '收集文件'
    const asset = this.button(label, () => this.send({
      kind: media.kind === 'image' ? 'image' : media.kind === 'file' || media.kind === 'audioLink' ? 'collect' : 'open',
      key, postId, media: media.key
    }))
    asset.className = 'asset'
    asset.dataset.media = media.key
    asset.dataset.focus = 'asset-' + postId + '-' + encodeURIComponent(media.key)
    asset.setAttribute('aria-label', label)
    const img = element('img')
    if (!media.preview) asset.classList.add('attachment')
    if (media.preview) {
      const url = new URL(media.preview)
      url.searchParams.set('name', 'small')
      img.src = url.href
      img.alt = media.alt || label
      img.decoding = 'async'
      img.loading = 'lazy'
      if (media.width && media.height) {
        const scale = Math.min(1, 300 / media.width, 180 / media.height)
        img.width = Math.round(media.width * scale)
        img.height = Math.round(media.height * scale)
      } else img.width = 200
      asset.replaceChildren(img)
      if (media.kind !== 'image') asset.append(element('span', '', label))
    }
    return asset
  }

  private menuAnchor?: HTMLElement

  private showMenu(x: number, y: number, target: ReaderTarget, anchor?: HTMLElement) {
    this.closeMenu()
    const menu = element('div', 'menu')
    this.menuAnchor = anchor
    this.menu = menu
    const options: { label: string; kind: 'collect' | 'download' | 'mute' | 'block' | 'hide' }[] = [
      { label: '收集到白板', kind: 'collect' }, { label: '下载素材', kind: 'download' }
    ]
    if (!target.media) options.push({ label: '在 X 上拉黑…', kind: 'block' }, { label: '在 Capybara 屏蔽', kind: 'mute' }, { label: '隐藏此推文', kind: 'hide' })
    for (const { label, kind } of options) menu.append(this.button(label, () => {
      this.closeMenu(true)
      this.send({ kind, ...target })
    }))
    this.shell.append(menu)
    menu.style.left = Math.max(4, Math.min(x, innerWidth - menu.offsetWidth - 6)) + 'px'
    menu.style.top = Math.max(4, Math.min(y, innerHeight - menu.offsetHeight - 6)) + 'px'
    menu.querySelector('button')?.focus({ preventScroll: true })
  }

  private closeMenu(focus = false) {
    this.menu?.remove()
    this.menu = undefined
    if (focus) this.menuAnchor?.focus({ preventScroll: true })
    this.menuAnchor = undefined
  }

  private scheduleHistory() {
    clearTimeout(this.historyTimer)
    if (!this.prefs?.config.keepReadingHistory || !this.active || document.hidden) return
    this.historyTimer = setTimeout(() => {
      const bounds = this.scroller.getBoundingClientRect()
      const keys = [...this.list.querySelectorAll<HTMLElement>('[data-key]')].flatMap((card) => {
        const rectangle = card.getBoundingClientRect()
        const key = card.dataset.key
        if (!key || this.sentHistory.has(key) || Math.min(rectangle.bottom, bounds.bottom) - Math.max(rectangle.top, bounds.top) < 40) return []
        this.sentHistory.add(key)
        return [key]
      })
      if (keys.length) this.send({ kind: 'history', keys })
      if (this.sentHistory.size > 4000) this.sentHistory.clear()
    }, 600)
  }
}

if (process.isMainFrame && location.origin === 'https://x.com') {
  let reader: Reader | undefined
  let latest: { feed: TimelinePublication | null; preferences: TimelinePreferences; visible: boolean } | undefined
  function apply() {
    if (!document.body || !latest) return
    if (!reader && latest.feed && isHome()) reader = new Reader()
    reader?.receive(latest.feed, latest.preferences, latest.visible)
  }
  ipcRenderer.on('x-timeline:refresh', (_event, generation: number) => reader?.refresh(generation, true))
  ipcRenderer.on('x-timeline:columns', (_event, columns: 1 | 2, generation: number) => reader?.columns(columns, generation))
  ipcRenderer.on('x-timeline:shortcut', (_event, kind: 'collect' | 'download') => reader?.shortcut(kind))
  ipcRenderer.on('x-timeline:state', (_event, state: NonNullable<typeof latest>) => {
    latest = state
    apply()
  })
  document.addEventListener('DOMContentLoaded', () => {
    apply()
    ipcRenderer.send('x-timeline:action', { kind: 'snapshot' })
  }, { once: true })
}
