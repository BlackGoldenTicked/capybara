import type { TimelineEntry, TimelinePage, TimelinePublication, TimelineSnapshot } from '../../shared/x-timeline'
import type { XTimelineTab } from '../../shared/x-browser'

// The transport order is only for joining opaque cursor chains. The reader
// orders the displayed post (including the original of a repost) by its date.
// Dates are normalized ISO strings. Compare decimal IDs without losing bits.
function newestFirst(a: TimelineEntry, b: TimelineEntry) {
  const left = a.post.publishedAt
  const right = b.post.publishedAt
  if (left !== right) return left > right ? -1 : 1
  if (!left || a.post.id === b.post.id) return 0
  return b.post.id.length - a.post.id.length || (a.post.id > b.post.id ? -1 : 1)
}

type Visible = (entry: TimelineEntry) => boolean

export class TimelineFeed {
  revision = 0
  ready = false
  private seekingHistory = false
  private historyTail?: string
  private reachedEnd = false
  private seekFrom?: string
  private headSequence = 0
  older?: string
  newer?: string
  activeCursor?: string
  readonly entries = new Map<string, TimelineEntry>()
  order: string[] = []
  pending: string[] = []
  disconnected = false
  gap?: string
  hint = ''
  status: TimelineSnapshot['status'] = 'idle'
  message = ''
  refreshing = false
  refreshMessage = ''
  resume?: TimelineSnapshot['resume']
  jump?: string
  private jumpIfAtTop = false
  blockedUntil = 0
  private bridge: string[] = []
  private visited = new Set<string>()
  private published: TimelineSnapshot | undefined

  readonly tab: XTimelineTab

  constructor(tab: XTimelineTab) { this.tab = tab }

  ingest(page: TimelinePage, visible: Visible = () => true, requestedHistory?: string): 'initial' | 'older' | 'refresh' | 'bridge' | 'ignored' {
    if (page.tab !== this.tab) return 'ignored'
    const expectedHistory = !!page.input && page.input === requestedHistory
    const head = !page.input || (!expectedHistory && page.input === this.newer && page.input !== this.activeCursor && page.input !== this.older)
    if (head && page.sequence !== undefined) {
      if (page.sequence <= this.headSequence) return 'ignored'
      this.headSequence = page.sequence
    }
    const byKey = new Map(page.entries.map((entry) => [entry.key, entry]))
    const incoming = [...byKey.keys()]
    const known = new Set(this.order)
    const reserved = new Set([...this.pending, ...this.bridge])
    let novel = incoming.filter((key) => !known.has(key) && !reserved.has(key))
    let cycle = false
    let kind: ReturnType<TimelineFeed['ingest']>
    if (!this.ready) {
      if (page.input) return 'ignored'
      this.ready = true
      this.order = incoming
      this.historyTail = incoming.at(-1)
      this.reachedEnd = Boolean(page.end)
      this.older = this.activeCursor = page.older
      this.newer = page.newer
      kind = 'initial'
    } else if (page.input && page.input === this.activeCursor) {
      this.visited.add(page.input)
      cycle = !!page.older && this.visited.has(page.older)
      this.activeCursor = page.older
      kind = 'bridge'
      if (this.seekingHistory && !this.gap) {
        novel = this.fillInterior(incoming, novel, this.disconnected ? undefined : this.seekFrom)
      }
      if (this.disconnected) {
        if (this.overlapsFront(incoming, known)) {
          const edge = incoming.findIndex((key) => known.has(key))
          this.pending = [...new Set([...this.bridge, ...incoming.slice(0, edge)])].filter((key) => !known.has(key))
          this.bridge = []
          this.disconnected = false
        } else {
          this.bridge = this.bridge.concat(novel)
        }
      } else if (this.gap) {
        // The gap is marked at the first card of the older segment.
        const boundary = this.order.indexOf(this.gap)
        const join = incoming.indexOf(this.gap)
        const missing = new Set(incoming.slice(0, join < 0 ? incoming.length : join))
        this.order.splice(boundary, 0, ...novel.filter((key) => missing.has(key)))
        if (join >= 0) this.gap = undefined
      } else if (!this.seekingHistory) {
        this.order = this.order.concat(novel)
        this.historyTail = incoming.at(-1) ?? this.historyTail
        this.reachedEnd = !page.older
        this.older = page.older
        kind = 'older'
      }
      if (this.seekingHistory && !this.disconnected && !this.gap) {
        const edge = incoming.indexOf(this.historyTail ?? '')
        if (edge >= 0 || (page.older && page.older === this.older)) {
          if (edge >= 0) {
            const suffix = new Set(incoming.slice(edge + 1))
            this.order = this.order.concat(novel.filter((key) => suffix.has(key)))
          }
          this.seekingHistory = false
          this.seekFrom = undefined
          this.historyTail = incoming.at(-1) ?? this.historyTail
          this.reachedEnd = !page.older
          this.older = page.older
        }
      }
    } else if (expectedHistory || (page.input && page.input === this.older && this.seekingHistory)) {
      // Accept the issued page even if a concurrent head replaced its cursor.
      // Only advance the old chain while that chain is still being sought.
      this.order = this.order.concat(novel)
      if (this.seekingHistory && page.input === this.older) {
        this.older = page.older
        this.historyTail = incoming.at(-1) ?? this.historyTail
        this.reachedEnd = !page.older
      }
      kind = 'older'
    } else if (!page.input || page.input === this.newer) {
      const current = this.visibleEntries(this.order, visible)
      const top = current[0]
      const continuous = !this.order.length || !!page.input || this.overlapsFront(incoming, known) ||
        (top && byKey.has(top.key)) || this.pending.some((key) => byKey.has(key))
      // New posts may follow an old pinned/recommended item, even the old
      // tail. Keep them out of both interior gap filling and history suffixes.
      const fresh = new Set(novel.filter((key) => {
        const entry = byKey.get(key)!
        return top?.post.publishedAt && entry.post.publishedAt && newestFirst(entry, top) < 0
      }))
      novel = novel.filter((key) => !fresh.has(key))
      if (!page.input) this.seekFrom = undefined
      if (continuous && !this.gap && incoming.length) novel = this.fillInterior(incoming, novel)
      this.newer = page.newer ?? this.newer
      if (!page.input && (page.older || page.end || incoming.includes(this.historyTail ?? ''))) {
        const edge = incoming.indexOf(this.historyTail ?? '')
        if (edge >= 0) {
          const suffix = new Set(incoming.slice(edge + 1))
          this.order = this.order.concat(novel.filter((key) => suffix.has(key)))
          novel = novel.filter((key) => !suffix.has(key))
        }
        const previousCursor = this.activeCursor
        this.visited.clear()
        const historyComplete = this.reachedEnd && edge < 0 && continuous && !this.gap
        this.activeCursor = historyComplete || page.end ? undefined : page.older ?? previousCursor
        this.seekingHistory = !!this.order.length && this.older !== this.activeCursor && edge < 0
        if (!this.seekingHistory) {
          this.older = this.activeCursor
          if (edge >= 0) this.historyTail = incoming.at(-1)
          if (this.activeCursor) this.reachedEnd = false
          else if (page.end) this.reachedEnd = true
        }
      }
      // A head response can also backfill older recommendations. Make those
      // readable immediately, without counting them or advancing the head.
      if (top?.post.publishedAt) {
        const backfill = new Set(novel.filter((key) => newestFirst(byKey.get(key)!, top) >= 0))
        this.order.push(...backfill)
        novel = novel.filter((key) => !backfill.has(key))
      }
      const previous = [...this.pending, ...this.bridge]
      const available = new Set([...novel, ...fresh, ...previous])
      const update = incoming.filter((key) => available.has(key))
      const overlap = previous.indexOf(update[0])
      // Replays may start below the pending head or extend a disconnected batch.
      const merged = [...new Set([...(overlap > 0 ? previous.slice(0, overlap) : []), ...update, ...previous])]
      if (continuous && (update.length || !this.disconnected)) {
        this.pending = merged
        this.bridge = []
        this.disconnected = false
      } else if (novel.length || fresh.size) {
        this.bridge = merged
        this.pending = []
        this.disconnected = true
      }
      kind = 'refresh'
    } else return 'ignored'
    if (kind === 'bridge' && novel.length) {
      // X may re-rank an entire page, or omit the former boundary post. The
      // cursor may advance without a matching ID. Keep every received row,
      // while retaining any unresolved gap instead of claiming a proven join.
      const placed = new Set([...this.order, ...this.pending, ...this.bridge])
      for (const key of novel) if (!placed.has(key)) this.order.push(key)
    }
    for (const entry of byKey.values()) this.entries.set(entry.key, entry)
    if (kind === 'refresh' && this.status === 'error' && this.activeCursor) return kind
    this.status = cycle ? 'error' : this.activeCursor ? 'idle' : 'end'
    this.message = cycle ? 'X 返回了重复的分页位置，已暂停加载'
      : !this.activeCursor && this.seekingHistory ? 'X 暂未提供更早的这段时间线' : ''
    return kind
  }

  // A fresh page may end halfway through a missing run. Keep its last
  // matched position for the next cursor instead of counting the run as new.
  private fillInterior(incoming: string[], novel: string[], after?: string) {
    const positions = new Map(this.order.map((key, i) => [key, i]))
    const remaining = new Set(novel)
    const inserts = new Map<number, string[]>()
    let left = after ? positions.get(after) ?? -1 : -1
    let run: string[] = []
    const insert = (index: number) => {
      if (!run.length) return
      inserts.set(index, [...(inserts.get(index) ?? []), ...run])
      for (const id of run) remaining.delete(id)
    }
    for (const key of incoming) {
      const position = positions.get(key)
      if (position === undefined) {
        if (left >= 0 && remaining.has(key)) run.push(key)
        continue
      }
      if (position > left) insert(position)
      left = position
      run = []
    }
    if (left >= 0 && left < this.order.length - 1) insert(left + 1)
    if (inserts.size) this.order = this.order.flatMap((key, i) => [...(inserts.get(i) ?? []), key])
    const inserted = new Set(novel.filter((key) => !remaining.has(key)))
    this.seekFrom = [...incoming].reverse().find(key => positions.has(key) || inserted.has(key)) ?? after
    return [...remaining]
  }

  private overlapsFront(keys: string[], known: Set<string>) {
    if (keys.includes(this.order[0] ?? '')) return true
    if (this.tab !== 'for-you') return keys.some((key) => known.has(key))
    const current = this.order.slice(0, 12)
    return keys.some((key, index) => {
      const position = current.indexOf(key)
      return position >= 0 && keys[index + 1] === current[position + 1] && index + 1 < keys.length
    })
  }

  private visibleEntries(keys: string[], visible: Visible) {
    const ids = new Set<string>()
    const entries: TimelineEntry[] = []
    for (const key of keys) {
      const entry = this.entries.get(key)
      if (!entry || !visible(entry) || ids.has(entry.post.id)) continue
      ids.add(entry.post.id)
      entries.push(entry)
    }
    return entries.sort(newestFirst)
  }

  private updates(entries: TimelineEntry[], visible: Visible, keys = this.pending) {
    if (!keys.length) return []
    const ids = new Set(entries.map((entry) => entry.post.id))
    const top = entries[0]
    return this.visibleEntries(keys, visible).filter((entry) =>
      !ids.has(entry.post.id) && (!top?.post.publishedAt || newestFirst(entry, top) < 0))
  }

  pendingCount(visible: Visible) {
    if (!this.pending.length) return 0
    return this.updates(this.visibleEntries(this.order, visible), visible).length
  }

  accept(visible: Visible, separate = false, jumpIfAtTop = false) {
    if (separate && this.disconnected && this.bridge.length) {
      this.gap = this.visibleEntries(this.order, visible)[0]?.key ?? this.order[0]
      this.pending = this.bridge
      this.bridge = []
      this.disconnected = false
    }
    if (this.disconnected) return 0
    const current = this.visibleEntries(this.order, visible)
    const updates = this.updates(current, visible)
    const committed = new Set(this.order)
    this.pending = this.pending.filter((key) => !committed.has(key))
    // An explicit check must still return to the current head if X replayed
    // the same batch. A background check must never pull the reader away.
    this.jump = updates[0]?.key ?? (jumpIfAtTop ? undefined : current[0]?.key)
    this.jumpIfAtTop = jumpIfAtTop
    this.order = this.pending.concat(this.order)
    this.pending = []
    this.hint = ''
    return updates.length
  }

  publication(generation: number, visible: (entry: TimelineEntry) => boolean, force: boolean): TimelinePublication {
    const before = this.published
    const entries = this.visibleEntries(this.order, visible)
    const pending = this.updates(entries, visible).length
    const gapIndex = this.gap ? this.order.indexOf(this.gap) : -1
    const gap = gapIndex < 0 ? undefined : this.order.slice(gapIndex).find(key => visible(this.entries.get(key)!))
    const next: TimelineSnapshot = {
      tab: this.tab, generation, revision: ++this.revision, entries,
      pending,
      hint: this.disconnected && this.updates(entries, visible, this.bridge).length ? '有新推文 · 时间线待接续' : this.hint,
      status: this.status, message: this.message, jump: this.jump, jumpIfAtTop: this.jumpIfAtTop,
      gap, resume: this.resume,
      refreshing: this.refreshing, refreshMessage: this.refreshMessage,
      retryAt: this.blockedUntil > Date.now() ? this.blockedUntil : undefined
    }
    this.jump = undefined
    this.jumpIfAtTop = false
    this.published = next
    const { entries: current, ...meta } = next
    if (!force && before && before.generation === generation) {
      const previous = before.entries
      const offset = previous.length ? current.findIndex((entry) => entry.key === previous[0].key) : 0
      if (offset >= 0 && previous.every((entry, index) => current[offset + index]?.key === entry.key)) {
        return {
          ...meta, kind: 'patch', base: before.revision, prepend: current.slice(0, offset),
          append: current.slice(offset + previous.length), update: previous.flatMap((entry, index) => current[offset + index] !== entry ? [current[offset + index]] : [])
        }
      }
    }
    return { ...meta, kind: 'snapshot', entries: current }
  }
}
