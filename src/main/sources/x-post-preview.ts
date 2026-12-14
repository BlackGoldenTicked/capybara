import { BrowserWindow, WebContentsView, type WebContents } from 'electron'
import path from 'node:path'
import { parseXPostCapture, parseXPostLocation } from './x-collection'
import { installXReadingEnhancements } from './x-reading-page'
import type { XBrowserBounds } from '../../shared/x-browser'
import { X_PARTITION } from './x-auth'

let preview: { token: string; window: BrowserWindow } | undefined
let original: { token: string; parent: BrowserWindow; view: WebContentsView } | undefined
let blockWindow: BrowserWindow | undefined
const world = 1002
const reader = `(window.__capybaraPostReader ??= (${installXReadingEnhancements.toString()})(() => {}, false))`

function makePostWindow(parent: BrowserWindow, title: string, interactive: boolean): BrowserWindow {
  const window = new BrowserWindow({
    parent, modal: interactive, show: false, width: 740, height: 740,
    title,
    webPreferences: {
      partition: X_PARTITION, sandbox: true, nodeIntegration: false,
      contextIsolation: true, backgroundThrottling: false
    }
  })
  window.webContents.setAudioMuted(!interactive)
  configureXGuest(window.webContents)
  return window
}

function configureXGuest(wc: WebContents): void {
  const chrome = /\sElectron\/[\d.]+|\scapybara\/[\d.]+/ig
  wc.setUserAgent(wc.getUserAgent().replace(chrome, ''))
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  const allowX = (event: Electron.Event, raw: string) => {
    const url = URL.parse(raw)
    if (url?.origin !== 'https://x.com' && url?.origin !== 'https://www.x.com') event.preventDefault()
  }
  wc.on('will-navigate', allowX)
  wc.on('will-redirect', allowX)
}

async function waitForPost(window: BrowserWindow, url: string, expression: string): Promise<unknown> {
  const wc = window.webContents
  const target = parseXPostLocation(url)
  if (!target) return
  let failed = false
  void wc.loadURL(target.url).catch(() => { failed = true })
  const deadline = Date.now() + 12_000
  while (!failed && !wc.isDestroyed() && Date.now() < deadline) {
    if (parseXPostLocation(wc.getURL())?.id === target.id) {
      const value = await wc.executeJavaScriptInIsolatedWorld(world, [{ code: expression }]).catch(() => undefined)
      if (value) return value
    }
    await new Promise((resolve) => setTimeout(resolve, 260))
  }
}

export function closeXPostPreview(token: unknown): void {
  if (!preview || preview.token !== token) return
  if (!preview.window.isDestroyed()) preview.window.destroy()
  preview = undefined
}

export async function loadXPostPreview(parent: BrowserWindow, raw: unknown, token: unknown) {
  const target = parseXPostLocation(raw)
  if (!target || typeof token !== 'string' || !/^[\da-f-]{36}$/i.test(token)) return
  if (preview) closeXPostPreview(preview.token)
  const window = makePostWindow(parent, 'X 帖子预览', false)
  preview = { window, token }
  try {
    const value = await waitForPost(window, target.url, `${reader}.captureDetail(${JSON.stringify(target.id)})`)
    const post = parseXPostCapture(value)
    return post?.id === target.id ? post : undefined
  } finally {
    closeXPostPreview(token)
  }
}

export async function openXPostBlock(parent: BrowserWindow, raw: unknown): Promise<void> {
  const target = parseXPostLocation(raw)
  if (!target?.handle) throw new Error('无法确认作者账号')
  if (blockWindow && !blockWindow.isDestroyed()) {
    blockWindow.focus()
    return
  }
  const window = makePostWindow(parent, '在 X 上确认拉黑', true)
  blockWindow = window
  window.once('closed', () => { if (blockWindow === window) blockWindow = undefined })
  try {
    const id = JSON.stringify(target.id)
    const handle = JSON.stringify(target.handle)
    const ready = await waitForPost(window, target.url, `(async () => {
      const postReader = ${reader};
      if (!postReader.captureDetail(${id})) return false;
      if (!await postReader.openBlock(${id}, ${handle})) return false;
      for (let count = 0; count < 24; count++) {
        if (document.querySelector('[data-testid="confirmationSheetConfirm"]')) return true;
        await new Promise(resolve => setTimeout(resolve, 80));
      }
      return false;
    })()`)
    if (!ready || window.isDestroyed()) throw new Error('X 没有提供可确认的拉黑操作')
    window.show()
    window.webContents.setBackgroundThrottling(true)
  } catch (error) {
    if (!window.isDestroyed()) window.destroy()
    throw error
  }
}

export function closeXOriginal(token: string): void {
  if (!original || original.token !== token) return
  const { parent, view } = original
  original = undefined
  if (!parent.isDestroyed()) parent.contentView.removeChildView(view)
  if (!view.webContents.isDestroyed()) view.webContents.close()
}

export function showXOriginal(parent: BrowserWindow, raw: unknown, token: string, bounds: XBrowserBounds): boolean {
  const target = parseXPostLocation(raw)
  if (!target || typeof token !== 'string' || !/^[\da-f-]{36}$/i.test(token) ||
      !bounds || ![bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isSafeInteger) ||
      bounds.width <= 0 || bounds.height <= 0) return false
  if (original?.token === token && !original.view.webContents.isDestroyed()) {
    original.view.setBounds(bounds)
    return true
  }
  if (original) closeXOriginal(original.token)
  const view = new WebContentsView({
    webPreferences: {
      preload: path.join(__dirname, '../preload/x-original.js'),
      partition: X_PARTITION, sandbox: true, contextIsolation: true, nodeIntegration: false
    }
  })
  const wc = view.webContents
  configureXGuest(wc)
  original = { parent, token, view }
  const fail = () => {
    if (original?.view !== view) return
    if (!parent.isDestroyed()) parent.webContents.send('x-browser:originalFailed', token)
    closeXOriginal(token)
  }
  const timeout = setTimeout(fail, 20_000)
  wc.once('destroyed', () => {
    clearTimeout(timeout)
    fail()
  })
  view.setVisible(false)
  wc.ipc.on('x-original:ready', event => {
    if (original?.view !== view || event.senderFrame !== wc.mainFrame || parent.isDestroyed()) return
    clearTimeout(timeout)
    view.setVisible(true)
    if (parent.isFocused()) wc.focus()
  })
  wc.ipc.on('x-original:escape', event => {
    if (original?.view !== view || event.senderFrame !== wc.mainFrame || parent.isDestroyed()) return
    parent.webContents.send('x-browser:originalEscape', token)
  })
  view.setBounds(bounds)
  parent.contentView.addChildView(view)
  void wc.loadURL(target.url).catch((error) => {
    if (!String(error).includes('ERR_ABORTED')) fail()
  })
  return true
}
