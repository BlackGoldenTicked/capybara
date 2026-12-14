import type { WebContents } from 'electron'
import type { TimelineEntry, TimelineMedia, TimelinePage, TimelinePost } from '../../shared/x-timeline'

export function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {}
}

const list = (value: unknown): unknown[] => Array.isArray(value) ? value : []
const str = (value: unknown) => typeof value === 'string' ? value : ''
const count = (value: unknown) => (typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value))) && Number.isFinite(Number(value))
  ? Math.max(0, Number(value)) : undefined

function https(value: unknown, host?: string): string {
  const url = URL.parse(str(value))
  if (url?.protocol !== 'https:' || url.username || url.password || url.port || (host && url.hostname !== host)) return ''
  return url.href
}

function decode(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39);/g, (entity) => ({
    '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'"
  })[entity] ?? entity)
}

function unwrap(value: unknown) {
  const node = object(value)
  return node.__typename === 'TweetWithVisibilityResults' ? object(node.tweet) : node
}

function mediaFrom(items: unknown[]): { media: TimelineMedia[]; unavailableVideos: number } {
  const media: TimelineMedia[] = []
  let unavailableVideos = 0
  for (const raw of items) {
    const item = object(raw)
    const preview = https(item.media_url_https, 'pbs.twimg.com')
    const key = str(item.id_str) || preview
    if (!key || !preview) continue
    const size = object(item.original_info)
    const common = { key, preview, width: count(size.width), height: count(size.height), alt: str(item.ext_alt_text) }
    if (item.type === 'photo') {
      const original = new URL(preview)
      original.searchParams.set('name', 'orig')
      media.push({ ...common, kind: 'image', url: original.href })
      continue
    }
    if (item.type !== 'video' && item.type !== 'animated_gif') continue
    const variants = list(object(item.video_info).variants ?? item.variants).map(object)
    const mp4 = variants.filter((v) => v.content_type === 'video/mp4').sort((a,b) => (count(b.bitrate) ?? 0) - (count(a.bitrate) ?? 0))
    const url = [...mp4, ...variants].map((v) => https(v.url, 'video.twimg.com')).find(Boolean) ||
      list(item.ext_playlists).map((v) => https(object(v).url, 'video.twimg.com')).find(Boolean)
    if (!url) unavailableVideos++
    media.push({ ...common, kind: 'video', url: url || '' })
  }
  return { media, unavailableVideos }
}

function readPost(value: unknown, fallbackId = '', depth = 0): TimelinePost | undefined {
  const result = unwrap(value)
  const legacy = object(result.legacy)
  const details = object(result.details)
  const counts = object(result.counts)
  const id = str(result.rest_id) || str(legacy.id_str) || fallbackId
  if (!/^\d{1,22}$/.test(id)) return
  const user = object(object(object(result.core).user_results).result)
  const author = object(user.legacy)
  const core = object(user.core)
  const handle = [str(core.screen_name), str(author.screen_name)].find((name) => /^[a-z0-9_]{1,15}$/i.test(name)) || ''
  const url = 'https://x.com/' + (handle ? handle + '/status/' : 'i/status/') + id
  const note = object(object(object(result.note_tweet).note_tweet_results).result)
  const longText = str(note.text)
  let text = longText || str(details.full_text) || str(legacy.full_text)
  const entities = object(longText ? note.entity_set : legacy.entities)
  const urls = list(entities.urls ?? result.url_entities)
  const assets = list(result.media_entities2 ?? object(legacy.extended_entities).media ?? object(legacy.entities).media)
  // The site includes media URLs in the raw text and gives their visible text boundary.
  const range = list(longText ? [] : details.display_text_range ?? legacy.display_text_range)
  if (assets.length && typeof range[0] === 'number' && typeof range[1] === 'number' &&
      range[1] > range[0] && range[1] <= text.length) {
    text = Array.from(text).slice(range[0], range[1]).join('')
  }
  for (const raw of urls) {
    const entity = object(raw)
    const short = str(entity.url)
    const expanded = https(entity.expanded_url)
    if (short && expanded) text = text.replace(short, expanded)
  }
  const { media, unavailableVideos } = mediaFrom(assets)
  const mediaLinks = new Set(assets.map((m) => str(object(m).url)).filter(Boolean))
  for (const short of mediaLinks) text = text.replace(short, '')
  const card = object(result.card)
  const bindings = list(object(card.legacy).binding_values).map(object)
  const binding = (key: string) => str(object(bindings.find((item) => item.key === key)?.value).string_value)
  const cardUrl = https(binding('card_url')) || https(binding('vanity_url')) ||
    https(urls.map(object)[0]?.expanded_url)
  const poll = bindings.filter((entry) => /^choice\d+_label$/.test(str(entry.key))).map((entry) => str(object(entry.value).string_value)).filter(Boolean)
  const linkedAssets = new Set([cardUrl, ...urls.map(value => https(object(value).expanded_url))])
  for (const url of linkedAssets) {
    if (!url) continue
    if (/^https:\/\/(?:x|twitter)\.com\/i\/spaces\//i.test(url)) {
      media.push({ key: url, kind: 'audioLink', url })
    } else if (/\.(pdf|zip|gz|docx|xlsx|pptx|txt|md|csv|epub|json|tar|7z|mp3|m4a|ogg|opus|wav|flac|aac)(?:[?#]|$)/i.test(url)) {
      media.push({ key: url, kind: 'file', url })
    }
  }
  const title = binding('title')
  const quote = object(result.quoted_tweet_results ?? result.quoted_status_result)
  const quoted = depth === 0 ? readPost(quote.result, str(quote.rest_id ?? legacy.quoted_status_id_str), 1) : undefined
  const published = count(details.created_at_ms) ?? Date.parse(str(legacy.created_at))
  return {
    id, url, handle, name: decode(str(core.name) || str(author.name) || handle),
    avatar: https(object(user.avatar).image_url ?? author.profile_image_url_https, 'pbs.twimg.com'),
    publishedAt: Math.abs(published) <= 8.64e15 ? new Date(published).toISOString() : '',
    text: decode(text.trim()), media, unavailableVideos, quoted,
    incomplete: (!result.legacy && !result.details) || (!longText && Boolean(result.note_tweet || result.article || legacy.truncated)),
    link: title && cardUrl ? { label: decode(title), url: cardUrl } : undefined,
    poll: poll.length ? poll : undefined, replyTo: str(legacy.in_reply_to_screen_name),
    views: count(object(result.views).count), likes: count(counts.favorite_count ?? legacy.favorite_count),
    reposts: count(counts.retweet_count ?? legacy.retweet_count), replies: count(counts.reply_count ?? legacy.reply_count),
    bookmarks: count(counts.bookmark_count ?? legacy.bookmark_count)
  }
}

const operations = new Map<string, TimelinePage['tab']>([
  ['HomeTimeline', 'for-you'], ['HomeTimelineQuery', 'for-you'],
  ['HomeLatestTimeline', 'following'], ['HomeLatestTimelineQuery', 'following']
])

export function timelineRequest(raw: string, postData?: string): Pick<TimelinePage, 'tab' | 'input'> | undefined {
  const url = URL.parse(raw)
  if (!url || url.protocol !== 'https:' || url.port || !['x.com', 'twitter.com', 'api.x.com', 'api.twitter.com'].includes(url.hostname)) return
  const match = url.pathname.match(/^\/i\/api\/graphql\/[^/]+\/([a-zA-Z]+)$/) || url.pathname.match(/^\/graphql\/[^/]+\/([a-zA-Z]+)$/)
  const tab = match && operations.get(match[1])
  if (!tab) return
  try {
    const query = object(JSON.parse(url.searchParams.get('variables') || '{}'))
    const body = object(postData ? JSON.parse(postData) : undefined)
    const bodyVariables = typeof body.variables === 'string' ? JSON.parse(body.variables) : body.variables
    return { tab, input: str(query.cursor ?? object(bodyVariables).cursor) || undefined }
  } catch { return }
}

export function parseTimelinePage(request: Pick<TimelinePage, 'tab' | 'input'>, raw: unknown): TimelinePage | undefined {
  const data = object(object(raw).data)
  const home = object(data.home)
  const timeline = object(home.home_timeline_urt ?? home.home_latest_timeline ?? home.home_latest_timeline_urt)
  const instructions = timeline.instructions ?? object(timeline.timeline).instructions
  if (!Array.isArray(instructions)) return

  const entries: TimelineEntry[] = []
  let older: string | undefined
  let newer: string | undefined
  let end = false
  const add = (entryId: string, group: string, value: unknown) => {
    const item = object(value)
    const match = entryId.match(/(?:^|-)tweet-(\d+)(?:$|-)/)
    if (item.itemType !== 'TimelineTweet' && item.__typename !== 'TimelineTweet' && !item.tweet_results && !match) return
    const original = unwrap(object(item.tweet_results ?? item.tweetResults).result)
    const repost = object(original.retweeted_tweet_results ?? original.retweeted_status_result ??
      object(original.legacy).retweeted_status_results ?? object(original.legacy).retweeted_status_result).result
    const source = readPost(original, match?.[1])
    const post = readPost(repost) ?? source
    if (!post) return
    entries.push({
      key: entryId || (group ? group + ':' + post.id : 'tweet-' + post.id),
      group: group || entryId || 'tweet-' + post.id,
      post, repostedBy: repost ? source?.handle : undefined,
      promoted: Boolean(item.promotedMetadata || item.promoted_metadata || entryId.startsWith('promoted-'))
    })
  }
  const entry = (value: unknown) => {
    const row = object(value)
    const id = str(row.entryId ?? row.entry_id)
    const content = object(row.content)
    const cursor = str(content.cursorType ?? content.cursor_type).toLowerCase()
    if (cursor === 'bottom' || id.startsWith('cursor-bottom')) older = str(content.value) || undefined
    if (cursor === 'top' || id.startsWith('cursor-top')) newer = str(content.value) || undefined
    const item = content.itemContent ?? content.content
    if (!Array.isArray(item) && item) add(id, '', item)
    for (const raw of list(content.items ?? item)) {
      const module = object(raw)
      add(str(module.entryId ?? module.entry_id), id, object(module.item).itemContent ?? object(module.item).content ?? module.content)
    }
  }
  let recognized = false
  for (const raw of instructions) {
    const step = object(raw)
    const type = step.type ?? step.__typename
    if (type === 'TimelineAddEntries' || Array.isArray(step.entries)) {
      recognized = true
      list(step.entries).forEach(entry)
    } else if (type === 'TimelineReplaceEntry' || type === 'TimelinePinEntry' || step.entry) {
      recognized = true
      entry(step.entry)
    } else if (type === 'TimelineAddToModule' || Array.isArray(step.moduleItems ?? step.module_items)) {
      recognized = true
      for (const rawModule of list(step.moduleItems ?? step.module_items)) {
        const module = object(rawModule)
        add(str(module.entryId ?? module.entry_id), str(step.moduleEntryId ?? step.module_entry_id),
          object(module.item).itemContent ?? object(module.item).content ?? module.content)
      }
    } else if (type === 'TimelineTerminateTimeline' && str(step.direction).toLowerCase() === 'bottom') {
      recognized = true
      end = true
    }
  }
  // An empty/unknown response is not evidence that we reached the end of history.
  if (!recognized || (!entries.length && !older && !newer && !end)) return
  return { ...request, entries, older: end ? undefined : older, newer, end }
}

export function observeTimeline(wc: WebContents, generation: () => number, receive: (page: TimelinePage, generation: number) => void,
  fault: (message: string, tab?: TimelinePage['tab'], retryAfter?: string, input?: string, sequence?: number) => void,
  topCursor?: (tab: TimelinePage['tab']) => string | undefined) {
  const debuggerApi = wc.debugger
  let sequence = 0
  const latest = new Map<TimelinePage['tab'], number>()
  const heads = new Map<TimelinePage['tab'], number>()
  const requests = new Map<string, {
    request: NonNullable<ReturnType<typeof timelineRequest>>
    latePostData?: Promise<ReturnType<typeof timelineRequest>>
    generation: number
    sequence: number
    status?: number
    stream?: { initial: Promise<string | undefined>; chunks: string[]; bytes: number }
    retryAfter?: string
  }>()
  let enabling: Promise<boolean> | undefined
  let ready = false
  debuggerApi.on('detach', () => {
    ready = false
    requests.clear()
    if (!wc.isDestroyed()) fault('X 阅读器连接已断开，请检查更新以重新连接')
  })
  debuggerApi.on('message', (_event, method, raw: unknown, sessionId) => {
    if (sessionId) return
    const params = object(raw)
    const id = str(params.requestId)
    if (!id) return
    if (method === 'Network.requestWillBeSent') {
      const networkRequest = object(params.request)
      const url = str(networkRequest.url)
      const data = str(networkRequest.postData)
      const request = timelineRequest(url, data)
      const page = URL.parse(str(params.documentURL))
      if (networkRequest.method !== 'OPTIONS' && request && page && ['x.com', 'twitter.com'].includes(page.hostname) && /^\/home\/?$/.test(page.pathname)) {
        if (requests.size >= 64) requests.delete(requests.keys().next().value ?? '')
        const latePostData = !data && networkRequest.hasPostData
          ? debuggerApi.sendCommand('Network.getRequestPostData', { requestId: id })
            .then((response: unknown) => {
              const postData = str(object(response).postData)
              return postData ? timelineRequest(url, postData) : undefined
            })
            .catch(() => undefined)
          : undefined
        requests.set(id, { request, latePostData, generation: generation(), sequence: ++sequence })
        latest.set(request.tab, sequence)
        if (!request.input || request.input === topCursor?.(request.tab)) heads.set(request.tab, sequence)
      }
    }
    const record = requests.get(id)
    if (!record) return
    if (method === 'Network.responseReceived') {
      const response = object(params.response)
      record.status = count(response.status)
      // Chromium can evict a completed response while the native page loads
      // media. Retain only this in-flight home page until loadingFinished.
      if (record.status === 200) {
        const initial = debuggerApi.sendCommand('Network.streamResourceContent', { requestId: id })
          .then((result: unknown) => {
            const data = object(result).bufferedData
            return typeof data === 'string' ? data : undefined
          }).catch(() => undefined)
        record.stream = { initial, chunks: [], bytes: 0 }
      }
      for (const [key, value] of Object.entries(object(response.headers))) {
        if (key.toLowerCase() === 'retry-after') record.retryAfter = str(value)
      }
    }
    if (method === 'Network.dataReceived' && record.stream) {
      const chunk = str(params.data)
      record.stream.bytes += chunk.length
      if (record.stream.bytes > 12 * 1024 * 1024) record.stream = undefined
      else if (chunk) record.stream.chunks.push(chunk)
    }
    if (method !== 'Network.loadingFinished' && method !== 'Network.loadingFailed') return
    requests.delete(id)
    if (record.generation !== generation()) return
    const read = async () => {
      const request = record.latePostData ? await record.latePostData : record.request
      if (record.generation !== generation()) return
      const report = (message: string) => {
        if (record.generation === generation()) fault(message, record.request.tab, record.retryAfter, request?.input, record.sequence)
      }
      const limited = () => {
        record.retryAfter ||= '60'
        report('X 暂时限制加载频率，请稍后重试')
      }
      if (record.status === 429) return limited()
      record.retryAfter = undefined
      if (method === 'Network.loadingFailed' || (record.status ?? 0) >= 400) {
        if (!params.canceled) report('X 时间线加载失败，请重试')
        return
      }
      // Missing POST variables must not turn a history request into a fresh head.
      if (!request) return report('无法确认分页位置，已保留当前内容')
      if ((count(params.encodedDataLength) ?? 0) > 8 * 1024 * 1024) return report('X 返回的数据过大，已保留当前内容')
      try {
        let rawPage: unknown
        const stream = record.stream
        if (stream) {
          const first = await stream.initial
          if (first !== undefined && first.length + stream.bytes <= 12 * 1024 * 1024) {
            const bytes = Buffer.concat([first, ...stream.chunks].map(chunk => Buffer.from(chunk, 'base64')))
            try { rawPage = JSON.parse(bytes.toString('utf8')) } catch { /* use completed response */ }
          }
        }
        if (!rawPage) {
          const body = object(await debuggerApi.sendCommand('Network.getResponseBody', { requestId: id }))
          const value = str(body.body)
          if (value.length > 12 * 1024 * 1024) return report('X 返回的数据过大，已保留当前内容')
          rawPage = JSON.parse(body.base64Encoded ? Buffer.from(value, 'base64').toString('utf8') : value)
        }
        if (record.generation !== generation()) return
        if (list(object(rawPage).errors).some(error => Number(object(error).code) === 88)) return limited()
        const page = parseTimelinePage(request, rawPage)
        if (page) receive({ ...page, sequence: record.sequence }, record.generation)
        else report('X 未返回可识别的时间线，已保留当前内容')
      } catch {
        report('暂时无法读取 X 时间线，请重试')
      }
    }
    void read()
  })
  return {
    lastHead: (tab: TimelinePage['tab']) => heads.get(tab) ?? 0,
    lastRequest: (tab: TimelinePage['tab']) => latest.get(tab) ?? 0,
    start(): Promise<boolean> {
      if (ready) return Promise.resolve(true)
      if (enabling) return enabling
      enabling = (async () => {
        try {
          if (!debuggerApi.isAttached()) debuggerApi.attach()
          await debuggerApi.sendCommand('Network.enable', {
            maxTotalBufferSize: 16 * 1024 * 1024, maxResourceBufferSize: 8 * 1024 * 1024, maxPostDataSize: 64 * 1024
          })
          ready = true
          return true
        } catch { return false }
      })().finally(() => { enabling = undefined })
      return enabling
    }
  }
}

// Only X's bookmarks operation carries bookmark ordering. A Home or Likes
// sort_index has different semantics even when the tweet is the same.
export function bookmarkRequest(raw: string) {
  const url = URL.parse(raw)
  return !!url && ['https://x.com', 'https://api.x.com', 'https://twitter.com', 'https://api.twitter.com'].includes(url.origin)
    && /^\/(?:i\/api\/)?graphql\/[^/]+\/(?:BookmarkTimeline|Bookmarks)(?:Query)?$/.test(url.pathname)
}

export function parseBookmarkPage(raw: unknown) {
  const data = object(object(raw).data)
  const root = object(data.bookmark_timeline_v2 ?? data.bookmark_timeline)
  const instructions = object(root.timeline ?? root).instructions
  if (!Array.isArray(instructions)) return
  const rows: { post: TimelinePost; rank: string; savedAt: string }[] = []
  let older = ''
  let end = false
  let recognized = false
  for (const step of instructions.map(object)) {
    if ((step.type ?? step.__typename) === 'TimelineTerminateTimeline' && str(step.direction).toLowerCase() === 'bottom') end = true
    for (const row of (step.entry ? [step.entry] : list(step.entries)).map(object)) {
      const content = object(row.content)
      const key = str(row.entry_id ?? row.entryId)
      if (str(content.cursor_type ?? content.cursorType).toLowerCase() === 'bottom' || key.startsWith('cursor-bottom')) {
        older = str(content.value)
        recognized = true
        continue
      }
      const item = object(content.content ?? content.itemContent)
      const post = readPost(object(item.tweet_results ?? item.tweetResults).result)
      if (!post?.handle || item.promotedMetadata || item.promoted_metadata) continue
      const index = str(row.sort_index ?? row.sortIndex)
      const rank = /^\d{1,22}$/.test(index) ? index.padStart(22, '0') : ''
      // X's current bookmark index packs Unix milliseconds in its high bits.
      // Keep it separate from publishedAt and never label an estimate as exact.
      const ms = rank ? Number(BigInt(rank) >> 20n) : 0
      const savedAt = ms >= Math.max(Date.UTC(2018, 0), Date.parse(post.publishedAt) || 0) &&
        ms <= Date.now() + 60_000 ? new Date(ms).toISOString() : ''
      rows.push({ post, rank, savedAt })
    }
  }
  if (!rows.length && !recognized && !end) return
  return { rows, older: end ? '' : older }
}
