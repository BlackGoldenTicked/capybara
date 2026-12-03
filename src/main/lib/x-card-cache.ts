/**
 * X（Twitter）社交卡片本地持久化缓存引擎：
 * - 类似 react-tweet 方案，调用 X 公开 syndication 接口获取结构化推文详情
 *   （头像、昵称、完整正文、高清多图、互动数、引用推文），并持久化缓存到本地 JSON 文件。
 * - 二次打开大画布时 100% 命中本地磁盘缓存，0 网络延迟瞬间渲染。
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

let cacheMap: Record<string, XCardMeta> | null = null
let saveTimer: NodeJS.Timeout | null = null

function cacheFilePath(): string {
  return path.join(app.getPath('userData'), 'x-cards-cache.json')
}

function ensureLoaded(): Record<string, XCardMeta> {
  if (cacheMap) return cacheMap
  try {
    const raw = fs.readFileSync(cacheFilePath(), 'utf-8')
    const parsed = JSON.parse(raw)
    cacheMap = parsed && typeof parsed === 'object' ? (parsed as Record<string, XCardMeta>) : {}
  } catch {
    cacheMap = {}
  }
  return cacheMap
}

function schedulePersist(): void {
  if (saveTimer) return
  saveTimer = setTimeout(() => {
    saveTimer = null
    try {
      const file = cacheFilePath()
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, JSON.stringify(ensureLoaded()), 'utf-8')
    } catch { /* ignore */ }
  }, 400)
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

/** 批量读取本地已缓存的推文卡片数据（0 网络开销，毫秒级返回） */
export function getCachedXCards(tweetIds: string[]): Record<string, XCardMeta> {
  const store = ensureLoaded()
  const out: Record<string, XCardMeta> = {}
  for (const id of tweetIds) {
    if (id && store[id]) out[id] = store[id]
  }
  return out
}

/** 拉取单条推文结构化详情并写入本地缓存（命中缓存直接返回，除非 force = true） */
export async function fetchAndCacheXCard(tweetId: string, force = false): Promise<XCardMeta | null> {
  const id = String(tweetId || '').trim()
  if (!/^\d+$/.test(id)) return null
  const store = ensureLoaded()
  if (!force && store[id]) return store[id]

  try {
    const token = syndicationToken(id)
    const url = `https://cdn.syndication.twimg.com/tweet-result?id=${encodeURIComponent(id)}&lang=zh-cn&token=${encodeURIComponent(token)}`
    const res = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(10_000)
    })
    if (!res.ok) return store[id] ?? null
    const data = await res.json() as {
      text?: string
      created_at?: string
      favorite_count?: number
      conversation_count?: number
      user?: { name?: string; screen_name?: string; profile_image_url_https?: string; is_blue_verified?: boolean; verified?: boolean }
      photos?: Array<{ url?: string }>
      mediaDetails?: Array<{ media_url_https?: string; type?: string }>
      quoted_tweet?: {
        id_str?: string
        text?: string
        user?: { name?: string; screen_name?: string }
      }
    }
    if (!data || (!data.text && !data.user)) return store[id] ?? null

    const photoSet = new Set<string>()
    for (const p of data.photos ?? []) {
      if (p?.url) photoSet.add(p.url)
    }
    for (const m of data.mediaDetails ?? []) {
      if (m?.media_url_https) photoSet.add(m.media_url_https)
    }

    const qt = data.quoted_tweet
    const meta: XCardMeta = {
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

    store[id] = meta
    schedulePersist()
    return meta
  } catch {
    return store[id] ?? null
  }
}
