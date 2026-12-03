import { app, safeStorage } from 'electron'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { getSetting, setSetting } from '../db'

/**
 * GitHub 访问凭证与配置模块（仅支持 Personal Access Token）：
 * - Token 使用本地 AES-256-GCM（0o600 仅当前用户可读密钥文件）加密存储在 userData 下，
 *   避免开发/自签名构建每次重装都触发 macOS 钥匙串（Keychain）弹窗要求输入系统密码。
 * - 历史使用 Electron safeStorage（v1）或明文（settings 表）存储的 Token，
 *   在首次读取时自动无感迁移至 v2 本地加密格式，之后永不再访问系统钥匙串。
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
function credPath(userDataDir?: string): string {
  return path.join(userDataDir || app.getPath('userData'), 'github-credentials.json')
}

/** 本地 AES-256-GCM 密钥路径（0o600 仅当前用户可读） */
function localKeyPath(): string {
  return path.join(app.getPath('userData'), '.cred-key')
}

let cachedToken: string | null = null

/** 获取或生成 32 字节本地加密密钥 */
function getOrCreateLocalKey(): Buffer {
  const kp = localKeyPath()
  try {
    const raw = fs.readFileSync(kp)
    if (raw.length === 32) return raw
  } catch { /* 不存在则创建 */ }
  const key = crypto.randomBytes(32)
  fs.mkdirSync(path.dirname(kp), { recursive: true })
  fs.writeFileSync(kp, key, { mode: 0o600 })
  return key
}

interface LocalCredV2 {
  v: 2
  iv: string
  tag: string
  data: string
}

function encryptLocal(plain: string): LocalCredV2 {
  const key = getOrCreateLocalKey()
  const iv = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv)
  const encrypted = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  const tag = cipher.getAuthTag()
  return {
    v: 2,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: encrypted.toString('base64')
  }
}

function decryptLocal(j: LocalCredV2): string {
  const key = getOrCreateLocalKey()
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(j.iv, 'base64'))
  decipher.setAuthTag(Buffer.from(j.tag, 'base64'))
  const plain = Buffer.concat([decipher.update(Buffer.from(j.data, 'base64')), decipher.final()])
  return plain.toString('utf8')
}

/**
 * 启动早期同步检测：是否仍存在需要从旧版 safeStorage（系统钥匙串）一次性迁移的凭证。
 * 若返回 false，主进程可安全启用 use-mock-keychain，彻底消除启动时的系统密码弹窗。
 */
export function hasLegacySafeStorageCred(userDataDir?: string): boolean {
  try {
    const p = credPath(userDataDir)
    if (!fs.existsSync(p)) return false
    const j = JSON.parse(fs.readFileSync(p, 'utf8')) as { v?: number; token?: string }
    return j.v !== 2 && Boolean(j.token)
  } catch {
    return false
  }
}

/** 读取加密文件中的 Token，失败返回 '' */
function readEncrypted(): string {
  if (cachedToken !== null) return cachedToken
  try {
    const j = JSON.parse(fs.readFileSync(credPath(), 'utf8')) as Partial<LocalCredV2> & { token?: string }
    if (j.v === 2 && j.iv && j.tag && j.data) {
      const plain = decryptLocal(j as LocalCredV2)
      cachedToken = plain
      return plain
    }
    // 历史 v1（safeStorage）格式：读取一次后立刻自动迁移为 v2 本地加密，后续不再访问钥匙串
    if (j.token && safeStorage.isEncryptionAvailable()) {
      const plain = safeStorage.decryptString(Buffer.from(j.token, 'base64'))
      if (plain) {
        setGithubToken(plain)
        return plain
      }
    }
  } catch { /* ignore */ }
  return ''
}

/**
 * 读取 GitHub Token：优先本地加密存储；否则回退 settings 表明文并自动迁移。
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

/** 写入 Token（空串 = 清除），使用本地 AES-256-GCM 加密存储（不弹窗）。 */
export function setGithubToken(token: string): void {
  const value = token.trim()
  if (!value) {
    cachedToken = ''
    try { fs.rmSync(credPath(), { force: true }) } catch { /* ignore */ }
    setSetting('github_token', '')
    setSetting('github_auth_login', '')
    return
  }
  try {
    const payload = encryptLocal(value)
    fs.mkdirSync(path.dirname(credPath()), { recursive: true })
    fs.writeFileSync(credPath(), JSON.stringify(payload), { mode: 0o600 })
    cachedToken = value
    setSetting('github_token', '') // 清掉历史明文
  } catch {
    cachedToken = value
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
