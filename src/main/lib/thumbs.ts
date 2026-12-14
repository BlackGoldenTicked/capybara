import { BrowserWindow, net } from 'electron'
import path from 'node:path'
import fs from 'node:fs/promises'
import { getDb, getSetting, setSetting } from '../db'
import { cached, directory, failurePath, cacheReader, record, saveThumb } from './thumbnail-cache'
export { cachedThumbs } from './thumbnail-cache'
import type { ThumbStatus } from '../../shared/bookmark-thumbs'

const THUMB_W = 640
const LOAD_TIMEOUT = 20_000
const SETTLE_MS = 1500
const RETRY_DELAYS = [30 * 60_000, 6 * 3600_000, 24 * 3600_000, 7 * 24 * 3600_000]
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
function supported(raw: string) {
  const url = URL.parse(raw)
  return !!url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
}

interface Retry { attempts: number; after: number }
async function readRetry(url: string): Promise<Retry | null> {
  try {
    const data = JSON.parse(await fs.readFile(failurePath(url), 'utf8'))
    if (Number.isSafeInteger(data.attempts) && data.attempts > 0 && Number.isFinite(data.after)) return data
  } catch { /* Missing or empty legacy failure markers are eligible for another try. */ }
  return null
}

let win: BrowserWindow | null = null
function releaseWindow() {
  if (win && !win.isDestroyed()) win.destroy()
  win = null
}

const challengeResponses = new Set<number>()
function previewWindow(interactive: boolean) {
  const window = new BrowserWindow({
    show: interactive, focusable: interactive, skipTaskbar: !interactive, width: 1280, height: 1024,
    webPreferences: {
      partition: 'bookmark-capture', sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, disableDialogs: true, disableHtmlFullscreenWindowResize: true
    }
  })
  const wc = window.webContents
  wc.setAudioMuted(true)
  wc.on('login', (event, _details, _auth, callback) => { event.preventDefault(); callback() })
  wc.on('will-prevent-unload', event => event.preventDefault())
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  const session = wc.session
  session.setPermissionRequestHandler((_wc, _permission, callback) => callback(false))
  session.setPermissionCheckHandler(() => false)
  if (!session.listenerCount('will-download')) session.on('will-download', event => event.preventDefault())
  session.webRequest.onBeforeRequest((details, callback) => {
    callback({ cancel: details.resourceType === 'media' ||
      (details.resourceType === 'mainFrame' && !supported(details.url)) })
  })
  session.webRequest.onResponseStarted(details => {
    if (details.resourceType !== 'mainFrame' || !details.webContentsId) return
    const headers = Object.entries(details.responseHeaders ?? {})
    const challenge = headers.some(([name, values]) => name.toLowerCase() === 'cf-mitigated' && values.includes('challenge'))
    if (challenge) challengeResponses.add(details.webContentsId)
    else challengeResponses.delete(details.webContentsId)
  })
  const id = wc.id
  wc.once('destroyed', () => challengeResponses.delete(id))
  wc.on('will-navigate', (event, url) => { if (!supported(url)) event.preventDefault() })
  return window
}

class VerificationRequired extends Error {}

async function snapshot(wc: Electron.WebContents, status: number) {
  if (wc.isLoadingMainFrame()) throw new Error('Unstable page')
  const page = wc.getURL()
  const challenge = challengeResponses.has(wc.id) || await wc.executeJavaScript(`(() => {
    const title = document.title.trim()
    const body = (document.body?.innerText || '').slice(0, 1500)
    return !!document.querySelector('#challenge-running, #challenge-stage, #cf-challenge-running, #challenge-form[action*="__cf_chl"], #cf-wrapper #cf-error-details') ||
      /^(just a moment|checking your browser|attention required!.*cloudflare|请稍候|正在验证您是否是真人)/i.test(title) ||
      (/cloudflare|ray id/i.test(body) && /verify you are human|checking if the site connection is secure|verifying you are human|验证您是否是真人|正在检查您的浏览器/i.test(body))
  })()`)
  if (challenge) throw new VerificationRequired()
  if (status >= 400 || !supported(page)) throw new Error('Page unavailable')
  const image = await wc.capturePage()
  if (image.isEmpty() || wc.isLoadingMainFrame() || wc.getURL() !== page) throw new Error('Empty or unstable capture')
  const sample = image.resize({ width: 64 }).toBitmap()
  if (!sample.some((value, i) => Math.abs(value - sample[i % 4]) > 8)) throw new Error('Blank capture')
  return image.resize({ width: THUMB_W }).toJPEG(82)
}

async function capture(url: string) {
  if (!win || win.isDestroyed()) win = previewWindow(false)
  const wc = win.webContents
  let timeout: ReturnType<typeof setTimeout> | undefined
  // A stalled navigation or compositor may never complete, even after destruction.
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => reject(new Error('Capture timed out')), LOAD_TIMEOUT)
  })
  try {
    return await Promise.race([renderPage(wc, url), deadline])
  } finally {
    clearTimeout(timeout)
  }
}

async function renderPage(wc: Electron.WebContents, url: string) {
  let status = 0
  const onNavigate = (_e: Electron.Event, _url: string, code: number) => { status = code }
  wc.on('did-navigate', onNavigate)
  try {
    await wc.loadURL(url)
    wc.navigationHistory.clear()
    await sleep(SETTLE_MS)
    return await snapshot(wc, status)
  } finally {
    if (!wc.isDestroyed()) wc.off('did-navigate', onNavigate)
  }
}

// One worker owns all jobs. Renderer navigation only changes priority.
const waiting = new Set<string>()
const manual = new Set<string>()
const verification = new Set<string>()
let checking = false
let verifying: { url: string; window: BrowserWindow } | null = null
const deferred = new Map<string, Retry>()
let visible: string[] = []
let active: string | null = null
let paused = false
let offline = false
let stopped = true
let timer: ReturnType<typeof setTimeout> | undefined
let scanTimer: ReturnType<typeof setTimeout> | undefined
let notify: (status: ThumbStatus) => void
let ready: (result: { url: string; rel: string | null }) => void
let revision = 0

export function thumbStatus(): ThumbStatus {
  return { checking, verification: [...verification], pending: waiting.size + Number(!!active), deferred: deferred.size, current: active, paused, offline }
}

export function startThumbs(onStatus: typeof notify, onReady: typeof ready) {
  notify = onStatus
  ready = onReady
  stopped = false
  paused = getSetting('bookmark_thumbs_paused') === '1'
  scheduleThumbScan(1500)
}

export function stopThumbs() {
  stopped = true
  verifying?.window.destroy()
  revision++
  clearTimeout(scanTimer)
  clearTimeout(timer)
  releaseWindow()
}

export function scheduleThumbScan(delay = 250) {
  if (stopped) return
  const id = ++revision
  clearTimeout(scanTimer)
  scanTimer = setTimeout(() => {
    checking = true
    notify(thumbStatus())
    void scan(id).catch(() => {
      if (stopped || id !== revision) return
      checking = false
      notify(thumbStatus())
      scheduleThumbScan(60_000)
    })
  }, delay)
}

async function scan(id: number) {
  await fs.mkdir(directory(), { recursive: true })
  const files = new Set(await fs.readdir(directory()))
  if (id !== revision) return
  const rows = getDb().prepare('SELECT url FROM bookmark_links ORDER BY pinned DESC, add_date DESC, id DESC').all()
  const urls = new Set(rows.map(row => String(row.url)).filter(supported))
  for (const url of waiting) if (!urls.has(url)) { waiting.delete(url); manual.delete(url) }
  for (const url of verification) if (!urls.has(url)) verification.delete(url)
  for (const url of deferred.keys()) if (!urls.has(url)) deferred.delete(url)
  const list = [...urls]
  const lookup = cacheReader()
  // Bound file descriptors and yield to the app between batches.
  for (let i = 0; i < list.length && id === revision; i += 12) {
    await Promise.all(list.slice(i, i + 12).map(async url => {
      if (active === url || manual.has(url) || verifying?.url === url) return
      const entry = lookup(url)
      const name = await cached(url, files, entry)
      const retry = !name && files.has(path.basename(failurePath(url))) ? await readRetry(url) : null
      if (id !== revision || manual.has(url) || active === url || verifying?.url === url) return
      if (entry?.filename && !name) record(url, null, !!entry.verification)
      if (entry?.verification) verification.add(url)
      if (name || verification.has(url)) {
        if (name && entry?.filename !== name) record(url, name, verification.has(url))
        waiting.delete(url)
        deferred.delete(url)
      } else if (retry && retry.after > Date.now()) {
        deferred.set(url, retry)
        waiting.delete(url)
      } else {
        deferred.delete(url)
        waiting.add(url)
      }
    }))
  }
  if (id === revision) {
    checking = false
    // Reapply pinned / newest order after imports, regardless of disk read order.
    for (const url of urls) if (waiting.delete(url)) waiting.add(url)
    wake()
  }
}

export function prioritizeThumbs(urls: string[]) {
  visible = urls.slice(0, 80)
}

export function pauseThumbs(value: boolean) {
  paused = !!value
  setSetting('bookmark_thumbs_paused', paused ? '1' : '0')
  wake()
  return thumbStatus()
}

export function refreshThumb(url: string) {
  if (!supported(url) || !isBookmark(url)) throw new Error('无法为该网址生成截图')
  if (active === url || verifying?.url === url) return
  verification.delete(url)
  manual.add(url)
  waiting.add(url)
  deferred.delete(url)
  wake()
}

function isBookmark(url: string) {
  return !!getDb().prepare('SELECT 1 FROM bookmark_links WHERE url=?').get(url)
}

function wake(delay = 0) {
  if (stopped) return
  notify(thumbStatus())
  if (active) return
  clearTimeout(timer)
  timer = setTimeout(() => void next(), delay)
}

async function next() {
  if (stopped || active) return
  let retryAt = Infinity
  for (const [url, retry] of deferred) {
    if (retry.after <= Date.now()) { waiting.add(url); deferred.delete(url) }
    else retryAt = Math.min(retryAt, retry.after)
  }
  const url = manual.values().next().value ?? (paused ? undefined :
    visible.find(item => waiting.has(item)) ?? waiting.values().next().value)
  offline = !!url && !net.isOnline()
  if (!url || offline) {
    releaseWindow()
    if (offline) wake(30_000)
    else if (Number.isFinite(retryAt)) wake(Math.max(1000, retryAt - Date.now()))
    else notify(thumbStatus())
    return
  }
  const force = manual.delete(url)
  waiting.delete(url)
  active = url
  notify(thumbStatus())
  try {
    if (!isBookmark(url)) return
    if (!force) {
      const existing = await cached(url)
      if (existing) {
        record(url, existing)
        ready({ url, rel: 'thumbs/' + existing })
        return
      }
    }
    if (stopped) return
    const bytes = await capture(url)
    if (stopped || !isBookmark(url)) return
    const rel = await saveThumb(url, bytes)
    verification.delete(url)
    ready({ url, rel })
  } catch (error) {
    const challenged = win && !win.isDestroyed() && challengeResponses.has(win.webContents.id)
    releaseWindow()
    if (stopped) return
    if (challenged || error instanceof VerificationRequired) {
      verification.add(url)
      record(url, await cached(url), true)
      ready({ url, rel: null })
    } else if (!net.isOnline()) {
      waiting.add(url)
      if (force) manual.add(url)
    } else {
      if (!await cached(url)) {
        const last = await readRetry(url)
        const attempts = Math.min((last?.attempts ?? 0) + 1, RETRY_DELAYS.length)
        const retry = { attempts, after: Date.now() + RETRY_DELAYS[attempts - 1] }
        deferred.set(url, retry)
        await fs.writeFile(failurePath(url), JSON.stringify(retry)).catch(() => {})
      }
      ready({ url, rel: null })
    }
  } finally {
    active = null
    wake(250)
  }
}

// Only open a visible window on user request. The queue continues in the other window.
export function verifyThumb(url: string) {
  if (!supported(url) || !isBookmark(url)) throw new Error('该网址已移除')
  if (active === url) throw new Error('此网站正在生成预览')
  if (verifying?.url === url) { verifying.window.focus(); return }
  verifying?.window.destroy()
  const window = previewWindow(true)
  verifying = { window, url }
  waiting.delete(url)
  manual.delete(url)
  deferred.delete(url)
  const wc = window.webContents
  let status = 0
  let loadedAt = 0
  let settled = false
  let timer: ReturnType<typeof setTimeout>
  const title = (message: string) => window.setTitle(new URL(url).hostname + ' · ' + message)
  title('请在网页中完成验证，通过后自动保存预览')
  window.on('page-title-updated', e => e.preventDefault())
  window.once('closed', () => {
    clearTimeout(timer)
    verifying = null
    if (!settled && !stopped) scheduleThumbScan()
  })
  wc.on('before-input-event', (_, input) => { if (input.key === 'Escape') window.close() })
  wc.on('did-navigate', (_event, page, code) => {
    status = code
    loadedAt = Date.now()
    if (supported(page)) window.setTitle(new URL(page).hostname + ' · 验证通过后自动保存预览')
  })
  async function check() {
    if (window.isDestroyed()) return
    try {
      if (!loadedAt || Date.now() - loadedAt < SETTLE_MS) {
        timer = setTimeout(check, SETTLE_MS)
        return
      }
      const bytes = await snapshot(wc, status)
      if (window.isDestroyed() || !isBookmark(url)) return
      const rel = await saveThumb(url, bytes)
      verification.delete(url)
      ready({ url, rel })
      settled = true
      if (!window.isDestroyed()) window.destroy()
      wake()
    } catch (error) {
      if (window.isDestroyed()) return
      title(error instanceof VerificationRequired ? '请在网页中完成验证，通过后自动保存预览' : '等待网页就绪 · 可按 Esc 退出')
      timer = setTimeout(check, 2000)
    }
  }
  wc.loadURL(url).catch(() => {
    if (!window.isDestroyed()) title('页面加载失败 · 可刷新或按 Esc 退出')
  })
  timer = setTimeout(check, SETTLE_MS)
  wake()
}
