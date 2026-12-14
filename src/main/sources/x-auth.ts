import { app, BrowserWindow, session } from 'electron'
import { readBookmarks } from './x-bookmarks'
import { getDb, upsertItem, storeCover, getSetting, setSetting } from '../db'

/**
 * X（Twitter）登录会话 + 书签导入：
 * - 登录走 Electron 内置窗口（独立持久化分区 persist:capybara-x），会话只保存在本机，
 *   不接触 X 官方付费 API，也不需要用户粘贴任何 Token。
 * - 登录成功后读取原生书签页的分页数据，归一化为 x_bookmark 条目入库。
 * 说明：X 书签没有免费的官方开放接口，此路径依赖页面结构，X 改版时可能需要调整选择器。
 */

export const X_PARTITION = 'persist:capybara-x'
const LOGIN_URL = 'https://x.com/i/flow/login'
const HOME_URL = 'https://x.com/home'
const MAX_ITEMS = 1500
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000

export interface XProgress {
  /** login=等待登录 loading=打开书签页 scroll=滚动抓取 saving=写库 */
  phase: 'login' | 'loading' | 'scroll' | 'saving'
  count: number
}

/** 页面内提取到的单条书签 */
export interface XTweet {
  url: string
  handle: string
  name: string
  text: string
  created_at: string
  cover: string
  video?: string
  rank?: string
  savedAt?: string
}

let xWindow: BrowserWindow | null = null
let busy = false

export function isXBusy(): boolean {
  return busy
}

export function parseXTweet(raw: unknown): XTweet | undefined {
  if (!raw || typeof raw !== 'object') return
  const fields = Object.fromEntries(Object.entries(raw))
  const { url, handle, name, text, created_at, cover } = fields
  if (typeof url !== 'string' || typeof handle !== 'string' ||
      typeof name !== 'string' || typeof text !== 'string' ||
      typeof created_at !== 'string' || typeof cover !== 'string') return
  if (!/^[a-z0-9_]{1,15}$/i.test(handle)) return
  const match = /^https:\/\/x\.com\/([a-z0-9_]+)\/status\/(\d+)$/i.exec(url)
  if (!match || match[1].toLowerCase() !== handle.toLowerCase()) return
  const coverUrl = URL.parse(cover)
  return {
    url, handle, name, text, created_at,
    cover: coverUrl?.origin === 'https://pbs.twimg.com' ? coverUrl.href : ''
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function xSession() {
  return session.fromPartition(X_PARTITION)
}

/** 判断是否已登录：X 在登录成功后写入 auth_token cookie */
async function authToken(): Promise<string> {
  try {
    const list = await xSession().cookies.get({ url: 'https://x.com', name: 'auth_token' })
    return list.find((c) => c.value)?.value ?? ''
  } catch {
    return ''
  }
}

/** 将焦点切回主应用窗口 */
function focusAppWindow(): void {
  try {
    if (process.platform === 'darwin') app.focus({ steal: true })
    else app.focus()
    const main = BrowserWindow.getAllWindows().find((w) => w !== xWindow && !w.isDestroyed() && w.isFocusable())
    if (main) {
      if (main.isMinimized()) main.restore()
      main.show()
      main.focus()
    }
  } catch { /* ignore */ }
}

/** 登录/导入共用的窗口（复用同一会话分区，登录一次后续免登录） */
function ensureWindow(show = false): BrowserWindow {
  if (xWindow && !xWindow.isDestroyed()) {
    if (show && !xWindow.isVisible()) { xWindow.show(); xWindow.focus() }
    return xWindow
  }
  const win = new BrowserWindow({
    width: 1024,
    height: 780,
    minWidth: 720,
    minHeight: 520,
    show,
    title: '登录 X',
    autoHideMenuBar: true,
    webPreferences: {
      partition: X_PARTITION,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  })
  // 去掉 Electron / 应用标识，避免 X 判定为非标准浏览器
  const ua = win.webContents
    .getUserAgent()
    .replace(/\sElectron\/[\d.]+/, '')
    .replace(/\scapybara\/[\d.]+/i, '')
  win.webContents.setUserAgent(ua)
  win.on('closed', () => { xWindow = null })
  xWindow = win
  return win
}

async function load(win: BrowserWindow, url: string): Promise<void> {
  if (win.isDestroyed()) throw new Error('登录窗口已关闭')
  try {
    await win.loadURL(url)
  } catch (e) {
    throw new Error('X 页面加载失败：' + (e as Error).message)
  }
}

/** 轮询 cookie 等待用户完成登录 */
async function waitForLogin(win: BrowserWindow): Promise<void> {
  const deadline = Date.now() + LOGIN_TIMEOUT_MS
  while (Date.now() < deadline) {
    if (win.isDestroyed()) throw new Error('已关闭窗口，登录取消')
    if (await authToken()) return
    await sleep(1000)
  }
  throw new Error('登录超时，请重试')
}

/** 从侧边栏账号按钮读取当前登录账号（读不到返回空串，不阻塞流程） */
async function readHandle(win: BrowserWindow): Promise<string> {
  try {
    const h = await win.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"]')
      const t = el ? el.innerText : ''
      const m = t.match(/@([A-Za-z0-9_]{1,15})/)
      return m ? m[1] : ''
    })()`)
    return typeof h === 'string' ? h : ''
  } catch {
    return ''
  }
}

/** 内部登录流程（不加锁，供 loginX / importXBookmarks 复用） */
async function doLogin(onProgress?: (p: XProgress) => void): Promise<{ handle: string }> {
  if (await authToken()) return { handle: getSetting('x_handle') || '' }
  const win = ensureWindow(true)
  onProgress?.({ phase: 'login', count: 0 })
  await load(win, LOGIN_URL)
  await waitForLogin(win)
  // 登录凭证已拿到：立刻隐藏登录窗并切回 App 主窗口，后台静默读取账号 handle
  if (!win.isDestroyed()) win.hide()
  focusAppWindow()
  try {
    await load(win, HOME_URL)
    await sleep(2500)
    const handle = await readHandle(win)
    if (handle) setSetting('x_handle', handle)
    return { handle }
  } catch {
    return { handle: getSetting('x_handle') || '' }
  }
}

/** 单条/批量书签写库：正文即标题来源，媒体图作为封面 */
export function saveXTweets(items: XTweet[]): number {
  return writeBookmarks(items).added
}

function writeBookmarks(items: XTweet[]) {
  let added = 0
  let updated = 0
  const db = getDb()
  const byPost = db.prepare(`SELECT id,url FROM items WHERE source_type='x_bookmark'
    AND (url = ? OR url LIKE ?) ORDER BY url = ? DESC LIMIT 1`)
  const updateRank = db.prepare(`UPDATE items SET x_bookmark_rank=?, x_bookmarked_at=?
    WHERE id=? AND (x_bookmark_rank IS NOT ? OR x_bookmarked_at IS NOT ?)`)

  for (const t of items) {
    const text = (t.text || '').trim()
    const firstLine = text.split('\n').find((l) => l.trim()) ?? ''
    const title = firstLine.length > 80 ? firstLine.slice(0, 80) + '…' : (firstLine || `@${t.handle} 的推文`)
    const html = text
      ? text.split(/\n+/).map((p) => `<p>${p.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] ?? c))}</p>`).join('')
      : ''
    const postId = t.url.split('/').pop()
    const existing = byPost.get(t.url, '%/status/' + postId, t.url)
    // Preserve local status, board links and item identity after a handle change.
    if (existing && existing.url !== t.url) db.prepare('UPDATE items SET url=? WHERE id=?').run(t.url, existing.id)
    const { id, inserted, changed } = upsertItem({
      source_type: 'x_bookmark',
      source_name: 'Twitter 书签',
      url: t.url,
      title,
      author: t.handle,
      summary: text,
      content_text: text,
      content_html: html,
      cover_url: t.cover || undefined,
      published_at: t.created_at || undefined,
      ...(t.video !== undefined ? { kind: 'video' as const, media_type: 'video' as const, media_url: t.video } : {})
    })
    const rank = t.rank || (inserted ? (BigInt(Date.now()) << 20n).toString().padStart(22, '0') : '')
    const saved = t.savedAt || null
    const ranked = rank && updateRank.run(rank, saved, id, rank, saved).changes
    if (!inserted && (changed || ranked)) updated++
    if (inserted) {
      added++
      // 封面本地化：首轮导入可达上千条，仅前 150 条下载封面，避免长时间占用网络
      if (t.cover && added <= 150) void storeCover(id, t.cover)
    }
  }
  return { added, updated }
}

/** 查询登录状态（供设置页展示，不回传任何凭据） */
export async function xStatus(): Promise<{ loggedIn: boolean; handle: string }> {
  const loggedIn = Boolean(await authToken())
  return { loggedIn, handle: loggedIn ? getSetting('x_handle') || '' : '' }
}

/** 仅登录（不导入数据）：登录成功后关闭登录窗口并自动回到 App */
export async function loginX(onProgress?: (p: XProgress) => void): Promise<{ handle: string }> {
  if (busy) throw new Error('X 登录或导入正在进行中，请稍候')
  busy = true
  try {
    return await doLogin(onProgress)
  } finally {
    if (xWindow && !xWindow.isDestroyed()) xWindow.close()
    focusAppWindow()
    busy = false
  }
}

/** 退出登录：清空该分区的全部会话数据 */
export async function logoutX(): Promise<{ ok: boolean }> {
  if (busy) throw new Error('X 登录或导入正在进行中，请稍候')
  busy = true
  try {
    await xSession().clearStorageData()
  } finally {
    busy = false
  }
  setSetting('x_handle', '')
  if (xWindow && !xWindow.isDestroyed()) xWindow.close()
  return { ok: true }
}

/**
 * 登录（如未登录会弹窗）→ 打开书签页滚动收集 → 入库。
 * 返回 { added, total }；total 为本次收集到的书签条数。
 */
export async function importXBookmarks(
  onProgress?: (p: XProgress) => void,
  opts?: { incremental?: boolean; silent?: boolean }
) {
  if (busy) throw new Error('X 登录或导入正在进行中，请稍候')
  busy = true
  try {
    if (opts?.silent) {
      // 静默增量模式：仅在已登录时运行，不弹窗打扰用户
      if (!(await authToken())) throw new Error('请登录 X 后同步书签')
    } else {
      await doLogin(onProgress)
    }
    // 登录后已在主 App 前台，使用隐藏窗口在后台静默抓取书签，不打断用户
    const win = ensureWindow(false)
    if (win.isVisible()) win.hide()
    if (!opts?.silent) focusAppWindow()
    onProgress?.({ phase: 'loading', count: 0 })
    const seen = new Set<string>()
    let added = 0, updated = 0, videos = 0, knownPages = 0
    let warning = ''
    try {
      await readBookmarks(win.webContents, ({ rows, older }) => {
        const batch: XTweet[] = []
        for (const { post, rank, savedAt } of rows) {
          if (seen.has(post.id) || seen.size >= MAX_ITEMS) continue
          seen.add(post.id)
          const video = post.media.find(m => m.kind === 'video')
          if (video) videos++
          batch.push({
            url: post.url, handle: post.handle, name: post.name, text: post.text,
            created_at: post.publishedAt, rank, savedAt,
            cover: video?.preview || post.media.find(m => m.preview)?.preview || '',
            video: video?.url
          })
        }
        const result = writeBookmarks(batch)
        added += result.added
        updated += result.updated
        knownPages = result.added || result.updated ? 0 : knownPages + 1
        onProgress?.({ phase: 'scroll', count: seen.size })
        if (seen.size >= MAX_ITEMS && older) warning = '已达到本次同步上限'
        return !warning && (!opts?.incremental || knownPages < 2)
      })
    } catch (error) {
      if (!seen.size) throw error
      warning = error instanceof Error ? error.message : '同步中断'
    }
    onProgress?.({ phase: 'saving', count: seen.size })
    return { added, updated, videos, warning, total: seen.size }
  } finally {
    if (xWindow && !xWindow.isDestroyed()) xWindow.close()
    if (!opts?.silent) focusAppWindow()
    busy = false
  }
}
