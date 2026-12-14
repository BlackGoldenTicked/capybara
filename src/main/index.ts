import { app, BrowserWindow, ipcMain, protocol, shell, dialog, nativeImage, net } from 'electron'
// 默认 app 图标的文件名（getSetting 未设置 logo 时作为应用内置默认）
const DEFAULT_LOGO = '呆若.png'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import path from 'node:path'
import fs from 'node:fs'
import os from 'node:os'
import url from 'node:url'
// execSync 已废弃：不再使用 system_profiler 等同步子进程命令（会阻塞主进程导致 UI 卡死）
import {
  initDb, listItems, listItemsPage, getItem, counts, updateStatus, markRead, setRead, deleteItem, deleteItemsBySource, addItem,
  View, ItemStatus, MediaKind,
  listFeeds, listFeedsPage, countFeeds, addFeed, addFeeds, deleteFeed, upsertItem,
  listBoards, createBoard, deleteBoard,
  listXReadingHistory, clearXReadingHistory, listCards, addCard, updateCard, moveCard, applyBoardLayout, deleteCard, renameBoard, getAssetsDir, getImagesDir,
  listLinks, addLink, deleteLink, updateLink,
  getSetting, setSetting, sourceCounts, getDbFile, getDb,
  setCustomDbPath, getCustomDbPath,
  storeCover, enforceRetention, markAllRead, clearInbox, purgeOldItems, checkpoint, stopWalCheckpoint,
  dbTables, dbRows, discoverRoles, discoverTags, discoverFeeds,
  getBookmarkTree, createBookmarkFolder, renameBookmarkFolder, deleteBookmarkFolder, moveBookmarkFolder,
  importBookmarkLinks, listBookmarkLinks, deleteBookmarkLink, bookmarkStats,
  getUncategorizedBookmarks, batchUpdateBookmarkAiCategory
} from './db'
import { LLM_PROVIDERS, getLlmConfig, isLlmConfigured, askLlm, askLlmJson } from './lib/llm'
import { parseBookmarkHtml, groupByFolderPath, type ParsedBookmark } from './lib/bookmark-parser'
import { detectSystemBrowserProfiles, parseChromiumBookmarks } from './lib/browser-bookmarks'
import { getCachedXCards, fetchAndCacheXCard, fetchAndCacheXCardsBatch, getXCacheState, markXSyncComplete, flushXCardCache } from './lib/x-card-cache'
import { startIngestServer } from './ingest'
import { startScheduler, refreshFeed, runDue, refreshAllFeeds, setSyncProgressListener } from './sources/scheduler'
import { syncGithubStars, githubHeaders, type GithubSyncMode } from './sources/github'
import {
  hasGithubToken, setGithubToken, getGithubToken,
  getGithubConfig, saveGithubConfig, verifyGithubToken,
  hasLegacySafeStorageCred
} from './sources/github-auth'
import { xStatus, loginX, logoutX, importXBookmarks } from './sources/x-auth'
import {
  attachXBrowser, setXBrowserBounds, setXBrowserVisible, setXBrowserTheme,
  navigateXBrowser, switchXTimeline, getXBrowserConfig, setXBrowserConfig, destroyXBrowser,
  refreshXBrowserSession, syncXBrowserBookmarks, restoreXHiddenPost, setXLocalMute
} from './sources/x-browser'
import { closeXPostPreview, loadXPostPreview, closeXOriginal, showXOriginal, openXPostBlock } from './sources/x-post-preview'
import { collectXPost, xDownloadDirectory } from './sources/x-collection'
import type { XBrowserAction, XBrowserBounds, XBrowserConfig, XThemeVars, XTimelineTab } from '../shared/x-browser'
import { marked } from 'marked'
import * as cheerio from 'cheerio'

/**
 * 修正仓库 README 渲染后的相对 URL：
 * - 相对图片 → raw.githubusercontent.com（直出文件内容）
 * - 相对链接 → github.com 的 blob 页（保持可点击跳转）
 * - 协议相对 URL（//x.y）→ 补 https
 */
function fixRepoRelativeUrls(html: string, owner: string, repo: string): string {
  try {
    const $ = cheerio.load(html)
    const RAW = `https://raw.githubusercontent.com/${owner}/${repo}/HEAD`
    const BLOB = `https://github.com/${owner}/${repo}/blob/HEAD`
    $('img[src]').each((_, el) => {
      const src = $(el).attr('src') ?? ''
      if (/^(https?:|data:)/i.test(src)) return
      if (src.startsWith('//')) { $(el).attr('src', 'https:' + src); return }
      $(el).attr('src', `${RAW}/${src.replace(/^\.?\//, '')}`)
    })
    $('a[href]').each((_, el) => {
      const href = $(el).attr('href') ?? ''
      if (/^(https?:|mailto:|#|data:)/i.test(href)) return
      if (href.startsWith('//')) { $(el).attr('href', 'https:' + href); return }
      $(el).attr('href', `${BLOB}/${href.replace(/^\.?\//, '')}`)
    })
    return $.html()
  } catch { return html }
}
import { extractArticle } from './sources/readability'
import { validateRssUrl } from './sources/rss'
import { backupWebDAV } from './sync'
import { netLog, setNetLogWindow } from './netlog'
import { diagSnapshot, diagTestPurge, diagRefreshFeed, diagRefreshAll, forceRefreshFeed, forceRefreshAll } from './diag'
import { addWebsite, openWebsite, editWebsites, restoreWebsites, collectWebsites } from './lib/bookmark-library'
import {
  cachedThumbs, refreshThumb, startThumbs, stopThumbs, scheduleThumbScan,
  prioritizeThumbs, pauseThumbs, thumbStatus, verifyThumb
} from './lib/thumbs'

if (!app.isPackaged) {
  try {
    const devUserData = path.join(process.cwd(), '.capybara-userData')
    fs.mkdirSync(devUserData, { recursive: true })
    app.setPath('userData', devUserData)
    app.commandLine.appendSwitch('no-sandbox')
    app.commandLine.appendSwitch('disable-gpu-sandbox')
  } catch { }
}

// 彻底避免 macOS 每次启动 / 覆盖重装后弹出钥匙串（Keychain）系统密码框：
// 仅当不存在待迁移的旧版 safeStorage 凭证时启用 use-mock-keychain；
// 若存在旧凭证，则本次启动放行一次钥匙串读取并自动迁移为本地 AES-256-GCM 加密，下次启动起永不再弹窗。
if (process.platform === 'darwin' && !hasLegacySafeStorageCred()) {
  app.commandLine.appendSwitch('use-mock-keychain')
}

/** 将解析出的书签列表按文件夹路径增量写入数据库（供 HTML 导入与本机浏览器导入共用） */
function persistParsedBookmarks(parsed: ParsedBookmark[]): { added: number; total: number; folders: number } {
  const groups = groupByFolderPath(parsed)
  const ROOT_ID = 1
  const linksToInsert: Array<{ folderId: number; title: string; url: string; icon?: string; addDate?: number }> = []
  const folderCache = new Map<string, number>()

  for (const [folderPath, items] of groups) {
    let currentFolderId = ROOT_ID
    if (folderPath !== '未分类' && items[0].folderPath.length > 0) {
      for (const segment of items[0].folderPath) {
        const cacheKey = `${currentFolderId}/${segment}`
        const cached = folderCache.get(cacheKey)
        if (cached) {
          currentFolderId = cached
          continue
        }
        const existingRow = getDb().prepare(
          'SELECT id FROM bookmark_folders WHERE parent_id = ? AND title = ? LIMIT 1'
        ).get(currentFolderId, segment) as { id: number } | undefined
        const existing = existingRow?.id ?? 0
        if (existing) {
          currentFolderId = existing
          folderCache.set(cacheKey, existing)
        } else {
          const created = createBookmarkFolder(currentFolderId, segment)
          currentFolderId = created.id
          folderCache.set(cacheKey, created.id)
        }
      }
    }
    for (const item of items) {
      linksToInsert.push({ folderId: currentFolderId, title: item.title, url: item.url, icon: item.icon, addDate: item.addDate })
    }
  }

  const added = importBookmarkLinks(linksToInsert)
  scheduleThumbScan()
  const stats = bookmarkStats()
  return { added, total: parsed.length, folders: stats.folderCount }
}

/** 轻量 OPML 解析：提取所有带 xmlUrl 的 outline（兼容嵌套分组），返回 {title,url} 列表 */
function parseOpml(xml: string): Array<{ title: string; url: string }> {
  const decode = (s: string) => s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&')  // &amp; 必须最后，避免二次解码
    .trim()
  const out: Array<{ title: string; url: string }> = []
  const re = /<outline\b([^>]*?)\/?>/gi
  let m: RegExpExecArray | null
  while ((m = re.exec(xml))) {
    const attrs = m[1]
    const xmlUrl = /xmlurl\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]
      || /xmlurl\s*=\s*'([^']*)'/i.exec(attrs)?.[1]
    if (!xmlUrl) continue
    const title = /title\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]
      || /text\s*=\s*"([^"]*)"/i.exec(attrs)?.[1]
      || xmlUrl
    out.push({ title: decode(title), url: decode(xmlUrl) })
  }
  return out
}

/** 收集文件夹树中所有路径（如 "技术 > 前端"），用于 AI 归类的 prompt */
function collectFolderPaths(nodes: ReturnType<typeof getBookmarkTree>, basePath: string[]): string[] {
  const paths: string[] = []
  for (const node of nodes) {
    const currentPath = node.folder.id <= 1 ? basePath : [...basePath, node.folder.title]
    if (currentPath.length > 0) {
      paths.push(currentPath.join(' > '))
    }
    paths.push(...collectFolderPaths(node.children, currentPath))
  }
  return paths
}

/** 按 " > " 分隔的路径查找或创建文件夹，返回最终 folder ID */
function findOrCreateFolderByPath(path: string): number {
  const segments = path.split(' > ').map((s) => s.trim()).filter(Boolean)
  if (segments.length === 0) return 1 // 根目录
  let currentId = 1 // 根目录 ID
  for (const segment of segments) {
    const tree = getBookmarkTree()
    const findIn = (nodes: ReturnType<typeof getBookmarkTree>, parentId: number, name: string): number => {
      for (const node of nodes) {
        if (node.folder.parent_id === parentId && node.folder.title === name) return node.folder.id
        const found = findIn(node.children, parentId, name)
        if (found) return found
      }
      return 0
    }
    const existing = findIn(tree, currentId, segment)
    if (existing) {
      currentId = existing
    } else {
      const created = createBookmarkFolder(currentId, segment)
      currentId = created.id
    }
  }
  return currentId
}

/** Twitter / X 书签导入产出的规整记录 */
interface TweetRec {
  url: string
  title: string
  text: string
  content_html: string
  cover_url: string
  author: string
  created_at: string
}

/**
 * 解析 Twitter / X 书签导出文件：
 * - 纯 JSON 数组 / 含 bookmarks / tweets / data 字段的对象
 * - CSV（列名兼容 full_text / fulltext / text / content、screen_name / username、created_at 等）
 * 修复：此前 CSV 只匹配 fulltext（无下划线），导致 full_text 列（带下划线）正文全空；
 * 现统一规整表头（去非字母数字）、按记录解析（支持字段内换行/逗号），并抽取封面与解码 HTML 实体。
 */
function parseTwitterExport(raw: string): TweetRec[] {
  let data: unknown
  try { data = JSON.parse(raw) }
  catch { return parseTwitterCsv(raw) }
  return parseTwitterJson(data)
}

function parseTwitterJson(data: unknown): TweetRec[] {
  let arr: Array<Record<string, unknown>> = []
  if (Array.isArray(data)) arr = data as Array<Record<string, unknown>>
  else if (data && typeof data === 'object') {
    const o = data as Record<string, unknown>
    if (Array.isArray(o.bookmarks)) arr = o.bookmarks as Array<Record<string, unknown>>
    else if (Array.isArray(o.tweets)) arr = o.tweets as Array<Record<string, unknown>>
    else if (Array.isArray(o.data)) arr = o.data as Array<Record<string, unknown>>
  }
  const out: TweetRec[] = []
  for (const t of arr) {
    const rec: Record<string, string> = {
      url: str(pick(t, 'url', 'expandedUrl', 'expanded_url', 'tweetUrl', 'tweet_url', 'permalink', 'link')),
      text: str(pick(t, 'fullText', 'full_text', 'text', 'content', 'body')),
      screen_name: str(pick(t, 'screen_name', 'screenName', 'username', 'handle', 'user')),
      name: str(pick(t, 'name', 'displayName', 'display_name')),
      created_at: str(pick(t, 'createdAt', 'created_at', 'date', 'time', 'timestamp')),
      cover_url: str(pick(t, 'cover_url', 'coverUrl', 'media_url_https', 'mediaUrl', 'image'))
    }
    const norm = normalizeTweet(rec)
    if (norm) out.push(norm)
  }
  return out
}

/** RFC4180 兼容的 CSV 记录解析：支持字段内换行 / 逗号 / 双引号转义 */
function parseCsvRecords(raw: string): string[][] {
  const rows: string[][] = []
  let field = '', row: string[] = [], inQ = false, i = 0
  const pushField = () => { row.push(field); field = '' }
  const pushRow = () => { pushField(); rows.push(row); row = [] }
  while (i < raw.length) {
    const ch = raw[i]
    if (inQ) {
      if (ch === '"') {
        if (raw[i + 1] === '"') { field += '"'; i += 2; continue }
        inQ = false; i++; continue
      }
      field += ch; i++; continue
    }
    if (ch === '"') { inQ = true; i++; continue }
    if (ch === ',') { pushField(); i++; continue }
    if (ch === '\r') { if (raw[i + 1] === '\n') i++; pushRow(); i++; continue }
    if (ch === '\n') { pushRow(); i++; continue }
    field += ch; i++
  }
  if (field.length > 0 || row.length > 0) pushRow()
  return rows
}

function parseTwitterCsv(raw: string): TweetRec[] {
  const rows = parseCsvRecords(raw)
  if (rows.length < 2) return []
  const normHdr = rows[0].map((h) => normHeader(h))
  const idxOf = (...names: string[]) => normHdr.findIndex((h) => names.includes(h))
  const iUrl = idxOf('url', 'expandedurl', 'tweeturl', 'permalink', 'link')
  const iText = idxOf('fulltext', 'text', 'content', 'body')
  const iHandle = idxOf('screenname', 'username', 'handle', 'author')
  const iName = idxOf('name', 'displayname')
  const iDate = idxOf('createdat', 'date', 'time', 'timestamp')
  const iMedia = idxOf('media')
  const iCover = idxOf('profileimageurl', 'profileimage', 'cover', 'coverurl')
  if (iUrl < 0) return []
  const out: TweetRec[] = []
  for (let i = 1; i < rows.length; i++) {
    const c = rows[i]
    const get = (idx: number) => (idx >= 0 ? (c[idx] || '').trim() : '')
    const cover = get(iCover) || extractMedia(get(iMedia))
    const rec: Record<string, string> = {
      url: get(iUrl),
      text: get(iText),
      screen_name: get(iHandle),
      name: get(iName),
      created_at: get(iDate),
      cover_url: cover
    }
    const norm = normalizeTweet(rec)
    if (norm) out.push(norm)
  }
  return out
}

/** 把一行/一条原始记录规整为 TweetRec：解码 HTML 实体、抽取封面、生成正文 HTML、统一时间 */
function normalizeTweet(rec: Record<string, string>): TweetRec | null {
  const url = (rec.url || '').trim()
  if (!url) return null
  const text = decodeEntities(rec.text || '')
  const handle = (rec.screen_name || '').trim()
  const name = (rec.name || '').trim()
  const cover = (rec.cover_url || '').trim()
  const created = rec.created_at ? toIso(rec.created_at) : ''
  const firstLine = text.split('\n')[0].trim()
  const title = firstLine.slice(0, 120) || (handle ? `@${handle}` : url)
  const html = `<p>${text.replace(/\n/g, '<br/>')}</p>` + (cover ? `<figure><img src="${cover}" referrerpolicy="no-referrer" loading="lazy"/></figure>` : '')
  const author = handle ? `@${handle}` : name
  return { url, title, text, content_html: html, cover_url: cover, author, created_at: created }
}

function pick(o: Record<string, unknown>, ...names: string[]): unknown {
  for (const n of names) { if (o[n] != null) return o[n] }
  return undefined
}

/** 规整表头字段名：小写并去除非字母数字（让 full_text 匹配 fulltext） */
function normHeader(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]/g, '')
}

/** 从 media JSON 列抽取第一张图片地址：优先真实图(original) / 缩略图，最后才用 t.co 短链 */
function extractMedia(json: string): string {
  if (!json) return ''
  try {
    const v = JSON.parse(json)
    const list: Array<Record<string, unknown>> = Array.isArray(v) ? v : (v && Array.isArray(v.media) ? v.media : [])
    for (const m of list) {
      const u = str(m.media_url_https || m.media_url || m.original || m.thumbnail || m.url)
      if (u) return u
    }
  } catch { /* 非 JSON 忽略 */ }
  return ''
}

/** 把 Twitter 时间串 / 其它常见格式归一化为 ISO；失败回退空串（调用方用 now 兜底） */
function toIso(s: string): string {
  const d = new Date(s.replace(' +0000', ' +00:00'))
  return isNaN(d.getTime()) ? '' : d.toISOString()
}

/** 解码 HTML 实体（&amp; 必须最后替换，避免二次解码） */
function decodeEntities(s: string): string {
  return s
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n: string) => String.fromCharCode(parseInt(n, 10)))
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
}

function str(v: unknown): string { return typeof v === 'string' ? v : (v == null ? '' : String(v)) }

// 自定义协议：渲染进程通过 board-asset://<file> 安全访问白板本地附件（图片/视频/文件）
protocol.registerSchemesAsPrivileged([
  { scheme: 'board-asset', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'cover', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
  { scheme: 'local-path', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }
])

let mainWindow: BrowserWindow | null = null

// ===== 应用图标（Dock logo）切换 =====
/** 内置 logo 目录：dev 下取项目 build/logos，打包后取 Resources/logos（由 extraResources 复制）。 */
function logoDir(): string {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'logos')
    : path.join(process.cwd(), 'build', 'logos')
}

/** 扫描 logo 目录内所有 .png，返回 {id, name, thumb}（thumb 为 128×128 缩略图 data URL，供设置页直接展示，规避中文文件名的 URL 编码问题）。 */
let logoListCache: { sig: string; items: Array<{ id: string; name: string; thumb: string }> } | null = null
function listLogos(): Array<{ id: string; name: string; thumb: string }> {
  const dir = logoDir()
  const out: Array<{ id: string; name: string; thumb: string }> = []
  try {
    if (!fs.existsSync(dir)) return out
    const files = fs.readdirSync(dir)
      .filter((f) => f.toLowerCase().endsWith('.png'))
      .sort((a, b) => a.localeCompare(b, 'zh-Hans'))
    const sig = files.map((f) => {
      try { return `${f}:${fs.statSync(path.join(dir, f)).mtimeMs}` } catch { return f }
    }).join('|')
    if (logoListCache && logoListCache.sig === sig) return logoListCache.items
    for (const f of files) {
      const img = nativeImage.createFromPath(path.join(dir, f))
      const thumb = img.isEmpty() ? '' : img.resize({ width: 128, height: 128 }).toDataURL()
      out.push({ id: f, name: f.replace(/\.png$/i, ''), thumb })
    }
    logoListCache = { sig, items: out }
  } catch { /* 目录不可读则忽略 */ }
  return out
}

// app.dock controls only the running tile. Ask Finder to keep a custom
// icon on the outer bundle, without replacing any signed Contents resources.
const setFileIcon = `
  ObjC.import('AppKit')
  function run(argv) {
    const workspace = $.NSWorkspace.sharedWorkspace
    const image = $.NSImage.alloc.initWithContentsOfFile(argv[1])
    if (!image.isValid || !workspace.setIconForFileOptions(image, argv[0], 0)) throw Error('Cannot set icon')
    workspace.noteFileSystemChanged(argv[0])
  }
`
let iconWrite = Promise.resolve()
function applyLogo(id: string, persist: boolean) {
  if (typeof id !== 'string' || path.basename(id) !== id || !id.endsWith('.png')) throw new Error('无效的图标名称')
  const file = path.join(logoDir(), id)
  const image = nativeImage.createFromPath(file)
  if (image.isEmpty()) throw new Error('应用图标不可用')
  if (persist) setSetting('logo', id)
  app.dock?.setIcon(image)
  if (!app.isPackaged || process.platform !== 'darwin') return true
  const bundle = path.resolve(app.getPath('exe'), '../../..')
  if (!bundle.endsWith('.app')) return false
  if (!persist && getSetting('finder_logo') === id && fs.existsSync(path.join(bundle, 'Icon\r'))) return true
  const write = iconWrite.then(async () => {
    if (getSetting('logo') !== id) return
    await promisify(execFile)('/usr/bin/osascript', ['-l', 'JavaScript', '-e', setFileIcon, bundle, file], { timeout: 10000 })
    setSetting('finder_logo', id)
  })
  iconWrite = write.catch(() => {})
  return write.then(() => true, () => false)
}

function rescanAfter<A extends unknown[], R>(change: (...args: A) => R) {
  return (...args: A) => {
    const result = change(...args)
    scheduleThumbScan()
    return result
  }
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1440, height: 900, minWidth: 1080, minHeight: 680,
    title: '水豚 Capybara', titleBarStyle: 'hiddenInset', backgroundColor: '#1f1f1d',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      contextIsolation: true, nodeIntegration: false, sandbox: false
    }
  })
  if (process.env.ELECTRON_RENDERER_URL) mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  else mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  // 拦截所有 window.open / target="_blank" 调用：一律用系统默认浏览器打开，不在 Electron 内开新窗口
  mainWindow.webContents.setWindowOpenHandler((details) => {
    if (details.url) {
      try {
        const u = new URL(details.url)
        if (u.protocol === 'http:' || u.protocol === 'https:') void shell.openExternal(details.url)
      } catch { /* 非法 URL 忽略 */ }
    }
    return { action: 'deny' }
  })
  mainWindow.on('closed', () => {
    destroyXBrowser()
    mainWindow = null
    if (process.platform !== 'darwin') stopThumbs()
  })
  // 网络诊断日志转发目标：开发者模式关闭时窗口仍持有引用，仅面板不渲染
  setNetLogWindow(mainWindow)
  // 开发者模式：启动时自动打开 DevTools（排查网络 / 抓取 / 渲染问题）
  if (getSetting('developer_mode') === '1') mainWindow.webContents.openDevTools()
}

/** 扫描用户安装的字体（~/Library/Fonts），返回去重后的字体家族名称列表
 *  只返回用户自行安装的字体，排除系统自带字体（/System/Library/Fonts、/Library/Fonts）
 *  注意：不使用 system_profiler（该命令同步执行需 10-30 秒，会阻塞主进程导致 UI 卡死）
 *  改为直接扫描目录文件名，毫秒级完成 */
function scanSystemFonts(): string[] {
  // 缓存：同一进程内只扫描一次，避免每次打开设置页都重新扫描
  if (fontCache) return fontCache

  const families = new Set<string>()
  const userFontDir = path.join(os.homedir(), 'Library/Fonts')

  const styleSuffixes = [
    '-Regular', '-Bold', '-Light', '-Medium', '-Thin', '-Italic', '-Oblique',
    '-BoldItalic', '-SemiBold', '-ExtraBold', '-Black', '-Heavy',
    '-UltraLight', '-Condensed', '-Extended', '-DemiBold', '-ExtraLight',
    '-Semibold', '-Book', '-Roman', '-Normal', 'Regular', 'Bold', 'Light',
    'Medium', 'Thin', 'Italic', 'Oblique', 'Black', 'Heavy',
    'VariableFont_wght', '[wght]'
  ]
  if (fs.existsSync(userFontDir)) {
    try {
      const files = fs.readdirSync(userFontDir)
      for (const file of files) {
        const lower = file.toLowerCase()
        if (!lower.endsWith('.ttf') && !lower.endsWith('.otf') && !lower.endsWith('.ttc') && !lower.endsWith('.dfont'))
          continue
        let name = file.replace(/\.(ttf|otf|ttc|dfont)$/i, '')
        for (const sfx of styleSuffixes) {
          if (name.endsWith(sfx)) { name = name.slice(0, -sfx.length); break }
        }
        name = name.trim()
        if (name.length > 1 && !name.startsWith('.')) {
          families.add(name)
        }
      }
    } catch { /* 目录不可读则跳过 */ }
  }

  fontCache = [...families].sort((a, b) => a.localeCompare(b, 'zh-Hans'))
  return fontCache
}

/** 字体扫描缓存（进程内），null 表示尚未扫描 */
let fontCache: string[] | null = null
function notifyRefresh() {
  mainWindow?.webContents.send('sources:updated')
}

function registerIpc() {
  const handlers: Record<string, (...args: never[]) => unknown> = {
    'app:version': () => app.getVersion(),
    'app:fontList': (() => scanSystemFonts()) as never,
    // 强制重新扫描系统字体（清除缓存）
    'app:fontListRefresh': (() => { fontCache = null; return scanSystemFonts() }) as never,
    // 应用图标（Dock logo）：列出内置 logo 目录下所有 PNG，供设置页切换
    'app:logoList': (() => listLogos()) as never,
    // 切换 Dock 图标：持久化选择 + 立即应用到 Dock
    'app:setLogo': ((id: string) => applyLogo(id, true)) as never,
    // 暴露数据库文件绝对路径，便于用户在「设置 → 操作」里核对自己运行的 app 到底指向哪个库
    'app:dbFile': () => getDbFile(),
    'app:openDbDir': (() => { try { shell.openPath(path.dirname(getDbFile())); } catch { /* 忽略 */ } return true }) as never,
    // 启动引导：一次性返回外观 / 音效 / 快捷键 / 开发者模式 / 布局 / 版本，把渲染进程启动时的多次
    // settings:get 顺序往返合并为 1 次 IPC，缩短首屏耗时（app:bootstrap）
    'app:bootstrap': (() => {
      const g = (k: string) => getSetting(k)
      const num = (k: string, d: number) => { const v = Number(g(k)); return Number.isFinite(v) && v !== 0 ? v : d }
      const bool = (k: string) => g(k) === '1'
      const theme = g('theme'); const colorTheme = g('color_theme')
      const weight = g('font_weight') || 'normal'
      const appearance = {
        theme: (['system', 'light', 'dark'].includes(theme ?? '') ? theme : 'system') as 'system' | 'light' | 'dark',
        colorTheme: (colorTheme && colorTheme !== 'none' ? colorTheme : 'none') as string,
        fontFamily: g('font_family') ?? '',
        fontScale: Math.min(2, Math.max(0.7, Number(g('font_scale')) || 1)),
        fontWeight: (['thin', 'normal', 'bold'].includes(weight) ? weight : 'normal') as string,
        readingTheme: g('reading_theme') ?? '__follow_ui__'
      }
      return {
        appearance,
        soundEnabled: bool('sound_enabled'),
        soundVolume: Number(g('sound_volume')) || 0.7,
        shortcuts: g('shortcuts'),
        developerMode: bool('developer_mode'),
        logo: g('logo') ?? DEFAULT_LOGO,
        iconTheme: g('icon_theme') || 'default',
        soundTheme: g('sound_theme') || 'crystal',
        menuPalette: g('menu_palette') || 'default',
        layout: {
          sideW: num('side_w', 196),
          listW: num('list_w', 320),
          feedW: num('feed_w', 188),
          sideCollapsed: bool('side_collapsed')
        },
        version: app.getVersion()
      }
    }) as never,
    // 用系统默认浏览器打开链接（仅放行 http/https，避免伪协议风险）
    'shell:openExternal': ((url: string) => {
      try {
        const u = new URL(url)
        if (u.protocol === 'http:' || u.protocol === 'https:') void shell.openExternal(url)
      } catch { /* 非法 URL 忽略 */ }
    }) as never,
    'items:list': ((view: View, search: string, sourceType?: string, sourceName?: string) => listItems(view, search, sourceType ?? null, sourceName ?? null)) as never,
    'items:listPage': ((view: View, search: string, sourceType: string, sourceName: string, page: number, pageSize: number) => listItemsPage(view, search, sourceType || null, sourceName || null, page, pageSize)) as never,
    'items:sourceCounts': (() => sourceCounts()) as never,
    'items:get': ((id: number) => getItem(id)) as never,
    'items:counts': (() => counts()) as never,
    'items:updateStatus': ((id: number, status: ItemStatus) => { updateStatus(id, status); return counts() }) as never,
    'items:markRead': ((id: number) => markRead(id)) as never,
    'items:setRead': ((id: number, isRead: boolean) => setRead(id, isRead)) as never,
    'items:delete': ((id: number) => deleteItem(id)) as never,
    'items:markAllRead': ((view: View) => { markAllRead(view); return counts() }) as never,
    'items:clearInbox': (() => { clearInbox(); return counts() }) as never,

    'feeds:list': (() => listFeeds()) as never,
    'feeds:listPage': ((page: number, pageSize: number) => listFeedsPage(page, pageSize)) as never,
    'feeds:count': (() => countFeeds()) as never,
    'feeds:validate': (async (url: string) => validateRssUrl(url)) as never,
    'feeds:add': ((type: string, name: string, url: string, scheduleMin: number, kind?: MediaKind) => addFeed({ type, name, url, schedule_min: scheduleMin, kind })) as never,
    'feeds:addMany': ((list: Array<{ type: string; name: string; url: string; schedule_min?: number }>) => addFeeds(list)) as never,
    'feeds:delete': ((id: number) => deleteFeed(id)) as never,
    'feeds:refresh': (async (id: number) => { const n = await refreshFeed(id); notifyRefresh(); return n }) as never,
    // 强制刷新全部已启用订阅源（忽略到期判断），用于「全部刷新」按钮；
    // 后台定时仍走 runDue（仅到期源），二者职责分离（修复 RSS 逻辑：全部刷新=真正全刷）
    'sources:refreshAll': (async () => {
      const r = await refreshAllFeeds()
      notifyRefresh()
      return r
    }) as never,

    'items:quickAdd': (async (url: string) => {
      const item = addItem({ source_type: 'manual', source_name: '手动收集', url, title: url })
      // 异步补全正文，不阻塞
      void extractArticle(url).then((art) => {
        if (art) {
          upsertItem({ source_type: 'manual', source_name: '手动收集', url, title: art.title || url, summary: art.summary, content_text: art.text, content_html: art.html, cover_url: art.image })
          if (art.image) void storeCover(item.id, art.image)
        }
        notifyRefresh()
      }).catch(() => { })
      return item
    }) as never,

    'settings:get': ((key: string) => getSetting(key) ?? '') as never,
    'settings:set': ((key: string, value: string) => setSetting(key, value)) as never,
    'settings:setDbPath': ((newPath: string) => setCustomDbPath(newPath)) as never,
    'settings:getDbPath': (() => getCustomDbPath()) as never,
    'settings:pickDbPath': (async () => {
      const r = await dialog.showOpenDialog(mainWindow!, { title: '选择数据库文件', properties: ['openFile', 'createDirectory'], filters: [{ name: 'SQLite 数据库', extensions: ['db', 'sqlite', 'sqlite3'] }] })
      if (r.canceled || r.filePaths.length === 0) return ''
      return r.filePaths[0]
    }) as never,

    // ===== JSON 配置导出/导入 =====
    'settings:export': (async () => {
      const settings: Record<string, string> = {}
      const rows = getDb().prepare('SELECT key, value FROM settings').all() as Array<{ key: string; value: string }>
      for (const r of rows) { settings[r.key] = r.value }
      const feeds = listFeeds()
      const json = JSON.stringify({ version: 1, exportedAt: new Date().toISOString(), settings, feeds }, null, 2)
      const r = await dialog.showSaveDialog(mainWindow!, { title: '导出 Capybara 配置', defaultPath: 'capybara-config.json', filters: [{ name: 'JSON', extensions: ['json'] }] })
      if (r.canceled || !r.filePath) return false
      await fs.promises.writeFile(r.filePath, json, 'utf-8')
      return true
    }) as never,
    'settings:import': (async () => {
      const r = await dialog.showOpenDialog(mainWindow!, { title: '导入 Capybara 配置', filters: [{ name: 'JSON', extensions: ['json'] }], properties: ['openFile'] })
      if (r.canceled || r.filePaths.length === 0) return { ok: false, error: '已取消' }
      try {
        const raw = await fs.promises.readFile(r.filePaths[0], 'utf-8')
        const data = JSON.parse(raw) as { version?: number; settings?: Record<string, string>; feeds?: Array<{ type: string; name: string; url: string; schedule_min?: number }> }
        if (!data.settings || typeof data.settings !== 'object') return { ok: false, error: '无效的配置格式：缺少 settings 对象' }
        let imported = 0
        for (const [key, value] of Object.entries(data.settings)) {
          if (typeof value !== 'string') continue
          setSetting(key, value)
          imported++
        }
        if (Array.isArray(data.feeds)) {
          for (const f of data.feeds) {
            if (!f.url) continue
            try { addFeed({ type: f.type || 'rss', name: f.name || f.url, url: f.url, schedule_min: f.schedule_min || 120 }) } catch { }
          }
        }
        return { ok: true, imported }
      } catch (e) { return { ok: false, error: (e as Error).message } }
    }) as never,
    // 导入单套阅读配色：仅打开文件对话框并解析校验，不持久化（自定义主题存于渲染端 localStorage）
    'readingTheme:import': (async () => {
      const r = await dialog.showOpenDialog(mainWindow!, {
        title: '导入阅读配色',
        properties: ['openFile'],
        filters: [{ name: 'JSON', extensions: ['json'] }]
      })
      if (r.canceled || r.filePaths.length === 0) return { ok: false, error: '已取消' }
      try {
        const raw = await fs.promises.readFile(r.filePaths[0], 'utf-8')
        const data = JSON.parse(raw) as Record<string, unknown>
        if (!data || typeof data !== 'object') return { ok: false, error: '无效的配色文件：根不是对象' }
        const colors = data.colors
        if (!colors || typeof colors !== 'object') return { ok: false, error: '无效的配色文件：缺少 colors 颜色对象' }
        const safeColors: Record<string, string> = {}
        for (const [k, v] of Object.entries(colors as Record<string, unknown>)) {
          if (typeof v === 'string') safeColors[k] = v
        }
        if (Object.keys(safeColors).length === 0) return { ok: false, error: '无效的配色文件：colors 为空' }
        const name = typeof data.name === 'string' && data.name.trim() ? data.name.trim() : '导入的配色'
        const mode = data.mode === 'light' ? 'light' : 'dark'
        return { ok: true, theme: { name, mode, colors: safeColors } }
      } catch (e) { return { ok: false, error: (e as Error).message } }
    }) as never,
    // 开发者模式：立即开关 DevTools（store 同时持久化 developer_mode 设置）
    'devtools:toggle': (() => {
      if (!mainWindow) return
      if (mainWindow.webContents.isDevToolsOpened()) mainWindow.webContents.closeDevTools()
      else mainWindow.webContents.openDevTools({ mode: 'detach' })
    }) as never,
    'settings:purge': ((days: number, max: number) => purgeOldItems(days, max)) as never,

    // ===== 数据库内省（开发者模式 / 数据查看）：列出表结构与数据，表名白名单防注入 =====
    'db:tables': (() => dbTables()) as never,
    'db:rows': ((table: string, limit: number, offset: number) => dbRows(table, limit, offset)) as never,

    // ===== 刷新诊断：清空验证 / 单源/全量刷新 / 强制刷新 =====
    'diag:snapshot': (() => diagSnapshot()) as never,
    'diag:testPurge': ((days: number, max: number) => diagTestPurge(days, max)) as never,
    'diag:testRefreshOne': (async (id: number) => diagRefreshFeed(id)) as never,
    'diag:testRefreshAll': (async () => diagRefreshAll()) as never,
    'diag:testForceOne': (async (id: number) => forceRefreshFeed(id)) as never,
    'diag:testForceAll': (async () => forceRefreshAll()) as never,

    'boards:list': (() => listBoards()) as never,
    'boards:create': ((name: string) => createBoard(name)) as never,
    'boards:delete': ((id: number) => deleteBoard(id)) as never,
    'boards:cards': ((boardId: number) => listCards(boardId)) as never,
    'boards:addCard': ((c: never) => addCard(c as never)) as never,
    'boards:updateCard': ((id: number, patch: never, sourcePath?: string) => updateCard(id, patch as never, sourcePath)) as never,
    'boards:moveCard': ((id: number, x: number, y: number) => moveCard(id, x, y)) as never,
    'boards:applyLayout': applyBoardLayout as never,
    'boards:deleteCard': ((id: number) => deleteCard(id)) as never,
    'boards:rename': ((id: number, name: string) => renameBoard(id, name)) as never,
    'boards:openFile': ((file: string) => { void shell.openPath(path.join(getAssetsDir(), file)) }) as never,
    'boards:links': ((boardId: number) => listLinks(boardId)) as never,
    'boards:addLink': ((boardId: number, fromId: number, toId: number, label = '') => addLink(boardId, fromId, toId, label)) as never,
    'boards:deleteLink': ((id: number) => deleteLink(id)) as never,
    'boards:updateLink': ((id: number, label: string) => updateLink(id, label)) as never,

    // 链接卡片富预览：轻量抓取 og:title / og:description / og:image
    'boards:fetchLinkPreview': (async (targetUrl: string) => {
      try {
        const u = new URL(targetUrl)
        if (!/^https?:$/.test(u.protocol)) return null
        // 用 net.fetch 抓取 HTML 前 50KB（够解析 meta 标签）
        const resp = await net.fetch(targetUrl, {
          redirect: 'follow',
          headers: { 'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36' }
        })
        if (!resp.ok) return null
        const reader = resp.body?.getReader()
        if (!reader) return null
        let html = ''
        const decoder = new TextDecoder()
        for (let i = 0; i < 10; i++) {
          const { done, value } = await reader.read()
          if (done) break
          html += decoder.decode(value, { stream: true })
          if (html.length > 50_000) break
        }
        reader.cancel()
        // 提取 og / twitter meta
        const pick = (re: RegExp) => html.match(re)?.[1]?.trim() ?? ''
        const title = pick(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)/i)
          || pick(/<meta[^>]+name=["']twitter:title["'][^>]+content=["']([^"']+)/i)
          || pick(/<title[^>]*>([^<]+)<\/title>/i)
        const desc = pick(/<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']+)/i)
          || pick(/<meta[^>]+name=["']description["'][^>]+content=["']([^"']+)/i)
          || pick(/<meta[^>]+name=["']twitter:description["'][^>]+content=["']([^"']+)/i)
        let image = pick(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)/i)
          || pick(/<meta[^>]+name=["']twitter:image["'][^>]+content=["']([^"']+)/i)
        if (image && !/^https?:\/\//i.test(image)) {
          try { image = new URL(image, targetUrl).href } catch { image = '' }
        }
        if (!title && !desc && !image) return null
        return { title, desc: desc.slice(0, 300), image, site: u.hostname }
      } catch { return null }
    }) as never,

    'feeds:importOpml': (async (kind?: MediaKind) => {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: '导入 OPML 订阅源',
        properties: ['openFile'],
        filters: [{ name: 'OPML / XML', extensions: ['opml', 'xml'] }]
      })
      if (res.canceled || !res.filePaths.length) return { added: 0, skipped: 0, total: 0 }
      const xml = fs.readFileSync(res.filePaths[0], 'utf-8')
      const feeds = parseOpml(xml)
      const existing = new Set((listFeeds()).map((f) => f.url))
      const toAdd = feeds.filter((f) => !existing.has(f.url)).map((f) => ({ type: 'rss', name: f.title || f.url, url: f.url, schedule_min: 60, kind: kind ?? 'article' }))
      const added = addFeeds(toAdd)
      const skipped = feeds.length - toAdd.length
      notifyRefresh()
      return { added, skipped, total: feeds.length }
    }) as never,

    // ===== 信源发现（feeds 工作空间迁移）：角色/标签/筛选候选源 + 一键添加 =====
    'discover:roles': (() => discoverRoles()) as never,
    'discover:tags': (() => discoverTags()) as never,
    'discover:feeds': ((opts: Parameters<typeof discoverFeeds>[0]) => discoverFeeds(opts)) as never,
    'discover:add': ((xml_url: string, title: string, kind: MediaKind) => addFeed({ type: 'rss', name: title || xml_url, url: xml_url, schedule_min: 120, kind })) as never,

    // ===== GitHub ★：配置读取/保存/Token 校验/清空缓存（仅访问凭证方式） =====
    'github:config': (() => getGithubConfig()) as never,
    'github:saveConfig': ((patch: { autoSync?: boolean }) => {
      return saveGithubConfig(patch || {})
    }) as never,
    'github:verifyToken': (async (token?: string) => {
      const r = await verifyGithubToken(token)
      if (r.valid && r.login && token === undefined) {
        setSetting('github_auth_login', r.login)
      }
      return r
    }) as never,
    'github:clearStars': (() => {
      const removed = deleteItemsBySource('github')
      setSetting('github_stars_full_synced', '0')
      setSetting('github_last_sync_at', '')
      setSetting('github_last_sync_count', '0')
      setSetting('github_last_sync_error', '')
      notifyRefresh()
      return { removed }
    }) as never,

    // ===== GitHub ★：同步当前访问凭证对应账号的 starred 仓库（增量 / 全量） =====
    'github:fetchStars': (async (arg?: GithubSyncMode | { mode?: GithubSyncMode }) => {
      const mode: GithubSyncMode = typeof arg === 'object' && arg !== null
        ? (arg.mode ?? 'incremental')
        : (arg ?? 'incremental')
      const result = await syncGithubStars({
        mode,
        onProgress: (p) => {
          mainWindow?.webContents.send('github:progress', p)
        }
      })
      notifyRefresh()
      return result
    }) as never,
    // ===== GitHub ★：按需拉取仓库 README（raw Markdown → marked 渲染 → 修相对链接） =====
    'github:fetchReadme': (async (itemId: number) => {
      const item = getItem(itemId)
      if (!item || item.source_type !== 'github') return { html: '' }
      // 从 html_url 提取 owner/repo（清理末尾 .git / query / hash）
      const m = item.url.match(/github\.com\/([^/]+)\/([^/?#]+)/)
      if (!m) return { html: '' }
      const owner = m[1]
      const repo = m[2].replace(/\.git$/i, '')
      const token = getGithubToken()
      try {
        const res = await fetch(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/readme`, {
          headers: githubHeaders(token, 'application/vnd.github.raw+json'), signal: AbortSignal.timeout(15000)
        })
        if (res.status === 404) return { html: '<p style="color:var(--ds-text-secondary)">该仓库暂无 README 文件</p>' }
        if (res.status === 401) return { html: '', error: 'GitHub Token 无效或已过期，请在设置中更新 Token' }
        if (res.status === 403 || res.status === 429) {
          return { html: '', error: token ? 'GitHub API 速率超限，请稍后再试' : 'GitHub 公开 API 速率超限，请在「设置 → GitHub Star」配置 Token' }
        }
        if (!res.ok) return { html: '', error: `拉取 README 失败（HTTP ${res.status}）` }
        // raw 格式直接返回 Markdown 源文本，本地用 marked 渲染（比 GitHub 服务端渲染保留更多结构，可提取目录）
        const md = await res.text()
        let html = ''
        try { html = await marked.parse(md) } catch { html = `<pre>${md.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[c] ?? c))}</pre>` }
        // README 中的相对图片/链接 → 绝对 URL（否则渲染时全挂）
        html = fixRepoRelativeUrls(html, owner, repo)
        // 存入数据库，仅更新 content_html，保留原有 description（content_text）与 author 以维持 FTS 索引完整
        if (html) {
          upsertItem({
            source_type: 'github', source_name: item.source_name, url: item.url,
            title: item.title, author: item.author, summary: item.summary,
            content_html: html, content_text: item.content_text,
            cover_url: item.cover_url, published_at: item.published_at
          })
        }
        return { html }
      } catch (e) {
        return { html: '', error: (e as Error).message || '网络请求失败' }
      }
    }) as never,

    // ===== GitHub ★：访问凭证（Token）状态/写入（safeStorage 加密存储 + 自动校验） =====
    'github:tokenStatus': (() => {
      return { has: hasGithubToken(), login: (getSetting('github_auth_login') || '').trim() }
    }) as never,
    'github:setToken': (async (token: string) => {
      const value = (token || '').trim()
      if (!value) {
        setGithubToken('')
        return { has: false, valid: true, cleared: true }
      }
      // 写入前先校验 Token 有效性，避免保存无效 Token 导致后续同步全部 401
      const verify = await verifyGithubToken(value)
      if (!verify.valid) {
        return { has: hasGithubToken(), valid: false, error: verify.error, rateLimit: verify.rateLimit }
      }
      const prevAuth = (getSetting('github_auth_login') || '').trim()
      setGithubToken(value)
      if (verify.login) {
        setSetting('github_auth_login', verify.login)
        if (prevAuth && prevAuth.toLowerCase() !== verify.login.toLowerCase()) {
          setSetting('github_stars_full_synced', '0')
        }
      }
      return { has: true, valid: true, login: verify.login, rateLimit: verify.rateLimit }
    }) as never,

    // ===== Twitter/X 书签：导入本地导出文件（X API 读取书签需付费凭证，走导入最现实） =====
    'twitter:importBookmarks': (async () => {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: '导入 Twitter / X 书签',
        properties: ['openFile'],
        filters: [{ name: 'JSON / CSV', extensions: ['json', 'csv', 'txt'] }]
      })
      if (res.canceled || !res.filePaths.length) return { added: 0, total: 0 }
      const raw = fs.readFileSync(res.filePaths[0], 'utf-8')
      const tweets = parseTwitterExport(raw)
      let added = 0
      for (const t of tweets) {
        const item = upsertItem({
          source_type: 'x_bookmark', source_name: 'Twitter 书签', url: t.url, title: t.title,
          author: t.author, summary: t.text, content_text: t.text, content_html: t.content_html,
          cover_url: t.cover_url, published_at: t.created_at || new Date().toISOString()
        })
        if (item.changed && t.cover_url) void storeCover(item.id, t.cover_url)
        if (item.changed) added++
      }
      notifyRefresh()
      return { added, total: tweets.length }
    }) as never,

    // ===== X（Twitter）社交卡片本地缓存：批量读取缓存 & 按需补全详情 =====
    'x:getCachedCards': ((tweetIds: string[]) => getCachedXCards(Array.isArray(tweetIds) ? tweetIds : [])) as never,
    'x:fetchCard': (async (tweetId: string, force?: boolean) => fetchAndCacheXCard(tweetId, Boolean(force))) as never,
    'x:cacheState': ((tweetIds: string[]) => getXCacheState(Array.isArray(tweetIds) ? tweetIds : [])) as never,
    'x:fetchBatch': (async (tweetIds: string[]) => fetchAndCacheXCardsBatch(Array.isArray(tweetIds) ? tweetIds : [])) as never,
    'x:markSynced': ((total: number) => markXSyncComplete(Number(total) || 0)) as never,
    // ===== X（Twitter）书签：内置窗口登录 → 会话内抓取书签（免付费 API） =====
    'x:status': (async () => xStatus()) as never,
    'x:login': (async () => {
      const result = await loginX((p) => mainWindow?.webContents.send('x:progress', p))
      await refreshXBrowserSession()
      return result
    }) as never,
    'x:logout': (async () => {
      const result = await logoutX()
      await refreshXBrowserSession()
      return result
    }) as never,
    'x:importBookmarks': (async () => {
      const r = await importXBookmarks((p) => mainWindow?.webContents.send('x:progress', p))
      notifyRefresh()
      return r
    }) as never,
    // ===== X（Twitter）内嵌浏览视图（WebContentsView） =====
    'x-browser:attach': ((bounds: XBrowserBounds, url?: string) => {
      if (!mainWindow || mainWindow.isDestroyed()) return null
      return attachXBrowser(mainWindow, bounds, url)
    }) as never,
    'x-browser:setBounds': ((bounds: XBrowserBounds) => { setXBrowserBounds(bounds); return true }) as never,
    'x-browser:setVisible': ((show: boolean) => { setXBrowserVisible(Boolean(show)); return true }) as never,
    'x-browser:navigate': (async (action: XBrowserAction) => { await navigateXBrowser(action); return true }) as never,
    'x-browser:switchTimeline': (async (tab: XTimelineTab) => { await switchXTimeline(tab); return true }) as never,
    'x-browser:getConfig': (() => getXBrowserConfig()) as never,
    'x-browser:setConfig': ((patch: Partial<XBrowserConfig>) => setXBrowserConfig(patch)) as never,
    'x-browser:history': ((query: string) => listXReadingHistory(typeof query === 'string' ? query : '')) as never,
    'x-browser:clearHistory': (() => clearXReadingHistory()) as never,
    'x-browser:previewPost': ((url: unknown, token: unknown) =>
      mainWindow && !mainWindow.isDestroyed() ? loadXPostPreview(mainWindow, url, token) : undefined) as never,
    'x-browser:closePreview': closeXPostPreview as never,
    'x-browser:showOriginal': ((url: unknown, token: string, bounds: XBrowserBounds) =>
      mainWindow && !mainWindow.isDestroyed() ? showXOriginal(mainWindow, url, token, bounds) : false) as never,
    'x-browser:closeOriginal': closeXOriginal as never,
    'x-browser:blockPostAuthor': ((url: unknown) =>
      mainWindow && !mainWindow.isDestroyed() ? openXPostBlock(mainWindow, url) : undefined) as never,
    'x-browser:collectPost': collectXPost as never,
    'x-browser:revealExport': ((directory: string) => {
      if (directory === xDownloadDirectory()) return shell.openPath(directory)
    }) as never,
    'x-browser:localMute': ((handle: string, muted: boolean) => setXLocalMute(handle, Boolean(muted))) as never,
    'x-browser:restorePost': ((id: string) => restoreXHiddenPost(id)) as never,
    'x-browser:setTheme': ((theme: XThemeVars) => { setXBrowserTheme(theme); return true }) as never,
    'x-browser:syncBookmarks': (async (incremental = true) => {
      const r = await syncXBrowserBookmarks(Boolean(incremental), (p) => mainWindow?.webContents.send('x:progress', p))
      notifyRefresh()
      return r
    }) as never,

    // ===== 浏览器收藏夹 =====
    'bookmarks:tree': rescanAfter(getBookmarkTree) as never,
    'bookmarks:thumbs': cachedThumbs as never,
    'bookmarks:verifyThumb': verifyThumb as never,
    'bookmarks:thumbStatus': thumbStatus as never,
    'bookmarks:pauseThumbs': pauseThumbs as never,
    'bookmarks:prioritize': prioritizeThumbs as never,
    'bookmarks:add': rescanAfter(addWebsite) as never,
    'bookmarks:open': openWebsite as never,
    'bookmarks:edit': rescanAfter(editWebsites) as never,
    'bookmarks:undo': rescanAfter(restoreWebsites) as never,
    'bookmarks:collect': collectWebsites as never,
    'bookmarks:clearRecent': (() => { getDb().exec('UPDATE bookmark_links SET opened_at=0 WHERE opened_at>0') }) as never,
    'bookmarks:thumbRefresh': refreshThumb as never,
    'bookmarks:stats': (() => bookmarkStats()) as never,
    'bookmarks:createFolder': ((parentId: number, title: string) => createBookmarkFolder(parentId, title)) as never,
    'bookmarks:renameFolder': ((id: number, title: string) => renameBookmarkFolder(id, title)) as never,
    'bookmarks:deleteFolder': rescanAfter(deleteBookmarkFolder) as never,
    'bookmarks:moveFolder': ((id: number, newParentId: number) => moveBookmarkFolder(id, newParentId)) as never,
    'bookmarks:listLinks': ((folderId: number) => listBookmarkLinks(folderId)) as never,
    'bookmarks:deleteLink': rescanAfter(deleteBookmarkLink) as never,
    'bookmarks:detectBrowsers': (() => {
      return detectSystemBrowserProfiles()
    }) as never,
    'bookmarks:importFromBrowser': ((opts: { profileId: string; groupByProfile?: boolean }) => {
      const profiles = detectSystemBrowserProfiles()
      const target = profiles.find((p) => p.id === opts?.profileId)
      if (!target) throw new Error('未找到指定的浏览器配置，请重新扫描')
      const prefix = opts?.groupByProfile ? `${target.browserName} - ${target.profileName}` : undefined
      const { bookmarks, failed } = parseChromiumBookmarks(target.bookmarksPath, prefix)
      return { ...persistParsedBookmarks(bookmarks), failed }
    }) as never,
    'bookmarks:import': (async () => {
      const res = await dialog.showOpenDialog(mainWindow!, {
        title: '导入浏览器收藏夹',
        properties: ['openFile'],
        filters: [{ name: 'HTML 书签文件', extensions: ['html', 'htm'] }]
      })
      if (res.canceled || !res.filePaths.length) return { added: 0, total: 0, folders: 0, canceled: true }
      const raw = fs.readFileSync(res.filePaths[0], 'utf-8')
      const stats = { failed: 0 }
      const parsed = parseBookmarkHtml(raw, stats)
      return { ...persistParsedBookmarks(parsed), failed: stats.failed }
    }) as never,

    // ===== LLM 通用客户端 =====
    'llm:providers': (() => LLM_PROVIDERS) as never,
    'llm:config': (() => {
      const cfg = getLlmConfig()
      const provider = LLM_PROVIDERS.find((p) => p.id === cfg.providerId)
      return {
        providerId: cfg.providerId,
        baseUrl: cfg.baseUrl,
        apiKey: cfg.apiKey ? '********' + cfg.apiKey.slice(-4) : '', // 脱敏返回
        model: cfg.model,
        providerLabel: provider?.label ?? '',
        configured: isLlmConfigured(),
      }
    }) as never,
    'llm:saveConfig': ((providerId: string, baseUrl: string, apiKey: string, model: string) => {
      setSetting('llm_provider', providerId)
      const provider = LLM_PROVIDERS.find((p) => p.id === providerId)
      setSetting('llm_base_url', baseUrl || provider?.baseUrl || '')
      setSetting('llm_api_key', apiKey)
      setSetting('llm_model', model || provider?.defaultModel || '')
      return true
    }) as never,
    'llm:test': (async () => {
      try {
        const res = await askLlm('你是一个测试助手', '请回复"OK"')
        return { ok: true, content: res, error: '' }
      } catch (e) {
        return { ok: false, content: '', error: (e as Error).message }
      }
    }) as never,

    // ===== 收藏夹 AI 归类 =====
    'bookmarks:aiClassify': (async () => {
      if (!isLlmConfigured()) return { ok: false, error: 'LLM 未配置，请先在设置中配置 AI 模型', classified: 0 }
      const uncategorized = getUncategorizedBookmarks()
      if (uncategorized.length === 0) return { ok: true, error: '', classified: 0 }

      // 获取现有文件夹树，让 AI 知道已有的分类结构
      const tree = getBookmarkTree()
      const existingCategories = collectFolderPaths(tree, [])

      // 分批处理，每批最多 50 条
      const BATCH = 50
      let totalClassified = 0
      const allUpdates: Array<{ id: number; category: string; folderId: number }> = []

      for (let i = 0; i < uncategorized.length; i += BATCH) {
        const batch = uncategorized.slice(i, i + BATCH)
        const bookmarkList = batch.map((b, idx) => `${idx + 1}. ${b.title} | ${b.url}`).join('\n')

        const systemPrompt = `你是一个书签归类助手。根据书签的标题和 URL，为每个书签分配一个分类目录路径。
规则：
1. 分类路径用 " > " 连接，如 "技术 > 前端" 或 "工具 > 效率"
2. 优先使用已有分类结构（如果适合）
3. 可以创建新分类，但路径不超过 3 层
4. 返回 JSON 数组，每个元素 { "id": 书签ID, "path": "分类路径" }

已有分类结构：
${existingCategories.length > 0 ? existingCategories.join('\n') : '（暂无分类）'}`

        const userPrompt = `请为以下 ${batch.length} 个书签分配分类，返回 JSON 数组：

${bookmarkList}`

        try {
          const result = await askLlmJson<Array<{ id: number; path: string }>>(systemPrompt, userPrompt, { temperature: 0, maxTokens: 4000 })
          for (const item of result) {
            if (!item.id || !item.path) continue
            // 在树中查找或创建该路径对应的文件夹
            const folderId = findOrCreateFolderByPath(item.path)
            allUpdates.push({ id: item.id, category: item.path, folderId })
          }
        } catch (e) {
          console.error('[aiClassify] 批次失败：', (e as Error).message)
          // 继续下一批
        }
      }

      if (allUpdates.length > 0) {
        batchUpdateBookmarkAiCategory(allUpdates)
        totalClassified = allUpdates.length
      }

      return { ok: true, error: '', classified: totalClassified }
    }) as never,

    'sync:backup': (async () => backupWebDAV()) as never
  }
  for (const [channel, fn] of Object.entries(handlers)) {
    // ipcMain.handle 回调首参为 IpcMainInvokeEvent，需剥离后再交给业务函数
    ipcMain.handle(channel, (_e, ...args) => (fn as (...a: unknown[]) => unknown)(...args))
  }
}

app.whenReady().then(() => {
  // 1) 数据库先行（同步、极快），但即便失败也要让窗口打开，避免「整片空白」
  try { initDb() } catch (e) { console.error('[initDb] failed:', (e as Error).message) }
  registerIpc()
  // 注册 board-asset:// 协议，把白板附件目录映射出去供渲染进程加载
  protocol.handle('board-asset', (request) => {
    const u = new URL(request.url)
    // standard scheme 下 file 名在 host 或 pathname 中，取 host + pathname 拼合
    const rel = decodeURIComponent(u.host + u.pathname).replace(/^\/+/, '').replace(/\/+$/, '')
    const assetsDir = getAssetsDir()
    const filePath = path.join(assetsDir, rel)
    // 安全检查：防止目录穿越攻击（../../../etc/passwd）
    if (!filePath.startsWith(assetsDir)) {
      console.error('[board-asset] 路径穿越拦截:', rel)
      return new Response('Forbidden', { status: 403 })
    }
    if (!fs.existsSync(filePath)) {
      console.error('[board-asset] 文件不存在:', filePath)
      return new Response('Not Found', { status: 404 })
    }
    return net.fetch(url.pathToFileURL(filePath).toString())
  })
  // 注册 cover:// 协议，把本地化的封面图目录映射出去（离线可用，修复 #8/#13）
  protocol.handle('cover', (request) => {
    const u = new URL(request.url)
    const rel = decodeURIComponent(u.host + u.pathname).replace(/^\/+/, '').replace(/\/+$/, '')
    const imagesDir = getImagesDir()
    const filePath = path.join(imagesDir, rel)
    if (!filePath.startsWith(imagesDir)) {
      console.error('[cover] 路径穿越拦截:', rel)
      return new Response('Forbidden', { status: 403 })
    }
    if (!fs.existsSync(filePath)) {
      console.error('[cover] 文件不存在:', filePath)
      return new Response('Not Found', { status: 404 })
    }
    return net.fetch(url.pathToFileURL(filePath).toString())
  })
  // 注册 local-path:// 协议：视频/大文件只引用原始路径，不拷贝
  // URL 格式：local-path:///Users/zhangyu/Videos/demo.mp4
  protocol.handle('local-path', (request) => {
    const u = new URL(request.url)
    // standard scheme 下绝对路径在 pathname 中（host 为空）
    const filePath = decodeURIComponent(u.pathname).replace(/^\/+/, '/') // 保留绝对路径开头的 /
    // macOS / Linux 安全检查：不允许访问系统敏感目录
    const blocked = ['/etc/passwd', '/etc/shadow']
    if (blocked.some((b) => filePath === b)) {
      console.error('[local-path] 敏感路径拦截:', filePath)
      return new Response('Forbidden', { status: 403 })
    }
    if (!fs.existsSync(filePath)) {
      console.error('[local-path] 文件不存在:', filePath)
      return new Response('Not Found', { status: 404 })
    }
    return net.fetch(url.pathToFileURL(filePath).toString())
  })
  // Dock 图标须在窗口创建前应用，macOS 冷启动时系统会先读取 bundle 原始 Icon，
  // 若 createWindow() 之后才 setIcon，Dock 可能已经展示默认图标并无法切回
  const savedLogo = getSetting('logo')
  if (savedLogo) {
    try { void applyLogo(savedLogo, false) } catch { /* 旧版本的图标已移除 */ }
  }
  // 2) 窗口先行：保证 UI 永远能打开；次级服务（ingest / scheduler）即便抛错也不再拖垮窗口
  createWindow()
  try {
    startThumbs(
      status => mainWindow?.webContents.send('bookmarks:thumbStatus', status),
      result => mainWindow?.webContents.send('bookmarks:thumbReady', result)
    )
  } catch (e) { console.error('[thumbs] failed:', (e as Error).message) }
  try { startIngestServer() } catch (e) { console.error('[ingest] failed:', (e as Error).message) }
  setSyncProgressListener((s) => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('sources:syncState', s)
  })
  try { startScheduler(notifyRefresh) } catch (e) { console.error('[scheduler] failed:', (e as Error).message) }
  app.on('activate', () => { if (!mainWindow || mainWindow.isDestroyed()) createWindow() })
})

app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })

// 退出前截断 WAL + 停止定时 checkpoint
app.on('before-quit', () => { stopThumbs(); try { flushXCardCache() } catch { /* */ } try { stopWalCheckpoint(); checkpoint() } catch { /* */ } })
