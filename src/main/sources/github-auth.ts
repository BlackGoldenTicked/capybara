import { app, safeStorage } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { getSetting, setSetting } from '../db'

/**
 * GitHub 访问凭证与配置模块（仅支持 Personal Access Token）：
 * - Token 使用 Electron safeStorage 加密存储在 userData 下的 JSON 文件，
 *   历史明文（settings 表 github_token）读取时自动迁移并清除。
 * - 支持 Token 有效性校验与 API 速率额度查询。
 */

export interface GithubRateLimit {
  limit: number
  remaining: number
  reset: number
}

export interface GithubTokenVerifyResult {
  valid: boolean
  login?: string
  name?: string
  avatar_url?: string
  rateLimit?: GithubRateLimit
  error?: string
}

export interface GithubConfig {
  authLogin: string
  hasToken: boolean
  autoSync: boolean
  lastSyncAt: string
  lastSyncCount: number
  lastSyncError: string
  fullSynced: boolean
}

/** 从响应头解析 GitHub 速率限制信息 */
export function parseRateLimit(headers: Headers): GithubRateLimit | undefined {
  const limit = Number(headers.get('x-ratelimit-limit'))
  const remaining = Number(headers.get('x-ratelimit-remaining'))
  const reset = Number(headers.get('x-ratelimit-reset'))
  if (!Number.isFinite(limit) || limit <= 0) return undefined
  return {
    limit,
    remaining: Number.isFinite(remaining) ? remaining : 0,
    reset: Number.isFinite(reset) ? reset : 0
  }
}

/** 加密凭证文件路径 */
function credPath(): string {
  return path.join(app.getPath('userData'), 'github-credentials.json')
}

/** 读取加密文件中的 Token，失败返回 '' */
function readEncrypted(): string {
  try {
    const j = JSON.parse(fs.readFileSync(credPath(), 'utf8')) as { token?: string }
    if (!j.token || !safeStorage.isEncryptionAvailable()) return ''
    return safeStorage.decryptString(Buffer.from(j.token, 'base64'))
  } catch { return '' }
}

/**
 * 读取 GitHub Token：优先加密存储；否则回退 settings 表明文并自动迁移。
 */
export function getGithubToken(): string {
  const enc = readEncrypted()
  if (enc) return enc
  const legacy = getSetting('github_token') || ''
  if (legacy) {
    setGithubToken(legacy)
    return legacy
  }
  return ''
}

/** 写入 Token（空串 = 清除）。safeStorage 不可用时降级存 settings 表。 */
export function setGithubToken(token: string): void {
  const value = token.trim()
  if (!value) {
    try { fs.rmSync(credPath(), { force: true }) } catch { /* ignore */ }
    setSetting('github_token', '')
    setSetting('github_auth_login', '')
    return
  }
  if (safeStorage.isEncryptionAvailable()) {
    const enc = safeStorage.encryptString(value).toString('base64')
    fs.mkdirSync(path.dirname(credPath()), { recursive: true })
    fs.writeFileSync(credPath(), JSON.stringify({ token: enc }), { mode: 0o600 })
    setSetting('github_token', '') // 清掉历史明文
  } else {
    setSetting('github_token', value)
  }
}

/** 是否已配置 Token（供设置页展示状态，不回传明文） */
export function hasGithubToken(): boolean {
  return Boolean(getGithubToken())
}

/** 读取 GitHub 模块完整配置快照 */
export function getGithubConfig(): GithubConfig {
  const authLogin = (getSetting('github_auth_login') || '').trim()
  const autoSyncRaw = getSetting('github_auto_sync')
  return {
    authLogin,
    hasToken: hasGithubToken(),
    // 默认开启启动自动同步（仅显式设为 '0' 时关闭）
    autoSync: autoSyncRaw !== '0',
    lastSyncAt: getSetting('github_last_sync_at') || '',
    lastSyncCount: Number(getSetting('github_last_sync_count') || '0') || 0,
    lastSyncError: getSetting('github_last_sync_error') || '',
    fullSynced: getSetting('github_stars_full_synced') === '1'
  }
}

/** 更新 GitHub 同步配置 */
export function saveGithubConfig(patch: { autoSync?: boolean }): GithubConfig {
  if (patch.autoSync !== undefined) {
    setSetting('github_auto_sync', patch.autoSync ? '1' : '0')
  }
  return getGithubConfig()
}

/**
 * 校验 GitHub Token 有效性，返回登录用户名与 API 速率额度。
 * 未传 token 时校验已保存的 Token。
 */
export async function verifyGithubToken(token?: string): Promise<GithubTokenVerifyResult> {
  const tk = (token !== undefined ? token : getGithubToken()).trim()
  if (!tk) return { valid: false, error: '未配置访问凭证（Token）' }
  try {
    const res = await fetch('https://api.github.com/user', {
      headers: {
        Authorization: `Bearer ${tk}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'Capybara',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      signal: AbortSignal.timeout(15_000)
    })
    const rateLimit = parseRateLimit(res.headers)
    if (res.status === 401) return { valid: false, rateLimit, error: 'Token 无效或已过期（401）' }
    if (res.status === 403) return { valid: false, rateLimit, error: 'Token 权限不足或已触发速率限制（403）' }
    if (!res.ok) return { valid: false, rateLimit, error: `GitHub API 响应错误（${res.status}）` }
    const user = await res.json() as { login?: string; name?: string; avatar_url?: string }
    if (!user.login) return { valid: false, rateLimit, error: '未能解析 GitHub 账号信息' }
    return {
      valid: true,
      login: user.login,
      name: user.name || '',
      avatar_url: user.avatar_url || '',
      rateLimit
    }
  } catch (e) {
    return { valid: false, error: (e as Error).message || '网络请求失败' }
  }
}
