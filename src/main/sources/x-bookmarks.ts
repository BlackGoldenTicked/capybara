import type { WebContents } from 'electron'
import { bookmarkRequest, object, parseBookmarkPage } from './x-timeline-source'

type Page = NonNullable<ReturnType<typeof parseBookmarkPage>>
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// Enter via the site's own navigation. A direct load of /i/bookmarks may
// redirect to /i/history with server-rendered rows and skip page one on the wire.
export async function readBookmarks(wc: WebContents, consume: (page: Page) => boolean) {
  await wc.loadURL('https://x.com/home')
  const api = wc.debugger
  api.attach()
  const pending = new Set<string>()
  const pages: Promise<Page | Error>[] = []
  const observe = (_event: unknown, method: string, raw: unknown, sessionId?: string) => {
    if (sessionId) return
    const params = object(raw)
    const id = String(params.requestId)
    if (method === 'Network.requestWillBeSent') {
      const request = object(params.request)
      if (request.method !== 'OPTIONS' && bookmarkRequest(String(request.url))) pending.add(id)
    }
    if (!pending.has(id)) return
    if (method === 'Network.responseReceived') {
      const status = Number(object(params.response).status)
      if (status >= 400) {
        pending.delete(id)
        pages.push(Promise.resolve(new Error(status === 429 ? 'X 暂时限制书签同步频率，请稍后重试'
          : status === 401 || status === 403 ? '无法访问书签，请检查 X 登录状态' : 'X 书签加载失败，请重试')))
      }
    } else if (method === 'Network.loadingFailed') {
      pending.delete(id)
      if (!params.canceled) pages.push(Promise.resolve(new Error('书签请求中断，请重试')))
    } else if (method === 'Network.loadingFinished') {
      pending.delete(id)
      pages.push(api.sendCommand('Network.getResponseBody', { requestId: id }).then((result: unknown) => {
        const body = object(result)
        const text = String(body.body)
        const raw = JSON.parse(body.base64Encoded ? Buffer.from(text, 'base64').toString('utf8') : text)
        const page = parseBookmarkPage(raw)
        return page ?? new Error('未能识别 X 书签数据，请重试')
      }).catch(() => new Error('读取书签响应失败，请重试')))
    }
  }
  api.on('message', observe)
  try {
    await api.sendCommand('Network.enable', { maxResourceBufferSize: 8388608, maxTotalBufferSize: 16777216 })
    let entered = false
    let enteredAt = 0
    const visited = new Set<string>()
    const started = Date.now()
    let deadline = started + 25000
    let nextScroll = 0
    while (Date.now() < deadline) {
      if (wc.isDestroyed()) throw new Error('书签窗口已关闭')
      const url = URL.parse(wc.getURL())
      if (url?.origin !== 'https://x.com' || /\/login/.test(url.pathname)) throw new Error('请重新登录 X 后同步书签')
      if (!entered) {
        entered = await wc.executeJavaScript(`(() => {
          const link = document.querySelector('nav a[href="/i/bookmarks"],nav a[href="/i/history"],a[href="/i/bookmarks"],a[href="/i/history"]')
          if (!link) return false
          // A server-rendered link is clickable before X has installed its
          // router. A hard navigation there would lose the entire first page.
          const initialized = performance.getEntriesByType('resource').some(r =>
            /\\/Home(?:Latest)?Timeline(?:Query)?$/.test(new URL(r.name).pathname))
          if (!initialized && ${Date.now() - started} < 4500) return false
          link.click()
          return true
        })()`)
        if (entered) enteredAt = Date.now()
      } else if (/^\/i\/(history|bookmarks)\/?$/.test(url.pathname)) {
        if (pages.length) {
          const page = await pages.shift()!
          if (page instanceof Error) throw page
          if (!consume(page) || !page.older || !page.rows.length) return
          if (visited.has(page.older)) throw new Error('X 重复返回同一页，已保留已同步书签')
          visited.add(page.older)
          deadline = Date.now() + 12000
          nextScroll = Date.now() + 350
        } else if (!visited.size && !pending.size && Date.now() - enteredAt > 8000) {
          // No structured page means no safe start cursor. Do not skip to page two.
          throw new Error('未收到书签首屏数据，请重新同步')
        } else if (visited.size && !pending.size && Date.now() >= nextScroll) {
          await wc.executeJavaScript('window.scrollTo(0, document.scrollingElement.scrollHeight)')
          nextScroll = Date.now() + 650
        }
      }
      await sleep(150)
    }
    throw new Error(entered ? 'X 书签页面响应超时，请重试' : '未找到 X 书签入口，请检查登录状态')
  } finally {
    api.removeListener('message', observe)
    if (!wc.isDestroyed() && api.isAttached()) api.detach()
  }
}
