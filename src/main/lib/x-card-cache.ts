/**
 * X（Twitter）社交卡片本地持久化缓存引擎（v2）：
 * - 调用 X 公开 syndication 接口获取结构化推文详情并持久化到本地 JSON；
 * - 负缓存（failed）：删帖/受限/404 的推文也会被记录，避免每次启动都被当成「未缓存」反复重抓；
 *   失败记录 3 天后自动允许重试（网络瞬时错误 / 429 不记失败）；
 * - 同步进度记录（syncMeta）：记录上次全量同步时间与总量，供前端判断是否需要弹出同步进度；
 * - 应用退出前强制 flush，保证防抖写盘不丢数据。
 */

import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'

export interface XCardMeta {
  tweetId: string
  name: string
  screenName: string
  avatar: string
  verified?: boolean
  text: string
  createdAt?: string
  photos: string[]
  likeCount?: number
  replyCount?: number
  quote?: {
    name: string
    screenName: string
    text: string
    url?: string
  }
  fetchedAt: number
}

interface CacheFileV2 {
  v: 2
  cards: Record<string, XCardMeta>
  /** tweetId -> 最近一次确定性失败的时间戳 */
  failed: Record<string, number>
  syncMeta: { lastSyncAt: number; total: number }
}

const FAILED_RETRY_MS = 3 * 24 * 3600 * 1000

let store: CacheFileV2 | null = null
let saveTimer: NodeJS.Timeout | null = null

function cacheFilePath(): string {
  return path.join(app.getPath('userData'), 'x-cards-cache.json')
}

function ensureLoaded(): CacheFileV2 {
  if (store) return store
  const empty: CacheFileV2 = { v: 2, cards: {}, failed: {}, syncMeta: { lastSyncAt: 0, total: 0 } }
  try {
    const parsed = JSON.parse(fs.readFileSync(cacheFilePath(), 'utf-8'))
    if (parsed && typeof parsed === 'object') {
      if (parsed.v === 2 && parsed.cards) {
        store = {
          v: 2,
          cards: parsed.cards || {},
          failed: parsed.failed || {},
          syncMeta: parsed.syncMeta || { lastSyncAt: 0, total: 0 }
        }
      } else {
        // v1 兼容：整个文件就是 id -> meta 映射
        store = { ...empty, cards: parsed as Record<string, XCardMeta> }
      }
    } else {
      store = empty
    }
  } catch {
    store = empty
  }
  return store
}

function writeNow(): void {
  try {
    const file = cacheFilePath()
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const tmp = file + '.tmp'
    fs.writeFileSync(tmp, JSON.stringify(ensureLoaded()), 'utf-8')
    fs.renameSync(tmp, file) // 原子替换，避免写一半崩溃导致整个缓存损坏
  } catch { /* ignore */ }
}

function schedulePersist(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    writeNow()
  }, 600)
}

/** 应用退出前调用：立即落盘未写入的缓存 */
export function flushXCardCache(): void {
  if (saveTimer) {
    clearTimeout(saveTimer)
    saveTimer = null
    writeNow()
  }
}

/** 从推文 URL 提取纯数字 tweetId */
export function extractTweetIdFromUrl(url: string): string {
  const m = String(url || '').match(/status\/(\d+)/)
  return m ? m[1] : ''
}

/** X Syndication 公开 token 计算（与 react-tweet 同算法） */
function syndicationToken(id: string): string {
  return ((Number(id) / 1e15) * Math.PI).toString(36).replace(/(0+|\.)/g, '')
}

function isFailedFresh(s: CacheFileV2, id: string): boolean {
  const ts = s.failed[id]
  return typeof ts === 'number' && Date.now() - ts < FAILED_RETRY_MS
}

/** 批量读取本地已缓存的推文卡片数据（0 网络开销） */
export function getCachedXCards(tweetIds: string[]): Record<string, XCardMeta> {
  const s = ensureLoaded()
  const out: Record<string, XCardMeta> = {}
  for (const id of tweetIds) {
    if (id && s.cards[id]) out[id] = s.cards[id]
  }
  return out
}

/**
 * 一次性返回缓存全状态：已缓存卡片 + 已确认不可用 id + 仍需同步的 id。
 * 前端据此判断「缓存与总量是否对得上」，对不上才弹出同步进度。
 */
export function getXCacheState(tweetIds: string[]): {
  cards: Record<string, XCardMeta>
  failedIds: string[]
  missingIds: string[]
  syncMeta: { lastSyncAt: number; total: number }
} {
  const s = ensureLoaded()
  const cards: Record<string, XCardMeta> = {}
  const failedIds: string[] = []
  const missingIds: string[] = []
  const seen = new Set<string>()
  for (const raw of tweetIds) {
    const id = String(raw || '')
    if (!/^\d+$/.test(id) || seen.has(id)) continue
    seen.add(id)
    if (s.cards[id]) cards[id] = s.cards[id]
    else if (isFailedFresh(s, id)) failedIds.push(id)
    else missingIds.push(id)
  }
  return { cards, failedIds, missingIds, syncMeta: s.syncMeta }
}

/** 同步完成后写入进度记录 */
export function markXSyncComplete(total: number): void {
  const s = ensureLoaded()
  s.syncMeta = { lastSyncAt: Date.now(), total }
  schedulePersist()
}

type FetchResult = { meta: XCardMeta | null; failed: boolean }

function fetchSyndication(id: string): Promise<Response> {
  const token = syndicationToken(id)
  const url = `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(id)}&lang=zh-cn&token=${encodeURIComponent(token)}`
  return fetch(url, {
    headers: {
      'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      Accept: 'application/json'
    },
    signal: AbortSignal.timeout(10_000)
  })
}

export async function fetchXPublicVideoSources(id: string): Promise<string[]> {
  try {
    const response = await fetchSyndication(id)
    if (!response.ok) return []
    const data = await response.json() as {
      mediaDetails?: Array<{ video_info?: { variants?: Array<{ url?: string; bitrate?: number }> } }>
      video?: { variants?: Array<{ src?: string; url?: string; type?: string }> }
    }
    const fromMedia = (data.mediaDetails || []).flatMap((media) => {
      const variants = media.video_info?.variants || []
      const mp4 = variants.filter((variant) => variant.url?.includes('.mp4')).sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0))
      const url = mp4[0]?.url || variants.find((variant) => variant.url?.includes('.m3u8'))?.url
      return url ? [url] : []
    })
    if (fromMedia.length) return fromMedia
    const variants = (data.video?.variants || []).map((variant) => variant.src || variant.url || '').filter(Boolean)
    const url = variants.find((entry) => entry.includes('.mp4')) || variants.find((entry) => entry.includes('.m3u8'))
    return url ? [url] : []
  } catch {
    return []
  }
}

async function fetchOne(id: string): Promise<FetchResult> {
  try {
    const res = await fetchSyndication(id)
    // 404 / 403 / 410：删帖、受限账号、私密推文 → 确定性失败
    if (res.status === 404 || res.status === 403 || res.status === 410) return { meta: null, failed: true }
    // 429 / 5xx：瞬时错误，不记录失败，下次再试
    if (!res.ok) return { meta: null, failed: false }
    const data = await res.json() as {
      __typename?: string
      text?: string
      created_at?: string
      favorite_count?: number
      conversation_count?: number
      user?: { name?: string; screen_name?: string; profile_image_url_https?: string; is_blue_verified?: boolean; verified?: boolean }
      photos?: Array<{ url?: string }>
      mediaDetails?: Array<{ media_url_https?: string; type?: string }>
      quoted_tweet?: { id_str?: string; text?: string; user?: { name?: string; screen_name?: string } }
    }
    if (data?.__typename === 'TweetTombstone') return { meta: null, failed: true }
    if (!data || (!data.text && !data.user)) return { meta: null, failed: false }

    const photoSet = new Set<string>()
    for (const p of data.photos ?? []) if (p?.url) photoSet.add(p.url)
    for (const m of data.mediaDetails ?? []) if (m?.media_url_https) photoSet.add(m.media_url_https)

    const qt = data.quoted_tweet
    return {
      failed: false,
      meta: {
        tweetId: id,
        name: data.user?.name || '',
        screenName: data.user?.screen_name || '',
        avatar: (data.user?.profile_image_url_https || '').replace('_normal.', '_bigger.'),
        verified: Boolean(data.user?.is_blue_verified || data.user?.verified),
        text: data.text || '',
        createdAt: data.created_at || '',
        photos: Array.from(photoSet).slice(0, 4),
        likeCount: typeof data.favorite_count === 'number' ? data.favorite_count : undefined,
        replyCount: typeof data.conversation_count === 'number' ? data.conversation_count : undefined,
        quote: qt && qt.text
          ? {
              name: qt.user?.name || '',
              screenName: qt.user?.screen_name || '',
              text: qt.text,
              url: qt.id_str && qt.user?.screen_name ? `https://x.com/${qt.user.screen_name}/status/${qt.id_str}` : undefined
            }
          : undefined,
        fetchedAt: Date.now()
      }
    }
  } catch {
    return { meta: null, failed: false }
  }
}

const inFlight = new Map<string, Promise<FetchResult>>()

function fetchAndStore(id: string): Promise<FetchResult> {
  const pending = inFlight.get(id)
  if (pending) return pending

  const s = ensureLoaded()
  const request = fetchOne(id).then((result) => {
    if (result.meta) {
      s.cards[id] = result.meta
      delete s.failed[id]
      schedulePersist()
    } else if (result.failed && !s.cards[id]) {
      s.failed[id] = Date.now()
      schedulePersist()
    }
    return result
  }).finally(() => { inFlight.delete(id) })
  inFlight.set(id, request)
  return request
}

/** 拉取单条推文并写入缓存（强制刷新会跳过缓存） */
export async function fetchAndCacheXCard(tweetId: string, force = false): Promise<XCardMeta | null> {
  const id = String(tweetId || '').trim()
  if (!/^\d+$/.test(id)) return null
  const s = ensureLoaded()
  if (!force) {
    if (s.cards[id]) return s.cards[id]
    if (isFailedFresh(s, id)) return null
  }
  const result = await fetchAndStore(id)
  return result.meta ?? s.cards[id] ?? null
}

/** 批量同步：主进程内 6 路并发，区分已确认失败和可重试的瞬时失败。 */
export async function fetchAndCacheXCardsBatch(tweetIds: string[]): Promise<{
  cards: Record<string, XCardMeta>
  failedIds: string[]
  transientIds: string[]
}> {
  const s = ensureLoaded()
  const ids = Array.from(new Set(tweetIds.map(String).filter((id) => /^\d+$/.test(id))))
  const cards: Record<string, XCardMeta> = {}
  const failedIds: string[] = []
  const transientIds: string[] = []
  let cursor = 0
  const workers = Array.from({ length: Math.min(6, ids.length) }, async () => {
    while (cursor < ids.length) {
      const id = ids[cursor++]
      if (s.cards[id]) {
        cards[id] = s.cards[id]
      } else if (isFailedFresh(s, id)) {
        failedIds.push(id)
      } else {
        const result = await fetchAndStore(id)
        if (result.meta) cards[id] = result.meta
        else if (result.failed) failedIds.push(id)
        else transientIds.push(id)
      }
    }
  })
  await Promise.all(workers)
  return { cards, failedIds, transientIds }
}
