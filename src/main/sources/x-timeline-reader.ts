import { resolveTarget } from '../../shared/x-reader-actions'
import type { WebContents } from 'electron'
import type { TimelineEntry, TimelinePost, TimelineMedia, TimelinePage, TimelinePosition, TimelinePreferences } from '../../shared/x-timeline'
import type { XTimelineTab } from '../../shared/x-browser'
import { object, observeTimeline } from './x-timeline-source'
import { TimelineFeed } from './x-timeline-store'

interface ReaderHost {
  preferences: () => TimelinePreferences
  hidden: () => string[]
  drive: (kind: 'older' | 'refresh') => Promise<unknown>
  reload: (tab: XTimelineTab) => Promise<void>
  open: (kind: string, post: TimelinePost, media?: TimelineMedia) => void
  history: (entries: TimelineEntry[]) => void
  columns: (columns: 1 | 2) => void
}

export const TIMELINE_ACTION = 'x-timeline:action'
export const TIMELINE_STATE = 'x-timeline:state'

function home(url: string) {
  const target = URL.parse(url)
  return target?.origin === 'https://x.com' && /^\/home\/?$/.test(target.pathname)
}

export class XTimelineReader {
  private feeds = new Map<XTimelineTab, TimelineFeed>()
  private tab: XTimelineTab | 'other' = 'other'
  private document = 0
  private generation = 0
  private account = ''
  private visible = false
  private native = false
  private waiting: { page: TimelinePage; document: number }[] = []
  private task?: {
    tab: XTimelineTab
    kind: 'older' | 'refresh'
    cursor?: string
    automatic?: boolean
    refreshAfter?: { position: unknown; checkLatest: boolean }
    restoringTab?: boolean
    position?: TimelinePosition
    since: number
    fallback?: ReturnType<typeof setTimeout>
    timer?: ReturnType<typeof setTimeout>
  }
  private connection: ReturnType<typeof observeTimeline>

  constructor(private wc: WebContents, private host: ReaderHost) {
    this.connection = observeTimeline(wc, () => this.document, (page, document) => {
      if (!this.account) {
        if (this.waiting.length < 24) this.waiting.push({ page, document })
        return
      }
      this.ingest(page)
    }, (message, tab, retryAfter, input, sequence) => this.failed(message, tab, retryAfter, input, sequence),
    tab => this.feeds.get(tab)?.newer)
    wc.ipc.on(TIMELINE_ACTION, (event, raw: unknown) => {
      if (event.senderFrame !== wc.mainFrame || !home(event.senderFrame.url)) return
      this.command(raw)
    })
    wc.once('destroyed', () => this.clearTask())
    wc.on('did-finish-load', () => this.publish(true))
    wc.on('devtools-closed', () => { void this.connect() })
  }

  connect() {
    return this.connection.start()
  }

  navigate() {
    this.document++
    this.tab = 'other'
    this.waiting = []
    if (!this.task?.restoringTab) this.clearTask()
    this.generation++
  }

  authenticate(account: string) {
    if (account === this.account) return
    if (this.account && !(this.account === 'authenticated-session' && account)) {
      this.document++
      this.feeds.clear()
      this.waiting = []
      this.clearTask()
      this.generation++
    }
    this.account = account
    if (account) {
      const waiting = this.waiting
      this.waiting = []
      for (const row of waiting) if (row.document === this.document) this.ingest(row.page)
    }
    this.publish(true)
  }

  select(tab: XTimelineTab | 'other') {
    if (this.tab === tab) return
    this.tab = tab
    this.generation++
    if (this.task && this.task.tab !== tab && !this.task.restoringTab) this.clearTask()
    this.publish(true)
  }

  setVisible(visible: boolean) {
    if (this.visible === visible) return
    this.visible = visible
    this.publish()
  }

  refresh() {
    // The toolbar lives in another renderer. Capture the actual reading
    // position in the guest before a manual refresh can replace its document.
    if (this.visible && !this.wc.isDestroyed()) this.wc.send('x-timeline:refresh', this.generation)
  }

  refreshPreferences() {
    this.publish()
  }

  private get active() {
    return this.tab === 'other' ? undefined : this.feeds.get(this.tab)
  }

  private filter() {
    const { config } = this.host.preferences()
    const muted = new Set(config.mutedAccounts)
    const hidden = new Set(this.host.hidden())
    return ({ post, repostedBy, promoted }: TimelineEntry) => {
      if ((promoted && config.hideAds) || hidden.has(post.id) || (post.quoted && hidden.has(post.quoted.id)) ||
          [post.handle, post.quoted?.handle, repostedBy].some((handle) => !!handle && muted.has(handle.toLowerCase()))) return false
      if (!config.mutedKeywords.length) return true
      const text = (post.text + '\n' + (post.quoted?.text || '')).normalize('NFKC').toLowerCase()
      return !config.mutedKeywords.some((word) => text.includes(word))
    }
  }

  private publish(force = false) {
    if (this.wc.isDestroyed() || !home(this.wc.getURL())) return
    const view = this.account && !this.native ? this.active : undefined
    this.wc.send(TIMELINE_STATE, {
      preferences: this.host.preferences(),
      visible: this.visible,
      feed: view?.ready ? view.publication(this.generation, this.filter(), force) : null
    })
  }

  private ingest(page: TimelinePage) {
    const feed = this.feeds.get(page.tab) ?? new TimelineFeed(page.tab)
    const task = this.task?.tab === page.tab ? this.task : undefined
    const kind = feed.ingest(page, this.filter(), task?.cursor)
    if (kind === 'ignored') return
    this.feeds.set(page.tab, feed)
    if (!task && feed !== this.active) return
    if (kind === 'refresh' && !task?.refreshAfter) feed.refreshMessage = ''
    // X can refresh the head or prefetch another page while the reader is
    // waiting. Only a response for the requested edge completes that task.
    const matches = task && (task.cursor ? task.cursor === page.input || (page.sequence !== undefined &&
      page.sequence > task.since && (kind === 'older' || kind === 'bridge')) :
      (kind === 'refresh' || kind === 'initial') && (page.sequence === undefined || page.sequence > task.since))
    if (task && !matches) {
      if (task.kind === 'older') feed.status = 'loading'
      this.publish()
      return
    }
    if (task?.kind === 'refresh') {
      // Publish the requested head immediately. A disconnected segment
      // carries a gap and its bottom cursor for subsequent downward reading.
      const added = feed.accept(this.filter(), true, task.automatic)
      feed.refreshMessage = added ? '' : '暂无新推文'
    }
    if (task) this.clearTask()
    if (task?.refreshAfter && this.active === feed && this.visible) {
      this.command({ kind: 'refresh', generation: this.generation, ...task.refreshAfter })
    } else this.publish()
  }

  private clearTask() {
    if (!this.task) return
    const feed = this.feeds.get(this.task.tab)
    if (feed) {
      if (feed.status === 'loading') feed.status = feed.activeCursor ? 'idle' : 'end'
      feed.refreshing = false
    }
    clearTimeout(this.task.timer)
    clearTimeout(this.task.fallback)
    this.task = undefined
  }

  private failed(message: string, tab?: XTimelineTab, retryAfter?: string, input?: string, sequence?: number) {
    const feed = tab ? this.feeds.get(tab) : this.active
    const task = this.task && (!tab || this.task.tab === tab) ? this.task : undefined
    if (task?.kind === 'refresh' && sequence !== undefined && sequence <= task.since && !retryAfter) return
    if (feed) {
      if (retryAfter) {
        const wait = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - Date.now()
        if (Number.isFinite(wait) && wait > 0) feed.blockedUntil = Date.now() + wait
      }
      const history = !!input && (input === feed.activeCursor || input === feed.older)
      if (task && tab && task.cursor !== input && !retryAfter && (task.cursor || input !== feed.newer)) return
      if (!task && input && !history && input !== feed.newer) return
      if (task ? task.kind === 'older' : history) {
        feed.status = 'error'
        feed.message = message
      } else {
        if (task?.kind === 'refresh' && feed.pendingCount(this.filter())) {
          feed.accept(this.filter(), false, task.automatic)
        }
        feed.refreshMessage = message
      }
    }
    if (task) this.clearTask()
    if (task?.refreshAfter && feed === this.active && this.visible && !retryAfter) {
      this.command({ kind: 'refresh', generation: this.generation, ...task.refreshAfter })
    } else this.publish()
  }

  private reloadHead(task: NonNullable<XTimelineReader['task']>) {
    if (task !== this.task || this.active?.tab !== task.tab || !this.visible || this.native) {
      if (task === this.task) this.clearTask()
      return
    }
    const feed = this.active
    if (task.automatic) {
      // Scrolling must never reload the document. A cached native notification
      // can disappear without a response, so keep the explicit check available.
      feed.hint = ''
      if (feed.pendingCount(this.filter())) feed.accept(this.filter(), false, true)
      this.clearTask()
      this.publish()
      return
    }
    feed.resume = task.position
    task.restoringTab = true
    task.since = this.connection.lastRequest(task.tab)
    void this.host.reload(task.tab).catch(() => {
      if (this.task === task) this.failed('无法加载 X 时间线，请重试', task.tab)
    }).finally(() => { task.restoringTab = false })
  }

  private drive(task: NonNullable<XTimelineReader['task']>, kind: 'older' | 'refresh') {
    task.cursor = kind === 'older' ? this.feeds.get(task.tab)?.activeCursor : undefined
    clearTimeout(task.timer)
    clearTimeout(task.fallback)
    task.timer = setTimeout(() => {
      if (task === this.task) this.failed('X 响应超时，请重试', task.tab, undefined, task.cursor)
    }, 10_000)
    void this.host.drive(kind).then((handled) => {
      if (this.task !== task) return
      if (kind === 'older') {
        if (!handled) return this.failed('暂时无法加载历史，请重试', task.tab, undefined, task.cursor)
        // The native virtual list can change height after the first scroll.
        // Re-enter its boundary only if it did not issue a request.
        let retries = 0
        const recheck = () => {
          if (this.task !== task || !this.visible || this.connection.lastRequest(task.tab) !== task.since) return
          void this.host.drive('older').catch(() => {})
          if (++retries < 2) task.fallback = setTimeout(recheck, 1800)
        }
        task.fallback = setTimeout(recheck, 1200)
        return
      }
      if (!handled) return this.reloadHead(task)
      // X sometimes only scrolls its own already-rendered list on click.
      // Fall back once if the click started no request. Never race slow I/O.
      task.fallback = setTimeout(() => {
        if (this.connection.lastHead(task.tab) <= task.since) this.reloadHead(task)
      }, 1500)
    }).catch(() => {
      if (this.task === task) this.failed('无法加载 X 时间线，请重试', task.tab, undefined, task.cursor)
    })
  }

  private command(raw: unknown) {
    const action = object(raw)
    if (action.kind === 'snapshot') return this.publish(true)
    if (!this.visible || !this.account || action.generation !== this.generation) return
    const feed = this.active
    if (!feed?.ready) return
    if (action.kind === 'resumed') {
      feed.resume = undefined
      return
    }
    if (action.kind === 'native') {
      this.native = true
      this.publish(true)
      return
    }
    if (action.kind === 'columns' && (action.columns === 1 || action.columns === 2)) {
      this.host.columns(action.columns)
      return
    }
    if (action.kind === 'hint') {
      const count = typeof action.count === 'number' && Number.isSafeInteger(action.count) && action.count > 0 ? action.count : 0
      const hint = action.available === true ? (count ? `X 提示更新 ${count} 条` : 'X 提示更新 · 点击检查') : ''
      if (feed.hint !== hint) {
        feed.hint = hint
        if (hint && !this.task) feed.refreshMessage = ''
        this.publish()
      }
      return
    }
    if (action.kind === 'older' || action.kind === 'refresh') {
      if (this.task) {
        if (action.kind === 'refresh' && !action.automatic && this.task.kind === 'older' && this.task.tab === feed.tab) {
          this.task.refreshAfter = { position: action.position, checkLatest: action.checkLatest === true }
          feed.refreshMessage = '历史加载后将检查更新'
        }
        this.publish()
        return
      }
      if (action.kind === 'older' && !feed.activeCursor) return this.publish()
      const cached = !feed.hint && action.checkLatest !== true
      if (action.kind === 'refresh' && (cached || feed.blockedUntil > Date.now()) &&
          !feed.disconnected && feed.pendingCount(this.filter())) {
        feed.refreshMessage = ''
        feed.accept(this.filter(), false, action.automatic === true)
        this.publish()
        return
      }
      if (feed.blockedUntil > Date.now()) return this.publish()
      const kind = action.kind
      const task: NonNullable<XTimelineReader['task']> = { tab: feed.tab, kind, automatic: action.automatic === true, since: this.connection.lastRequest(feed.tab) }
      this.task = task
      feed.refreshMessage = ''
      if (kind === 'older') {
        task.cursor = feed.activeCursor
        feed.status = 'loading'
        feed.message = ''
      } else {
        const { key, y, character } = object(action.position)
        if (typeof key === 'string' && feed.entries.has(key) && typeof y === 'number' && Number.isFinite(y)) {
          task.position = { key, y, character: typeof character === 'number' && Number.isSafeInteger(character) && character >= 0 ? character : undefined }
        }
        feed.resume = undefined
        feed.refreshing = true
      }
      this.publish()
      void this.connect().then((connected) => {
        if (task !== this.task) return
        if (connected) this.drive(task, kind)
        else this.failed('无法连接 X 时间线，请重试', feed.tab, undefined, task.cursor)
      })
      return
    }
    if (action.kind === 'history' && Array.isArray(action.keys) && this.host.preferences().config.keepReadingHistory) {
      const keys = action.keys.slice(0, 30)
      const entries = keys.flatMap((key) => typeof key === 'string' && feed.entries.get(key) || [])
      this.host.history(entries.filter(this.filter()))
      return
    }
    if (typeof action.kind !== 'string' || !['open', 'hide', 'mute', 'block', 'collect', 'download', 'image'].includes(action.kind) ||
        typeof action.key !== 'string') return
    const entry = feed.entries.get(action.key)
    if (!entry || !this.filter()(entry)) return
    if (typeof action.postId !== 'string' || (action.media !== undefined && typeof action.media !== 'string')) return
    const target = resolveTarget(entry, { key: action.key, postId: action.postId, media: action.media })
    if (target) this.host.open(action.kind, target.post, target.media)
  }

  selecting(tab: XTimelineTab) {
    if (this.task && this.task.tab !== tab) this.clearTask()
  }

  hasCards() {
    return home(this.wc.getURL()) && !this.native && this.active?.ready === true
  }

  useCards(layoutOnly = false) {
    if (layoutOnly && this.hasCards() && this.visible && !this.wc.isDestroyed()) {
      this.wc.send('x-timeline:columns', this.host.preferences().config.readerColumns, this.generation)
      return
    }
    const wasNative = this.native
    this.native = false
    this.publish(wasNative)
  }
}
