import { upsertItem, markFeedFetched, getSetting, setSetting, storeCover } from '../db'
import { getGithubToken, parseRateLimit, type GithubRateLimit } from './github-auth'
import type { Feed } from '../db'

/** GitHub starred API 单条返回（star+json preview 时 repo 包装 + starred_at） */
interface StarEntry {
  starred_at?: string
  repo?: RawRepo
}

interface RawRepo {
  html_url?: string
  full_name?: string
  description?: string | null
  owner?: { login?: string; avatar_url?: string }
  pushed_at?: string
  created_at?: string
  language?: string | null
  stargazers_count?: number
  forks_count?: number
  topics?: string[]
  homepage?: string | null
  archived?: boolean
}

export type GithubSyncMode = 'incremental' | 'full'

export interface GithubSyncProgress {
  fetched: number
  added: number
  page: number
  mode: GithubSyncMode
}

export interface GithubSyncResult {
  added: number
  updated: number
  total: number
  mode: GithubSyncMode
  rateLimit?: GithubRateLimit
}

/** 统一的 GitHub API 请求头 */
export function githubHeaders(token: string, accept = 'application/vnd.github.star+json'): Record<string, string> {
  const h: Record<string, string> = {
    Accept: accept,
    'User-Agent': 'Capybara',
    'X-GitHub-Api-Version': '2022-11-28'
  }
  if (token) h.Authorization = `Bearer ${token}`
  return h
}

/** 用 Link header 权威判断是否还有下一页（末页响应不携带 rel="next"） */
export function hasNextPage(link: string | null): boolean {
  return Boolean(link?.split(',').some((part) => /rel="next"/.test(part)))
}

/** 数字紧凑化：1234 → 1.2k */
function fmtCount(n: number): string {
  if (n >= 1000) return (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k'
  return String(n)
}

/** 把仓库元数据（语言/star 数/fork 数/topics/归档）拼进摘要，卡片即可展示 */
export function formatRepoSummary(r: RawRepo): string {
  const parts: string[] = []
  if (r.archived) parts.push('📦 已归档')
  if (r.language) parts.push(r.language)
  if (r.stargazers_count) parts.push(`★ ${fmtCount(r.stargazers_count)}`)
  if (r.forks_count) parts.push(`fork ${fmtCount(r.forks_count)}`)
  const topics = (r.topics ?? []).slice(0, 6).map((t) => `#${t}`).join(' ')
  const meta = [parts.join(' · '), topics].filter(Boolean).join(' · ')
  const desc = (r.description ?? '').trim()
  return meta && desc ? `${meta}\n${desc}` : (meta || desc)
}

/** star 条目归一化：兼容 star+json（repo 包装）与普通 JSON（直接是 repo）两种返回 */
function normalizeEntry(entry: StarEntry): { repo: RawRepo; starredAt?: string } | null {
  const r = entry.repo ?? (entry as unknown as RawRepo)
  if (!r || !r.html_url) return null
  return { repo: r, starredAt: entry.starred_at }
}

/** 构造友好的 GitHub HTTP 错误提示 */
function formatGithubHttpError(res: Response): string {
  const rl = parseRateLimit(res.headers)
  const retryAfter = res.headers.get('retry-after')
  if (res.status === 401) {
    return 'GitHub 访问凭证无效或已过期（401），请在「设置 → GitHub Star」更新 Token'
  }
  if (res.status === 403 || res.status === 429) {
    if (rl && rl.remaining === 0) {
      const waitMin = rl.reset ? Math.max(1, Math.ceil((rl.reset * 1000 - Date.now()) / 60_000)) : 0
      const waitHint = waitMin ? `，约 ${waitMin} 分钟后重置` : ''
      return `GitHub API 速率超限（${rl.limit} 次/小时${waitHint}）`
    }
    if (retryAfter) {
      return `GitHub API 触发防滥用限流，请等待 ${retryAfter} 秒后重试`
    }
    return `GitHub API 访问被拒绝（${res.status}），请检查 Token 权限或稍后重试`
  }
  return `GitHub API 错误（${res.status}）`
}

/**
 * 单条 star 写库。
 * 注意：不传 content_html，由 upsertItem 保留已缓存的 README 正文，避免同步时冲掉 README。
 */
function writeStar(entry: { repo: RawRepo; starredAt?: string }): { inserted: boolean; changed: boolean } {
  const r = entry.repo
  const { id, changed, inserted } = upsertItem({
    source_type: 'github',
    source_name: 'GitHub ★',
    url: r.html_url!,
    title: r.full_name ?? r.html_url!,
    author: r.owner?.login ?? '',
    summary: formatRepoSummary(r),
    content_text: r.description ?? '',
    cover_url: r.owner?.avatar_url ?? '',
    published_at: entry.starredAt || r.pushed_at || r.created_at || new Date().toISOString()
  })
  if ((inserted || changed) && r.owner?.avatar_url) void storeCover(id, r.owner.avatar_url)
  return { inserted, changed }
}

/** 并发防重入锁：同一时刻只允许一个 GitHub Star 同步任务在跑 */
let activeSync: Promise<GithubSyncResult> | null = null

export function isGithubSyncing(): boolean {
  return activeSync !== null
}

/**
 * 统一的 GitHub Star 同步入口（仅使用访问凭证 Token，调用 `/user/starred`）：
 * - 增量同步策略：按 `sort=created&direction=desc` 从新到旧分页；
 *   仅当历史已完成过全量同步且本页无任何新入库条目（`insertedInPage === 0`）时提前终止；
 *   若首次同步曾中断或用户显式请求 `full` 模式，则完整拉完所有页并记录 `github_stars_full_synced = '1'`。
 */
export async function syncGithubStars(options?: {
  mode?: GithubSyncMode
  onProgress?: (p: GithubSyncProgress) => void
}): Promise<GithubSyncResult> {
  if (activeSync) return activeSync

  const run = async (): Promise<GithubSyncResult> => {
    const token = getGithubToken()
    if (!token) {
      throw new Error('未配置 GitHub 访问凭证（Token），请先在「设置 → GitHub Star」配置')
    }

    const hasFullSynced = getSetting('github_stars_full_synced') === '1'
    const mode: GithubSyncMode = options?.mode === 'full' || !hasFullSynced ? 'full' : 'incremental'

    let page = 1
    let added = 0
    let updated = 0
    let lastRateLimit: GithubRateLimit | undefined
    const seen = new Set<string>()
    let reachedEnd = false

    try {
      while (true) {
        const endpoint = `https://api.github.com/user/starred?per_page=100&page=${page}&sort=created&direction=desc`
        const res = await fetch(endpoint, {
          headers: githubHeaders(token),
          signal: AbortSignal.timeout(60_000)
        })
        lastRateLimit = parseRateLimit(res.headers) ?? lastRateLimit

        if (!res.ok) {
          throw new Error(formatGithubHttpError(res))
        }

        const data = await res.json() as StarEntry[]
        if (!data.length) {
          reachedEnd = true
          break
        }

        let insertedInPage = 0
        for (const raw of data) {
          const entry = normalizeEntry(raw)
          if (!entry || !entry.repo.html_url) continue
          if (seen.has(entry.repo.html_url)) continue
          seen.add(entry.repo.html_url)
          const { inserted, changed } = writeStar(entry)
          if (inserted) {
            added++
            insertedInPage++
          } else if (changed) {
            updated++
          }
        }

        options?.onProgress?.({ fetched: seen.size, added, page, mode })

        if (mode === 'incremental' && insertedInPage === 0) {
          break
        }

        if (!hasNextPage(res.headers.get('link'))) {
          reachedEnd = true
          break
        }

        await new Promise((r) => setTimeout(r, 400))
        page++
      }

      if (mode === 'full' && reachedEnd) {
        setSetting('github_stars_full_synced', '1')
      }
      setSetting('github_last_sync_at', new Date().toISOString())
      setSetting('github_last_sync_count', String(seen.size))
      setSetting('github_last_sync_error', '')

      return { added, updated, total: seen.size, mode, rateLimit: lastRateLimit }
    } catch (err) {
      const msg = (err as Error).message || 'GitHub Star 同步失败'
      setSetting('github_last_sync_error', msg)
      throw err
    }
  }

  activeSync = run().finally(() => { activeSync = null })
  return activeSync
}

/** 调度器兼容入口：统一委托给 syncGithubStars（增量模式） */
export async function fetchGithubStars(feed: Feed): Promise<number> {
  try {
    const r = await syncGithubStars({ mode: 'incremental' })
    markFeedFetched(feed.id, false)
    return r.added
  } catch (err) {
    markFeedFetched(feed.id, true, (err as Error).message)
    throw err
  }
}
