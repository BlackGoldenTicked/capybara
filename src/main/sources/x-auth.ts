import { app, BrowserWindow, session } from 'electron'
import { upsertItem, storeCover, getSetting, setSetting } from '../db'

/**
 * X（Twitter）登录会话 + 书签导入：
 * - 登录走 Electron 内置窗口（独立持久化分区 persist:capybara-x），会话只保存在本机，
 *   不接触 X 官方付费 API，也不需要用户粘贴任何 Token。
 * - 登录成功后从书签页滚动收集推文（DOM 提取），归一化为 x_bookmark 条目入库。
 * 说明：X 书签没有免费的官方开放接口，此路径依赖页面结构，X 改版时可能需要调整选择器。
 */

const PARTITION = 'persist:capybara-x'
const LOGIN_URL = 'https://x.com/i/flow/login'
const HOME_URL = 'https://x.com/home'
const BOOKMARKS_URL = 'https://x.com/i/bookmarks'
/** 导入上限：滚动轮次 / 条目数 / 连续无新增轮次 */
const MAX_ROUNDS = 80
const MAX_ITEMS = 1500
const IDLE_ROUNDS = 4
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000

export interface XProgress {
  /** login=等待登录 loading=打开书签页 scroll=滚动抓取 saving=写库 */
  phase: 'login' | 'loading' | 'scroll' | 'saving'
  count: number
}

/** 页面内提取到的单条书签 */
interface XTweet {
  url: string
  handle: string
  name: string
  text: string
  created_at: string
  cover: string
}

let xWindow: BrowserWindow | null = null
let busy = false

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))

function xSession() {
  return session.fromPartition(PARTITION)
}

/** 判断是否已登录：X 在登录成功后写入 auth_token cookie */
async function authToken(): Promise<string> {
  try {
    const list = await xSession().cookies.get({ name: 'auth_token' })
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
    const main = BrowserWindow.getAllWindows().find((w) => w !== xWindow && !w.isDestroyed())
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
      partition: PARTITION,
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

/** 页面内提取当前已渲染的推文（虚拟列表，因此每轮滚动后重复提取并去重） */
const EXTRACT_JS = `(() => {
  const out = []
  const seen = new Set()
  document.querySelectorAll('article[data-testid="tweet"]').forEach((a) => {
    // 以 <time> 所在的链接为准：即本条书签自身的推文，避免取到引用/转推里的链接
    const timeEl = a.querySelector('time')
    const link = (timeEl && timeEl.closest('a')) || a.querySelector('a[href*="/status/"]')
    if (!link) return
    const m = (link.getAttribute('href') || '').match(/^\\/([A-Za-z0-9_]+)\\/status\\/(\\d+)/)
    if (!m) return
    const url = 'https://x.com/' + m[1] + '/status/' + m[2]
    if (seen.has(url)) return
    seen.add(url)
    const textEl = a.querySelector('[data-testid="tweetText"]')
    const nameEl = a.querySelector('[data-testid="User-Name"]')
    const imgEl = a.querySelector('img[src*="pbs.twimg.com/media"]')
      || a.querySelector('img[src*="pbs.twimg.com/ext_tw_video_thumb"]')
      || a.querySelector('img[src*="pbs.twimg.com/amplify_video_thumb"]')
    out.push({
      url,
      handle: m[1],
      name: nameEl ? (nameEl.innerText || '').split('\\n')[0] : '',
      text: textEl ? (textEl.innerText || '') : '',
      created_at: timeEl ? (timeEl.getAttribute('datetime') || '') : '',
      cover: imgEl ? (imgEl.getAttribute('src') || '') : ''
    })
  })
  return out
})()`

async function extract(win: BrowserWindow): Promise<XTweet[]> {
  try {
    const list = await win.webContents.executeJavaScript(EXTRACT_JS)
    return Array.isArray(list) ? (list as XTweet[]) : []
  } catch {
    return []
  }
}

/** 书签为空时 X 展示的空状态文案（命中即视为「没有书签」而非加载失败） */
const EMPTY_JS = `(() => {
  const t = document.body.innerText || ''
  return /Save posts for later|还没有任何书签|尚无书签/.test(t)
})()`

/** 等待书签页首屏渲染出推文（最多 25 秒） */
async function waitForTweets(win: BrowserWindow): Promise<void> {
  const deadline = Date.now() + 25_000
  while (Date.now() < deadline) {
    if (win.isDestroyed()) throw new Error('登录窗口已关闭')
    const list = await extract(win)
    if (list.length > 0) return
    // 空书签：直接结束，不算失败
    try {
      if (await win.webContents.executeJavaScript(EMPTY_JS)) return
    } catch { /* 页面切换期间忽略 */ }
    // 未登录时 X 会跳回首页/登录页，提示用户重新登录
    const url = win.webContents.getURL()
    if (/\/i\/flow\/login|\/login/.test(url)) throw new Error('X 登录状态已失效，请重新登录')
    await sleep(800)
  }
  throw new Error('书签页未加载出内容，请稍后重试')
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

/** 单条书签写库：正文即标题来源，媒体图作为封面 */
function saveTweets(items: XTweet[]): number {
  let added = 0
  for (const t of items) {    const text = (t.text || '').trim()
    const firstLine = text.split('\n').find((l) => l.trim()) ?? ''
    const title = firstLine.length > 80 ? firstLine.slice(0, 80) + '…' : (firstLine || `@${t.handle} 的推文`)
    const html = text
      ? text.split(/\n+/).map((p) => `<p>${p.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] ?? c))}</p>`).join('')
      : ''
    const { id, changed } = upsertItem({
      source_type: 'x_bookmark',
      source_name: 'Twitter 书签',
      url: t.url,
      title,
      author: t.handle,
      summary: text,
      content_text: text,
      content_html: html,
      cover_url: t.cover || '',
      published_at: t.created_at || new Date().toISOString()
    })
    if (changed) {
      added++
      // 封面本地化：首轮导入可达上千条，仅前 150 条下载封面，避免长时间占用网络
      if (t.cover && added <= 150) void storeCover(id, t.cover)
    }
  }
  return added
}

/** 查询登录状态（供设置页展示，不回传任何凭据） */
export async function xStatus(): Promise<{ loggedIn: boolean; handle: string }> {
  return { loggedIn: Boolean(await authToken()), handle: getSetting('x_handle') || '' }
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
  try {
    await xSession().clearStorageData()
  } catch { /* 清理失败不阻塞 */ }
  setSetting('x_handle', '')
  if (xWindow && !xWindow.isDestroyed()) xWindow.close()
  return { ok: true }
}

/**
 * 登录（如未登录会弹窗）→ 打开书签页滚动收集 → 入库。
 * 返回 { added, total }；total 为本次收集到的书签条数。
 */
export async function importXBookmarks(
  onProgress?: (p: XProgress) => void
): Promise<{ added: number; total: number }> {
  if (busy) throw new Error('X 登录或导入正在进行中，请稍候')
  busy = true
  try {
    await doLogin(onProgress)
    // 登录后已在主 App 前台，使用隐藏窗口在后台静默抓取书签，不打断用户
    const win = ensureWindow(false)
    if (win.isVisible()) win.hide()
    focusAppWindow()
    onProgress?.({ phase: 'loading', count: 0 })
    await load(win, BOOKMARKS_URL)
    await waitForTweets(win)

    const collected = new Map<string, XTweet>()
    let idle = 0
    for (let round = 0; round < MAX_ROUNDS && collected.size < MAX_ITEMS && idle < IDLE_ROUNDS; round++) {
      if (win.isDestroyed()) throw new Error('窗口已关闭，导入中止')
      const batch = await extract(win)
      const before = collected.size
      for (const t of batch) if (t?.url && !collected.has(t.url)) collected.set(t.url, t)
      idle = collected.size > before ? 0 : idle + 1
      onProgress?.({ phase: 'scroll', count: collected.size })
      try {
        await win.webContents.executeJavaScript('window.scrollBy(0, Math.round(window.innerHeight * 1.5)); true')
      } catch { /* 页面切换期间滚动失败忽略 */ }
      await sleep(900)
    }

    onProgress?.({ phase: 'saving', count: collected.size })
    const added = saveTweets([...collected.values()])
    return { added, total: collected.size }
  } finally {
    if (xWindow && !xWindow.isDestroyed()) xWindow.close()
    focusAppWindow()
    busy = false
  }
}
