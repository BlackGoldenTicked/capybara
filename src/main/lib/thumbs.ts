import { BrowserWindow, net } from 'electron'
import path from 'node:path'
import fs from 'node:fs/promises'
import crypto from 'node:crypto'
import { getDb, getImagesDir, getSetting, setSetting } from '../db'
import type { ThumbStatus } from '../../shared/bookmark-thumbs'

const THUMB_W = 640
const LOAD_TIMEOUT = 20_000
const SETTLE_MS = 1500
const RETRY_DELAYS = [30 * 60_000, 6 * 3600_000, 24 * 3600_000, 7 * 24 * 3600_000]
const UA = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'
const sleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))
const directory = () => path.join(getImagesDir(), 'thumbs')
const hash = (url: string) => crypto.createHash('sha1').update(url).digest('hex')
const imagePath = (url: string) => path.join(directory(), hash(url) + '.jpg')
const failurePath = (url: string) => path.join(directory(), hash(url) + '.fail')

function supported(raw: string) {
  const url = URL.parse(raw)
  return !!url && ['https:', 'http:'].includes(url.protocol) && !url.username && !url.password
}

// Check the JPEG markers without decoding hundreds of full images at launch.
async function cached(url: string) {
  const file = await fs.open(imagePath(url), 'r').catch(() => null)
  if (!file) return false
  try {
    const { size } = await file.stat()
    if (size < 128) return false
    const ends = Buffer.alloc(4)
    await file.read(ends, 0, 2, 0)
    await file.read(ends, 2, 2, size - 2)
    return ends.readUInt16BE(0) === 0xffd8 && ends.readUInt16BE(2) === 0xffd9
  } catch {
    return false
  } finally {
    await file.close()
  }
}

export async function cachedThumbs(urls: string[]) {
  const names = new Set(await fs.readdir(directory()).catch(() => []))
  return Object.fromEntries(urls.map(url => {
    const file = hash(url) + '.jpg'
    return [url, names.has(file) ? 'thumbs/' + file : null]
  }))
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

function captureWindow() {
  if (win && !win.isDestroyed()) return win
  win = new BrowserWindow({
    show: false, focusable: false, skipTaskbar: true, width: 1280, height: 1024,
    webPreferences: {
      partition: 'bookmark-capture', sandbox: true, contextIsolation: true, nodeIntegration: false,
      backgroundThrottling: false, disableDialogs: true, disableHtmlFullscreenWindowResize: true
    }
  })
  const wc = win.webContents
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
  wc.on('will-navigate', (event, url) => { if (!supported(url)) event.preventDefault() })
  return win
}

async function capture(url: string) {
  const wc = captureWindow().webContents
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
    await wc.loadURL(url, { userAgent: UA })
    if (status >= 400) throw new Error('Page unavailable')
    wc.navigationHistory.clear()
    await sleep(SETTLE_MS)
    if (status >= 400 || wc.isLoadingMainFrame()) throw new Error('Unstable page')
    const image = await wc.capturePage()
    if (image.isEmpty()) throw new Error('Empty capture')
    const sample = image.resize({ width: 64 }).toBitmap()
    if (!sample.some((value, i) => Math.abs(value - sample[i % 4]) > 8)) throw new Error('Blank capture')
    return image.resize({ width: THUMB_W }).toJPEG(82)
  } finally {
    if (!wc.isDestroyed()) wc.off('did-navigate', onNavigate)
  }
}

// One worker owns all jobs. Renderer navigation only changes priority.
const waiting = new Set<string>()
const manual = new Set<string>()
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
  return { pending: waiting.size + Number(!!active), deferred: deferred.size, current: active, paused, offline }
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
    void scan(id).catch(() => {
      if (!stopped && id === revision) scheduleThumbScan(60_000)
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
  for (const url of deferred.keys()) if (!urls.has(url)) deferred.delete(url)
  const list = [...urls]
  // Bound file descriptors and yield to the app between batches.
  for (let i = 0; i < list.length && id === revision; i += 12) {
    await Promise.all(list.slice(i, i + 12).map(async url => {
      if (active === url || manual.has(url)) return
      const key = hash(url)
      const exists = files.has(key + '.jpg') && await cached(url)
      const retry = !exists && files.has(key + '.fail') ? await readRetry(url) : null
      if (id !== revision || manual.has(url) || active === url) return
      if (exists) {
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
  if (active === url) return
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
    if (!force && await cached(url)) return
    if (stopped) return
    const bytes = await capture(url)
    if (stopped || !isBookmark(url)) return
    await fs.mkdir(directory(), { recursive: true })
    // Keep the last good image even if refresh fails or the app exits mid-write.
    const target = imagePath(url)
    await fs.writeFile(target + '.part', bytes)
    await fs.rename(target + '.part', target)
    await fs.unlink(failurePath(url)).catch(() => {})
    ready({ url, rel: 'thumbs/' + hash(url) + '.jpg' })
  } catch {
    releaseWindow()
    if (stopped) return
    if (!net.isOnline()) {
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
