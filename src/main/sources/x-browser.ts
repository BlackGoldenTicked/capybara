import { randomUUID } from 'node:crypto'
import path from 'node:path'
import { BrowserWindow, Menu, WebContentsView, session, shell, type WebContents } from 'electron'
import { getSetting, setSetting, recordXReadingHistory } from '../db'
import { parseXPostCapture, parseXPostLocation } from './x-collection'
import { XTimelineReader } from './x-timeline-reader'
import { openXPostBlock } from './x-post-preview'
import { nativeUpdateButton } from '../../preload/x-timeline-native'
import { attachmentSelection } from '../../shared/x-reader-actions'
import type { TimelinePost, TimelineMedia } from '../../shared/x-timeline'
import { installXReadingEnhancements, type XReadingSettings } from './x-reading-page'
import { X_PARTITION, saveXTweets, importXBookmarks, xStatus, isXBusy, parseXTweet } from './x-auth'

/**
 * 内嵌 X（Twitter）浏览视图控制器（基于 Electron WebContentsView）：
 * - 复用 x-auth.ts 的独立持久化会话分区 persist:capybara-x，登录一次长期保持登录态；
 * - 使用 cssOrigin: 'user' 注入样式（高于 X 动态原子类与行内样式），支持去右侧栏、去广告并自动折叠占位、
 *   加宽正文、跟随 Capybara 明暗与主题配色；
 * - 支持按 @handle 列表自动隐藏指定账号推文（无空白占位）；
 * - 支持在浏览时间线时实时捕获收藏操作并自动写入 X 书签库，以及后台增量自动同步。
 */

const CONFIG_KEY = 'x_browser_config'
const X_HOME_URL = 'https://x.com/home'
const EVENT_PREFIX = '__CAPYBARA_X_EVENT__:' + randomUUID() + ':'
const HIDDEN_POSTS_KEY = 'x_hidden_posts'
const X_CONTROLLER_WORLD = 1001

import {
  DEFAULT_X_BROWSER_CONFIG, DEFAULT_X_BROWSER_STATE, X_NAVIGATION_ITEMS, xImageKey,
  type XBrowserAction, type XBrowserBounds, type XBrowserConfig, type XBrowserState,
  type XCollectionRequest, type XHiddenPost, type XNavigationItem, type XThemeVars, type XTimelineTab
} from '../../shared/x-browser'

let hostWindow: BrowserWindow | null = null
let xView: WebContentsView | null = null
let timelineReader: XTimelineReader | undefined
let visible = false
let lastBounds: XBrowserBounds = { x: 0, y: 0, width: 0, height: 0 }
let styleQueue: Promise<void> = Promise.resolve()
let documentVersion = 0
let styledVersion = -1
let currentTheme: XThemeVars | null = null
let lastReloadedForNightMode: '0' | '2' | null = null
let lastAutoSyncAt = 0
let autoSyncTimer: ReturnType<typeof setInterval> | undefined
let autoSync: ReturnType<typeof importXBookmarks> | undefined

const state = { ...DEFAULT_X_BROWSER_STATE }

function isXUrl(raw: string): boolean {
  const url = URL.parse(raw)
  return url !== null && url.protocol === 'https:' && url.port === '' &&
    ['x.com', 'www.x.com', 'twitter.com', 'www.twitter.com'].includes(url.hostname)
}

function normalizeHandle(raw: string): string {
  const value = raw.trim().replace(/^(?:https:\/\/)?(?:www\.)?(?:x|twitter)\.com\/([a-z0-9_]+)\/?$/i, '$1')
  const handle = value.replace(/^@/, '').toLowerCase()
  return /^[a-z0-9_]{1,15}$/.test(handle) ? handle : ''
}

function normalizeKeywords(values: unknown): string[] {
  if (!Array.isArray(values)) return []
  return [...new Set(values.flatMap((value) => {
    if (typeof value !== 'string') return []
    const word = value.trim().normalize('NFKC').toLowerCase().slice(0, 160)
    return word ? [word] : []
  }))].slice(0, 100)
}

function parseHiddenPost(value: unknown): XHiddenPost | undefined {
  if (!value || typeof value !== 'object' || !('id' in value) ||
      typeof value.id !== 'string' || !/^\d{1,22}$/.test(value.id)) return
  return {
    id: value.id,
    handle: 'handle' in value && typeof value.handle === 'string' ? normalizeHandle(value.handle) : '',
    preview: 'preview' in value && typeof value.preview === 'string' ? value.preview.slice(0, 140) : ''
  }
}

function loadHiddenPosts(): XHiddenPost[] {
  try {
    const value: unknown = JSON.parse(getSetting(HIDDEN_POSTS_KEY) || '[]')
    if (!Array.isArray(value)) return []
    return value.flatMap((row) => {
      const post = parseHiddenPost(row)
      return post ? [post] : []
    })
  } catch {
    return []
  }
}

function saveHiddenPosts(posts: XHiddenPost[]): void {
  setSetting(HIDDEN_POSTS_KEY, JSON.stringify(posts))
  state.hiddenPosts = posts
  timelineReader?.refreshPreferences()
  emitState()
  void pushConfigToPage()
}

export function restoreXHiddenPost(id: string): void {
  const posts = loadHiddenPosts()
  const next = posts.filter((post) => post.id !== id)
  if (next.length !== posts.length) saveHiddenPosts(next)
}

function normalizeNavigationItems(value: unknown): XNavigationItem[] {
  if (!Array.isArray(value)) return []
  return [...new Set(value.filter((item): item is XNavigationItem =>
    typeof item === 'string' && Object.hasOwn(X_NAVIGATION_ITEMS, item)
  ))]
}

export function getXBrowserConfig(): XBrowserConfig {
  try {
    const raw = getSetting(CONFIG_KEY)
    if (!raw) return { ...DEFAULT_X_BROWSER_CONFIG }
    const parsed = JSON.parse(raw) as Partial<XBrowserConfig>
    const muted = Array.isArray(parsed.mutedAccounts)
      ? [...new Set(parsed.mutedAccounts.map((h) => normalizeHandle(String(h))).filter(Boolean))]
      : []
    const width = typeof parsed.contentWidth === 'number' && Number.isFinite(parsed.contentWidth)
      ? Math.min(960, Math.max(600, Math.round(parsed.contentWidth)))
      : DEFAULT_X_BROWSER_CONFIG.contentWidth
    return {
      hideNavigation: parsed.hideNavigation ?? DEFAULT_X_BROWSER_CONFIG.hideNavigation,
      hiddenNavigationItems: normalizeNavigationItems(parsed.hiddenNavigationItems),
      hideFloatingGrok: parsed.hideFloatingGrok === true,
      hideFloatingChat: parsed.hideFloatingChat === true,
      hideSidebar: parsed.hideSidebar ?? DEFAULT_X_BROWSER_CONFIG.hideSidebar,
      hideAds: parsed.hideAds ?? DEFAULT_X_BROWSER_CONFIG.hideAds,
      widenContent: parsed.widenContent ?? DEFAULT_X_BROWSER_CONFIG.widenContent,
      contentWidth: width,
      readerColumns: parsed.readerColumns === 2 ? 2 : 1,
      followTheme: parsed.followTheme ?? DEFAULT_X_BROWSER_CONFIG.followTheme,
      mutedAccounts: muted,
      autoImportBookmarks: parsed.autoImportBookmarks ?? DEFAULT_X_BROWSER_CONFIG.autoImportBookmarks,
      quietMetrics: parsed.quietMetrics === true,
      showReadVelocity: parsed.showReadVelocity === true,
      readVelocityDensity: parsed.readVelocityDensity === 'standard' ? 'standard' : 'compact',
      mutedKeywords: normalizeKeywords(parsed.mutedKeywords),
      hideComposer: parsed.hideComposer === true,
      keepReadingHistory: parsed.keepReadingHistory !== false
    }
  } catch {
    return { ...DEFAULT_X_BROWSER_CONFIG }
  }
}

export function setXBrowserConfig(patch: Partial<XBrowserConfig>): XBrowserConfig {
  const prev = getXBrowserConfig()
  const next: XBrowserConfig = {
    ...prev,
    ...patch
  }
  if (Array.isArray(next.mutedAccounts)) {
    next.mutedAccounts = [...new Set(next.mutedAccounts.map((h) => normalizeHandle(String(h))).filter(Boolean))]
  }
  next.readerColumns = next.readerColumns === 2 ? 2 : 1
  next.hiddenNavigationItems = normalizeNavigationItems(next.hiddenNavigationItems)
  next.readVelocityDensity = next.readVelocityDensity === 'standard' ? 'standard' : 'compact'
  next.mutedKeywords = normalizeKeywords(next.mutedKeywords)
  next.contentWidth = Math.min(960, Math.max(600, Math.round(Number(next.contentWidth) || DEFAULT_X_BROWSER_CONFIG.contentWidth)))
  setSetting(CONFIG_KEY, JSON.stringify(next))
  if (patch.readerColumns !== undefined && Object.keys(patch).length === 1) {
    timelineReader?.useCards(true)
    return next
  }
  if (patch.readerColumns !== undefined) timelineReader?.useCards()
  else timelineReader?.refreshPreferences()
  scheduleApplyStyles()
  void pushConfigToPage()
  return next
}

export function setXLocalMute(raw: unknown, muted: boolean): string[] {
  const handle = typeof raw === 'string' ? normalizeHandle(raw) : ''
  if (!handle) throw new Error('无效的 X 用户名')
  const { mutedAccounts } = getXBrowserConfig()
  if (muted === mutedAccounts.includes(handle)) return mutedAccounts
  const next = muted ? [handle, ...mutedAccounts] : mutedAccounts.filter((entry) => entry !== handle)
  setXBrowserConfig({ mutedAccounts: next })
  if (hostWindow && !hostWindow.isDestroyed()) {
    hostWindow.webContents.send('x-browser:localMute', { handle, muted, accounts: next })
  }
  return next
}

function requestXCollection(request: XCollectionRequest): void {
  if (visible && hostWindow && !hostWindow.isDestroyed()) hostWindow.webContents.send('x-browser:collect', request)
}

function emitState(): void {
  if (!hostWindow || hostWindow.isDestroyed()) return
  hostWindow.webContents.send('x-browser:state', { ...state })
}

async function refreshLoginState(): Promise<void> {
  const view = xView
  const status = await xStatus()
  if (!view || view !== xView) return
  if (state.loggedIn === status.loggedIn && state.handle === status.handle) return
  Object.assign(state, status)
  timelineReader?.authenticate(status.loggedIn ? status.handle || 'authenticated-session' : '')
  emitState()
}

export async function refreshXBrowserSession(): Promise<void> {
  if (!xView || xView.webContents.isDestroyed()) return
  await refreshLoginState()
  xView?.webContents.reload()
}

export async function syncXBrowserBookmarks(incremental: boolean, onProgress: Parameters<typeof importXBookmarks>[0]) {
  if (autoSync) {
    if (incremental) return autoSync
    await autoSync.catch(() => {})
  }
  const result = await importXBookmarks(onProgress, { incremental })
  lastAutoSyncAt = Date.now()
  return result
}

async function maybeTriggerAutoSync(): Promise<void> {
  const host = hostWindow
  if (!host || !visible || !state.loggedIn || !getXBrowserConfig().autoImportBookmarks || autoSync || isXBusy()) return
  if (Date.now() - lastAutoSyncAt < 10 * 60 * 1000) return

  lastAutoSyncAt = Date.now()
  autoSync = importXBookmarks(progress => {
    if (!host.isDestroyed()) host.webContents.send('x:progress', progress)
  }, { incremental: true, silent: true })
  try {
    const { added, updated } = await autoSync
    if ((added || updated) && !host.isDestroyed()) {
      host.webContents.send('sources:updated')
      host.webContents.send('x-browser:bookmarkAdded', { added, batch: true })
    }
  } catch {
    // 下一次定时同步时重试
  } finally {
    autoSync = undefined
  }
}

/** 每个文档只插入一次样式，由根元素上的设置开关控制。 */
const X_PAGE_CSS = `
  html:has(#capybara-x-reader:not([hidden])) { scrollbar-width: none !important; }

  [data-capybara-hidden], html[data-capybara-quiet] :is([data-capybara-metric-action], [data-capybara-read-velocity]) { display: none !important; }

  [data-capybara-post-action], [data-capybara-read-velocity] {
    border: 0;
    background: transparent;
    color: inherit;
    font: inherit;
    font-size: 12px;
    opacity: .7;
    white-space: nowrap;
  }
  [data-capybara-post-action] {
    cursor: pointer !important;
    padding: 4px 6px !important;
    font-size: 12px !important;
    opacity: .65 !important;
  }
  [data-capybara-read-velocity] {
    display: block !important;
    inline-size: fit-content !important;
    max-inline-size: 100% !important;
    align-self: start !important;
    margin-block: 3px 0 !important;
    padding: 1px 4px !important;
    font-size: 11px !important;
    line-height: 1.25 !important;
    white-space: nowrap !important;
    font-variant-numeric: tabular-nums;
  }
  [data-capybara-read-velocity="compact"] { font-size: 10px !important; opacity: .6 !important; }
  [data-capybara-hide-post], [data-capybara-collect-menu] {
    border: 0 !important;
    background: transparent;
    color: inherit !important;
    cursor: pointer !important;
    font: inherit !important;
    text-align: start !important;
    padding: 12px 16px !important;
    width: 100% !important;
  }
  [data-capybara-post-action]:is(:hover, :focus-visible), :is([data-capybara-hide-post], [data-capybara-collect-menu]):is(:hover, :focus-visible) {
    opacity: 1 !important;
    background: color-mix(in srgb, currentColor 8%, transparent) !important;
  }

  html[data-capybara-hide-navigation] [data-capybara-navigation],
  html[data-capybara-hide-navigation] [data-capybara-navigation] * {
    visibility: hidden !important;
    pointer-events: none !important;
  }
  [data-capybara-nav-sized] { min-inline-size: var(--capybara-nav-width) !important; }
  [data-capybara-nav-hidden],
  html[data-capybara-hide-sidebar] :is([data-testid="sidebarColumn"], [data-capybara-sidebar]),
  html[data-capybara-hide-grok] [data-capybara-floating="grok"],
  html[data-capybara-hide-chat] [data-capybara-floating="chat"] {
    display: none !important;
  }

  html[data-capybara-hide-sidebar] [data-capybara-feed-grid] {
    grid-template-columns: minmax(0, 1fr) !important;
  }

  html:is([data-capybara-hide-sidebar], [data-capybara-widen]) :is(
    [data-capybara-navigation-grid], [data-capybara-feed-grid], [data-capybara-feed-wrapper]
  ) {
    min-width: 0 !important;
    width: 100% !important;
    max-width: 100% !important;
  }

  html[data-capybara-widen] :is([data-testid="primaryColumn"], [data-capybara-feed]) {
    flex: 0 1 var(--capybara-feed-width, 760px) !important;
    width: var(--capybara-feed-width, 760px) !important;
    max-width: 100% !important;
    min-width: 0 !important;
  }

  html[data-capybara-widen] [data-capybara-feed-content] {
    width: 100% !important;
    max-width: 100% !important;
  }

  html[data-capybara-widen]:not([data-capybara-hide-sidebar]) [data-capybara-feed-grid="split"] {
    grid-template-columns: minmax(0, var(--capybara-feed-width, 760px)) minmax(0, auto) !important;
  }

  html[data-capybara-hide-sidebar] :is([data-testid="primaryColumn"], [data-capybara-feed]) {
    margin-inline: auto !important;
  }

  html[data-capybara-hide-composer] [data-capybara-composer] { display: none !important; }

  html[data-capybara-theme="dark"] { color-scheme: dark !important; }
  html[data-capybara-theme="light"] { color-scheme: light !important; }
  html[data-capybara-theme],
  html[data-capybara-theme] :is(body, #react-root, main, header[role="banner"], [data-testid="primaryColumn"], .r-kemksi, .r-14lw9ot, .r-yfoy6g) {
    background-color: var(--capybara-x-background) !important;
  }
  html[data-capybara-theme] :is([data-testid="primaryColumn"], [data-testid="cellInnerDiv"] > div > div, .r-1kqtdi0, .r-2sztyj, .r-1efd50x) {
    border-color: var(--capybara-x-border) !important;
  }
`

async function setNightModeCookie(target: '0' | '2'): Promise<void> {
  try {
    const ses = session.fromPartition(X_PARTITION)
    await ses.cookies.set({
      url: 'https://x.com',
      name: 'night_mode',
      value: target,
      domain: '.x.com',
      path: '/',
      secure: true,
      sameSite: 'no_restriction'
    })
  } catch { /* ignore */ }
}

/** 检测 X 页面当前实际渲染的明暗模式与 Capybara 主题是否一致；不一致时设置 night_mode 并单次刷新 */
async function ensureNativeNightModeMatches(wc: WebContents): Promise<void> {
  if (wc.isDestroyed()) return
  const cfg = getXBrowserConfig()
  if (!cfg.followTheme || !currentTheme) return
  if (wc.isLoading() || !isXUrl(wc.getURL())) return

  const target: '0' | '2' = currentTheme.isDark ? '2' : '0'
  await setNightModeCookie(target)

  try {
    // 通过 X 自身设置的 body 文字颜色亮度判断 X 当前处于深色还是浅色（不受我们背景 CSS 覆盖影响）
    const isPageDark = await wc.executeJavaScript(`(() => {
      const m = (document.cookie || '').match(/(?:^|;\\s*)night_mode=(\\d)/);
      const htmlColor = getComputedStyle(document.documentElement).colorScheme || '';
      const txtEl = document.querySelector('[data-testid="primaryColumn"] span') || document.body;
      const rgb = (getComputedStyle(txtEl).color || '').match(/\\d+/g);
      if (rgb && rgb.length >= 3) {
        const lum = 0.299 * Number(rgb[0]) + 0.587 * Number(rgb[1]) + 0.114 * Number(rgb[2]);
        return lum > 128;
      }
      return htmlColor.includes('dark') || (m ? m[1] !== '0' : false);
    })()`) as boolean

    // Cards already use the app palette. A native theme reload would discard their reading position.
    if (!timelineReader?.hasCards() && Boolean(isPageDark) !== currentTheme.isDark && lastReloadedForNightMode !== target) {
      lastReloadedForNightMode = target
      wc.reload()
    }
  } catch { /* ignore */ }
}

function scheduleApplyStyles(): void {
  styleQueue = styleQueue.then(async () => {
    const wc = xView?.webContents
    const version = documentVersion
    if (!wc || wc.isDestroyed() || !isXUrl(wc.getURL()) || styledVersion === version) return
    await wc.insertCSS(X_PAGE_CSS, { cssOrigin: 'user' })
    if (version === documentVersion) styledVersion = version
  }).catch(() => {})
}

function executeController(wc: WebContents, code: string): Promise<unknown> {
  return wc.executeJavaScriptInIsolatedWorld(X_CONTROLLER_WORLD, [{ code }])
}

/** 注入页面内的实时控制器脚本：广告检测、屏蔽账号过滤、收藏捕获、Tab 状态上报 */
function buildControllerScript(cfg: XBrowserConfig): string {
  const settings: XReadingSettings & Omit<XBrowserConfig, keyof XReadingSettings> = {
    ...cfg,
    hiddenPostIds: state.hiddenPosts.map((post) => post.id)
  }
  const cfgJson = JSON.stringify(settings)
  const themeJson = JSON.stringify(cfg.followTheme ? currentTheme : null)
  return `(() => {
    const PREFIX = ${JSON.stringify(EVENT_PREFIX)};
    const emit = (payload) => {
      try { console.info(PREFIX + JSON.stringify(payload)); } catch {}
    };

    const settings = ${cfgJson};
    const theme = ${themeJson};
    const root = document.documentElement;
    root.toggleAttribute('data-capybara-hide-navigation', settings.hideNavigation);
    root.toggleAttribute('data-capybara-hide-sidebar', settings.hideSidebar);
    root.toggleAttribute('data-capybara-hide-grok', settings.hideFloatingGrok);
    root.toggleAttribute('data-capybara-hide-chat', settings.hideFloatingChat);
    root.toggleAttribute('data-capybara-widen', settings.widenContent);
    root.toggleAttribute('data-capybara-quiet', settings.quietMetrics);
    root.toggleAttribute('data-capybara-hide-composer', settings.hideComposer);
    root.style.setProperty('--capybara-feed-width', settings.contentWidth + 'px');
    if (theme) {
      root.setAttribute('data-capybara-theme', theme.isDark ? 'dark' : 'light');
      root.style.setProperty('--capybara-x-background', theme.bgPrimary);
      root.style.setProperty('--capybara-x-border', theme.borderColor);
    } else {
      root.removeAttribute('data-capybara-theme');
    }
    window.__capybaraXCfg = settings;
    if (window.__capybaraXRescan) {
      window.__capybaraXRescan();
      return;
    }

    const reading = (${installXReadingEnhancements.toString()})(emit);
    window.__capybaraXProbeMedia = reading.probeMedia;
    let active = ${visible};
    window.__capybaraXSetActive = (show) => {
      active = show;
      if (active) scan();
      else {
        reading.setHistoryEnabled(false);
        document.querySelectorAll('video').forEach((video) => video.pause());
      }
    };
    const AD_LABELS = new Set(['Ad', 'Promoted', '广告', '廣告', '推广', '推廣', 'プロモーション', 'Anuncio', 'Publicité', 'Anzeige', 'Sponsored']);
    const TWEET = '[data-testid="tweet"], [role="article"], article:not([role="none"])';
    const CELL = '[data-testid="cellInnerDiv"], [role="listitem"], li';

    function getHomeTabs() {
      if (!/^\\/home\\/?$/.test(location.pathname)) return {};
      const groups = document.querySelectorAll('[role="tablist"]');
      let fallback;
      for (const group of groups) {
        if (group.closest('[role="dialog"], header[role="banner"]')) continue;
        const tabs = [...group.querySelectorAll('[role="tab"]')];
        if (tabs.length < 2) continue;
        const label = (tab) => (tab.getAttribute('aria-label') || tab.textContent || '').replace(/\\s+/g, ' ').trim();
        const recommended = tabs.find((tab) => /^(For you|为你推荐|為你推薦|推薦|おすすめ|Para ti|Pour vous)$/i.test(label(tab)));
        const following = tabs.find((tab) => /^(Following|正在关注|正在關注|关注|關注中|フォロー中|Siguiendo|Abonnements)$/i.test(label(tab)));
        if (recommended && following) return { 'for-you': recommended, following };
        if (!fallback && group.closest('main, [role="main"], [data-testid="primaryColumn"]')) {
          fallback = { 'for-you': tabs[0], following: tabs[1] };
        }
      }
      return fallback || {};
    }

    const navigationWidths = new WeakMap();
    function markNavigation(branch) {
      const hidden = new Set(window.__capybaraXCfg.hiddenNavigationItems);
      if (!hidden.size && !navigationWidths.has(branch)) return;
      if (!hidden.size || navigationWidths.get(branch) !== innerWidth) {
        branch.removeAttribute('data-capybara-nav-sized');
        branch.querySelectorAll('[data-capybara-nav-hidden]').forEach((item) => item.removeAttribute('data-capybara-nav-hidden'));
        if (hidden.size) {
          branch.style.setProperty('--capybara-nav-width', branch.getBoundingClientRect().width + 'px');
          branch.setAttribute('data-capybara-nav-sized', '');
          navigationWidths.set(branch, innerWidth);
        } else {
          navigationWidths.delete(branch);
        }
      }
      const paths = {
        '/': 'logo', '/home': 'home', '/explore': 'explore', '/search': 'explore',
        '/notifications': 'notifications', '/messages': 'chat', '/i/chat': 'chat',
        '/i/calls': 'calls', '/i/grok': 'grok', '/i/history': 'history', '/i/bookmarks': 'bookmarks',
        '/i/lists': 'lists', '/i/communities': 'communities', '/i/premium_sign_up': 'premium',
        '/i/premium': 'premium', '/i/verified-orgs-signup': 'verified',
        '/compose/articles': 'articles', '/i/jf/creators/studio': 'studio', '/compose/post': 'compose',
        '/i/flow/compose': 'compose'
      };
      for (const item of branch.querySelectorAll('a[href], button, [role="button"]')) {
        const href = item.getAttribute('href');
        const pathname = href && URL.parse(href, location.href)?.pathname;
        const label = item.getAttribute('aria-label') || item.getAttribute('title') || '';
        const testId = item.getAttribute('data-testid') || '';
        let key = pathname && paths[pathname];
        if (/logo/i.test(testId) || (pathname === '/home' && /^(X|Twitter)$/i.test(label.trim()))) key = 'logo';
        if (/Profile_Link/i.test(testId) || /^(Profile|个人资料|個人資料)$/i.test(label)) key = 'profile';
        if (/AppTabBar_More_Menu/i.test(testId) || /^(More|More menu items|更多|更多菜单项|更多選單項目)$/i.test(label)) key = 'more';
        if (/SideNav_NewTweet_Button/i.test(testId)) key = 'compose';
        item.toggleAttribute('data-capybara-nav-hidden', Boolean(key && hidden.has(key)));
      }
    }

    function markFloatingControls(main) {
      for (const button of document.querySelectorAll('button[aria-label], [role="button"][aria-label], [data-testid*="Grok"], [data-testid*="DMDrawer"]')) {
        if (button.closest('[data-capybara-navigation], [data-capybara-sidebar], [data-testid="sidebarColumn"]') ||
            main.contains(button) || button.closest('[role="dialog"]')) continue;
        const label = (button.getAttribute('aria-label') || '').trim();
        const testId = button.getAttribute('data-testid') || '';
        const grok = /^(?:(?:Open|Expand) |(?:打开|展开|開啟|展開)\\s*)?Grok$/i.test(label) || /Grok(?:Drawer|Button)/i.test(testId);
        const chat = /^(?:Chat|Messages|Open Chat|Expand Messages|聊天|私信|私訊|打开聊天|展开聊天|展开私信)$/i.test(label) || /DMDrawer/i.test(testId);
        if (!grok && !chat) continue;
        let float = button;
        while (float && float !== document.body && getComputedStyle(float).position !== 'fixed') float = float.parentElement;
        if (float && float !== document.body) {
          // 两个圆形入口共用一个固定层。标记各自的外壳，连同背景与阴影一起隐藏。
          let target = button;
          for (let parent = button.parentElement; parent && parent !== float; parent = parent.parentElement) {
            if (parent.querySelectorAll('button, [role="button"]').length > 1) break;
            const css = getComputedStyle(parent);
            const width = Number.parseFloat(css.width);
            const height = Number.parseFloat(css.height);
            const radius = Number.parseFloat(css.borderTopLeftRadius);
            if (width <= 110 && height <= 140 && (radius >= 12 || css.boxShadow !== 'none')) target = parent;
          }
          if (float.querySelectorAll('button, [role="button"]').length <= 1) target = float;
          target.setAttribute('data-capybara-floating', grok ? 'grok' : 'chat');
        }
      }
    }

    function markLayout(article) {
      const homeTab = getHomeTabs()['for-you'];
      const main = homeTab?.closest('main, [role="main"]') || document.querySelector('main, [role="main"]');
      if (!main) return;
      const primary = main.querySelector('[data-testid="primaryColumn"]') || main;
      primary.setAttribute('data-capybara-feed', '');
      for (let parent = primary.parentElement; parent && parent !== main && main.contains(parent); parent = parent.parentElement) {
        parent.setAttribute('data-capybara-feed-wrapper', '');
      }

      const list = article?.closest('ul, [role="list"]');
      for (let parent = list; parent && parent !== primary && primary.contains(parent); parent = parent.parentElement) {
        parent.setAttribute('data-capybara-feed-content', '');
      }

      const menu = document.querySelector('[data-testid="AppTabBar_Home_Link"], nav a[href="/home"]');
      const nav = menu?.closest('nav, header, [role="banner"]');
      if (nav && !main.contains(nav)) {
        let branch = nav;
        while (branch.parentElement && !branch.parentElement.contains(main)) branch = branch.parentElement;
        branch.setAttribute('data-capybara-navigation', '');
        const layout = branch.parentElement;
        if (getComputedStyle(layout).display.includes('grid')) {
          layout.setAttribute('data-capybara-navigation-grid', '');
        }
        markNavigation(branch);
      }

      const grid = main.parentElement;
      if (getComputedStyle(grid).display.includes('grid')) {
        const sidebar = [...grid.children].find((child) => child !== main &&
          (child.matches('aside, [role="complementary"]') ||
            child.querySelector('aside, [role="complementary"], form[role="search"], [data-testid="sidebarColumn"]')));
        if (sidebar) sidebar.setAttribute('data-capybara-sidebar', '');
        grid.setAttribute('data-capybara-feed-grid', sidebar ? 'split' : 'single');
      }
      if (window.__capybaraXCfg.hideFloatingGrok || window.__capybaraXCfg.hideFloatingChat) markFloatingControls(main);
    }

    function markComposer() {
      if (!/^\\/home\\/?$/.test(location.pathname)) return;
      const field = document.querySelector('main [data-testid="tweetTextarea_0"], main [role="textbox"][contenteditable="true"]');
      if (!field || field.closest(TWEET)) return;
      const root = field.closest('form, [role="form"]');
      if (root) {
        root.setAttribute('data-capybara-composer', '');
        return;
      }
      for (let parent = field.parentElement; parent && !parent.matches('main, [data-testid="primaryColumn"]'); parent = parent.parentElement) {
        const submit = [...parent.querySelectorAll('button')].some((button) =>
          button.matches('[data-testid="tweetButtonInline"]') || /^(Post|Tweet|发帖|發帖)$/i.test(button.textContent.trim()));
        if (submit && !parent.querySelector(TWEET)) {
          parent.setAttribute('data-capybara-composer', '');
          break;
        }
      }
    }

    function isAdCell(cell) {
      if (cell.querySelector('[data-testid="placementTracking"], [data-testid="promotedIndicator"], a[href*="/i/ads"], a[href*="quick_promote_web"]')) {
        return true;
      }
      const article = cell.matches(TWEET + ', article') ? cell : cell.querySelector(TWEET);
      if (!article) return false;

      // 检查 div[dir="ltr"] 与 span（div[dir="ltr"] 可合并拆分后的子 span 如 <span>A</span><span>d</span>）
      const nodes = article.querySelectorAll('a, div[dir="ltr"], span');
      if ([...article.querySelectorAll('a[href*="twclid="]')].some((a) => !a.closest('[data-testid="tweetText"]'))) return true;
      for (const el of nodes) {
        if (el.closest('[data-testid="tweetText"], [data-testid="User-Name"]')) continue;
        const txt = (el.getAttribute('aria-label') || el.textContent || '').trim();
        if (!txt || txt.length > 100) continue;
        if (AD_LABELS.has(txt) || /^(?:来自|來自).+的(?:广告|廣告)$|^Ad from /i.test(txt) || /^Promoted by\\s/i.test(txt) || /^由.+推广/.test(txt)) {
          return true;
        }
      }

      // 首页时间线中正常推文都带 <time>，无 <time> 且顶部右侧出现广告标识时直接判定为广告
      if (!article.querySelector('time')) {
        const caret = article.querySelector('[data-testid="caret"]');
        const topRow = caret && caret.closest('div')?.parentElement;
        if (topRow) {
          const rowTxt = (topRow.textContent || '').trim();
          if (/\\bAd\\b|Promoted|广告|推广/.test(rowTxt)) return true;
        }
      }
      return false;
    }

    function extractHandles(article) {
      const handles = new Set();
      // 1. 直接从 [data-testid="User-Name"] 文本提取 @handle（最稳妥，不依赖 href 结构）
      article.querySelectorAll('[data-testid="User-Name"]').forEach((el) => {
        const txt = el.textContent || '';
        const matches = txt.matchAll(/@([A-Za-z0-9_]{1,20})/g);
        for (const m of matches) handles.add(m[1].toLowerCase());
        el.querySelectorAll('a[href^="/"]').forEach((a) => {
          const m = (a.getAttribute('href') || '').match(/^\\/([A-Za-z0-9_]{1,20})$/);
          if (m) handles.add(m[1].toLowerCase());
        });
      });
      // 新版 X 的作者链接不再带 User-Name 标记。
      article.querySelectorAll('a[href^="/"][aria-label]').forEach((a) => {
        const href = (a.getAttribute('href') || '').match(/^\\/([a-z0-9_]{1,15})$/i);
        if (href && (a.getAttribute('aria-label') || '').trim().toLowerCase() === '@' + href[1].toLowerCase()) {
          handles.add(href[1].toLowerCase());
        }
      });
      // 2. 从状态链接 /handle/status/123 提取
      article.querySelectorAll('a[href*="/status/"]').forEach((a) => {
        const m = (a.getAttribute('href') || '').match(/^\\/([A-Za-z0-9_]{1,20})\\/status\\//);
        if (m) handles.add(m[1].toLowerCase());
      });
      // 3. 转推者（socialContext）
      const ctx = article.querySelector('[data-testid="socialContext"]');
      if (ctx) {
        const ctxLink = ctx.closest('a[href^="/"]') || ctx.querySelector('a[href^="/"]');
        if (ctxLink) {
          const m = (ctxLink.getAttribute('href') || '').match(/^\\/([A-Za-z0-9_]{1,20})$/);
          if (m) handles.add(m[1].toLowerCase());
        }
      }
      return handles;
    }

    function extractTweetFromArticle(article) {
      const timeEl = article.querySelector('time');
      const link = (timeEl && timeEl.closest('a')) || article.querySelector('a[href*="/status/"]');
      if (!link) return null;
      const m = (link.getAttribute('href') || '').match(/^\\/([A-Za-z0-9_]+)\\/status\\/(\\d+)/);
      if (!m) return null;
      const textEl = article.querySelector('[data-testid="tweetText"]');
      const nameEl = article.querySelector('[data-testid="User-Name"]');
      const imgEl = article.querySelector('img[src*="pbs.twimg.com/media"]')
        || article.querySelector('img[src*="pbs.twimg.com/ext_tw_video_thumb"]')
        || article.querySelector('img[src*="pbs.twimg.com/amplify_video_thumb"]');
      return {
        url: 'https://x.com/' + m[1] + '/status/' + m[2],
        handle: m[1],
        name: nameEl ? (nameEl.innerText || '').split('\\n')[0] : '',
        text: textEl ? (textEl.innerText || '') : '',
        created_at: timeEl ? (timeEl.getAttribute('datetime') || '') : '',
        cover: imgEl ? (imgEl.getAttribute('src') || '') : ''
      };
    }

    function detectActiveTimeline() {
      const tabs = getHomeTabs();
      return Object.keys(tabs).find((tab) => tabs[tab].getAttribute('aria-selected') === 'true') || 'other';
    }

    window.__capybaraXSelectTimeline = (tab, click) => {
      const target = getHomeTabs()[tab];
      if (!target) return 'missing';
      if (target.getAttribute('aria-selected') === 'true') return 'selected';
      if (!click) return 'pending';
      target.click();
      return getHomeTabs()[tab]?.getAttribute('aria-selected') === 'true' ? 'selected' : 'clicked';
    };

    function readSelfHandle() {
      const el = document.querySelector('[data-testid="SideNav_AccountSwitcher_Button"], [aria-label="账号菜单"], [aria-label="Account menu"]');
      if (!el) return '';
      const m = (el.innerText || '').match(/@([A-Za-z0-9_]{1,20})/);
      return m ? m[1] : '';
    }

    function setCellHidden(cell, reason) {
      if (reason) cell.setAttribute('data-capybara-hidden', reason);
      else cell.removeAttribute('data-capybara-hidden');
    }

    let lastStatsSig = '';
    function scan() {
      if (!active) return;
      const cfg = window.__capybaraXCfg;
      reading.setHistoryEnabled(active && !document.getElementById('capybara-x-reader') && cfg.keepReadingHistory && document.visibilityState === 'visible' && /^\\/home\\/?$/.test(location.pathname));
      if (cfg.hideComposer) markComposer();
      const mutedSet = new Set((cfg.mutedAccounts || []).map((h) => String(h).replace(/^@+/, '').toLowerCase()).filter(Boolean));
      const articles = [...document.querySelectorAll(TWEET)]
        .filter((article) => !article.parentElement.closest(TWEET))
        .flatMap((article) => {
          const cards = [...article.querySelectorAll('article[role="none"]')]
            .filter((card) => !card.parentElement.closest('article[role="none"]'));
          return cards.length ? cards : [article];
        });
      markLayout(articles[0]);
      const cells = new Map();
      for (const article of articles) {
        const cell = article.closest(CELL) || article;
        const group = cells.get(cell) || [];
        group.push(article);
        cells.set(cell, group);
      }
      let hiddenAds = 0;
      let hiddenMuted = 0;
      let hiddenKeywords = 0;
      let hiddenManual = 0;

      for (const [cell, group] of cells) {
        if (!group.includes(cell)) setCellHidden(cell, '');
        for (const article of group) {
          const target = group.length === 1 ? cell : article;
          let reason = '';
          if (cfg.hideAds && isAdCell(target)) reason = 'ad';
          if (!reason && mutedSet.size) {
            const handles = extractHandles(article);
            if ([...handles].some((handle) => mutedSet.has(handle))) reason = 'muted';
          }
          if (!reason) reason = reading.decorate(article, cfg);

          if (target !== article) setCellHidden(article, '');
          setCellHidden(target, reason);
          if (reason === 'ad') hiddenAds++;
          else if (reason === 'muted') hiddenMuted++;
          else if (reason === 'keyword') hiddenKeywords++;
          else if (reason === 'manual') hiddenManual++;
        }
      }
      reading.refreshMenu();

      const activeTimeline = detectActiveTimeline();
      const handle = readSelfHandle();
      const sig = hiddenAds + ':' + hiddenMuted + ':' + hiddenKeywords + ':' + hiddenManual + ':' + activeTimeline + ':' + handle;
      if (sig !== lastStatsSig) {
        lastStatsSig = sig;
        emit({ type: 'stats', hiddenAds, hiddenMuted, hiddenKeywords, hiddenManual, activeTimeline, handle });
      }
    }

    window.__capybaraXRescan = scan;

    if (!window.__capybaraXInstalled) {
      window.__capybaraXInstalled = true;
      let rafId = 0;
      const scheduleScan = () => {
        if (!active || rafId) return;
        rafId = requestAnimationFrame(() => {
          rafId = 0;
          scan();
        });
      };

      const mo = new MutationObserver(scheduleScan);
      mo.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-selected', 'data-testid', 'aria-expanded', 'role']
      });

      // 等待 X 将对应推文的按钮切换为「移除书签」，再写入本地库
      document.addEventListener('click', (e) => {
        const cfg = window.__capybaraXCfg || {};
        if (!cfg.autoImportBookmarks) return;
        const target = e.target;
        if (!(target instanceof Element)) return;
        const btn = target.closest('[data-testid="bookmark"]');
        if (!btn) return;
        const article = btn.closest(TWEET);
        if (!article) return;
        const tweet = extractTweetFromArticle(article);
        if (!tweet || !e.isTrusted) return;

        let confirmedAt = 0;
        const deadline = Date.now() + 5000;
        const timer = setInterval(() => {
          if (Date.now() >= deadline || !window.__capybaraXCfg.autoImportBookmarks) {
            clearInterval(timer);
            return;
          }
          const confirmed = [...document.querySelectorAll('[data-testid="removeBookmark"]')].some((button) => {
            const current = button.closest(TWEET);
            return current && extractTweetFromArticle(current)?.url === tweet.url;
          });
          if (!confirmed) {
            confirmedAt = 0;
            return;
          }
          if (!confirmedAt) confirmedAt = Date.now();
          if (Date.now() - confirmedAt < 1000) return;
          clearInterval(timer);
          emit({ type: 'bookmark_added', tweet });
        }, 200);
      }, true);

      document.addEventListener('visibilitychange', scheduleScan);
      window.addEventListener('resize', scheduleScan);
    }

    scan();
  })();`
}

async function pushConfigToPage(): Promise<void> {
  if (!xView) return
  const wc = xView.webContents
  if (wc.isDestroyed() || !isXUrl(wc.getURL())) return
  const cfg = getXBrowserConfig()
  try {
    await executeController(wc, buildControllerScript(cfg))
  } catch { /* 页面未就绪时忽略 */ }
}

function handleConsoleEvent(raw: string): void {
  if (!raw.startsWith(EVENT_PREFIX)) return
  try {
    const evt: unknown = JSON.parse(raw.slice(EVENT_PREFIX.length))
    if (!evt || typeof evt !== 'object' || !('type' in evt)) return

    if (evt.type === 'preview_image' && 'post' in evt && 'imageKey' in evt && visible && hostWindow && !hostWindow.isDestroyed()) {
      const post = parseXPostCapture(evt.post)
      const imageKey = evt.imageKey
      if (post && typeof imageKey === 'string' && post.attachments.some(({ kind, url }) =>
        kind === 'image' && URL.parse(url)?.pathname === imageKey)) {
        hostWindow.webContents.send('x-browser:previewImage', { kind: 'image', post, imageKey })
      }
    } else if (evt.type === 'mute_account' && 'handle' in evt && visible) {
      setXLocalMute(evt.handle, true)
    } else if (evt.type === 'collect_post' && 'post' in evt && visible) {
      const post = parseXPostCapture(evt.post)
      if (post) requestXCollection({ post })
    } else if (evt.type === 'reading_history' && 'posts' in evt && visible && getXBrowserConfig().keepReadingHistory &&
        Array.isArray(evt.posts)) {
      const posts = evt.posts.slice(0, 30).flatMap((raw) => {
        const post = parseXPostCapture(raw)
        return post ? [{ id: post.id, handle: post.handle, url: post.url, text: post.text.slice(0, 2500) }] : []
      })
      if (posts.length) recordXReadingHistory(posts)
    } else if (evt.type === 'hide_post' && 'post' in evt) {
      const post = parseHiddenPost(evt.post)
      if (!post) return
      const posts = loadHiddenPosts()
      if (!posts.some((entry) => entry.id === post.id)) saveHiddenPosts([post, ...posts])
    } else if (evt.type === 'stats') {
      state.hiddenAds = 'hiddenAds' in evt && typeof evt.hiddenAds === 'number' ? evt.hiddenAds : 0
      state.hiddenMuted = 'hiddenMuted' in evt && typeof evt.hiddenMuted === 'number' ? evt.hiddenMuted : 0
      state.hiddenKeywords = 'hiddenKeywords' in evt && typeof evt.hiddenKeywords === 'number' ? evt.hiddenKeywords : 0
      state.hiddenManual = 'hiddenManual' in evt && typeof evt.hiddenManual === 'number' ? evt.hiddenManual : 0
      const tab = 'activeTimeline' in evt ? evt.activeTimeline : undefined
      state.activeTimeline = tab === 'for-you' || tab === 'following' ? tab : 'other'
      const handle = 'handle' in evt && typeof evt.handle === 'string' ? normalizeHandle(evt.handle) : ''
      if (state.loggedIn && handle && handle !== state.handle) {
        state.handle = handle
        setSetting('x_handle', handle)
        timelineReader?.authenticate(handle)
      }
      timelineReader?.select(state.activeTimeline)
      emitState()
    } else if (evt.type === 'bookmark_added' && 'tweet' in evt && state.loggedIn && getXBrowserConfig().autoImportBookmarks) {
      const tweet = parseXTweet(evt.tweet)
      if (!tweet) return
      const added = saveXTweets([tweet])
      if (added > 0 && hostWindow && !hostWindow.isDestroyed()) {
        hostWindow.webContents.send('sources:updated')
        hostWindow.webContents.send('x-browser:bookmarkAdded', { added, handle: tweet.handle })
      }
    }
  } catch { /* ignore malformed event */ }
}

function performTimelineAction(win: BrowserWindow, kind: string, post: TimelinePost, media?: TimelineMedia): void {
  if (win.isDestroyed() || !visible) return
  const selection = attachmentSelection(post, media, kind)
  if (!selection) return
  const capture = parseXPostCapture({ ...post, ...selection })
  if (!capture) return
  if (kind === 'hide') {
    if (!state.hiddenPosts.some(({ id }) => id === post.id)) saveHiddenPosts([
      { id: post.id, handle: post.handle, preview: post.text.slice(0, 140) }, ...state.hiddenPosts
    ])
  } else if (kind === 'mute' && post.handle) {
    setXLocalMute(post.handle, true)
  } else if (kind === 'block') {
    void openXPostBlock(win, post.url).catch(() => {})
  } else if (kind === 'collect' || kind === 'download') {
    requestXCollection({ post: capture, download: kind === 'download' })
  } else if (kind === 'image' && media?.kind === 'image') {
    win.webContents.send('x-browser:previewImage', { kind: 'image', post: capture, imageKey: xImageKey(media.url) })
  } else if (kind === 'open') {
    win.webContents.send('x-browser:previewImage', { kind: 'post', post: capture, url: capture.url })
  }
}

function ensureView(win: BrowserWindow, initialUrl?: string): WebContentsView {
  hostWindow = win
  if (xView && !xView.webContents.isDestroyed()) {
    if (initialUrl) void loadXPage(xView.webContents, initialUrl)
    return xView
  }
  Object.assign(state, DEFAULT_X_BROWSER_STATE, { hiddenPosts: loadHiddenPosts() })


  const view = new WebContentsView({
    webPreferences: {
      partition: X_PARTITION,
      preload: path.join(__dirname, '../preload/x-timeline.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  })

  const wc = view.webContents
  const reader = new XTimelineReader(wc, {
    preferences: () => {
      const config = getXBrowserConfig()
      return { config, theme: config.followTheme ? currentTheme : null }
    },
    hidden: () => state.hiddenPosts.map((post) => post.id),
    columns: (readerColumns) => {
      const config = setXBrowserConfig({ readerColumns })
      if (!win.isDestroyed()) win.webContents.send('x-browser:readerConfig', config.readerColumns)
    },
    drive: (kind) => executeController(wc, kind === 'refresh'
      ? `(() => {
          const find = (${nativeUpdateButton.toString()});
          const button = find()?.element;
          if (!button) return false;
          window.scrollTo({ top: 0, behavior: 'instant' });
          button.click();
          return true;
        })()`
      : `(() => {
          const root = document.scrollingElement;
          const primary = document.querySelector('[data-testid="primaryColumn"], [data-capybara-feed]') || document.querySelector('main');
          if (!root || !primary) return false;
          const retry = [...primary.querySelectorAll('button,[role="button"]')].find(el =>
            !el.closest('article,[role="article"],[role="dialog"]') && el.getClientRects().length &&
            /^(Retry|Try again|重试|重試|再试一次)$/i.test((el.textContent || '').trim()) &&
            el.getBoundingClientRect().top >= innerHeight * .5);
          if (retry) { retry.click(); return true; }
          const edge = () => Math.max(0, Math.min(root.scrollHeight - innerHeight,
            primary.getBoundingClientRect().bottom + scrollY - innerHeight * .8));
          const move = () => {
            if (!primary.isConnected) return;
            const y = scrollY;
            window.scrollTo({ top: edge(), behavior: 'instant' });
            if (scrollY === y) document.dispatchEvent(new Event('scroll', { bubbles: true }));
          };
          if (scrollY > 0 && Math.abs(scrollY - edge()) < 2) {
            // Re-enter the loading boundary when X has recycled the same-height rows.
            window.scrollTo({ top: Math.max(0, scrollY - innerHeight), behavior: 'instant' });
            requestAnimationFrame(move);
          } else move();
          return true;
        })()`),
    reload: async (tab) => {
      await loadXPage(wc)
      if (wc === xView?.webContents) await switchXTimeline(tab, true)
    },
    open: (kind, post, media) => performTimelineAction(win, kind, post, media),
    history: (entries) => {
      if (entries.length) recordXReadingHistory(entries.map(({ post }) => ({
        id: post.id, handle: post.handle, url: post.url, text: post.text.slice(0, 2500)
      })))
    }
  })
  timelineReader = reader
  wc.on('did-start-navigation', (details) => {
    if (details.isMainFrame && !details.isSameDocument) reader.navigate()
  })
  const ua = wc.getUserAgent()
    .replace(/\sElectron\/[\d.]+/, '')
    .replace(/\scapybara\/[\d.]+/i, '')
  wc.setUserAgent(ua)

  // 仅在共享会话内加载 X 页面，外链交由默认浏览器打开
  const openExternal = (url: string) => {
    const target = URL.parse(url)
    if (target?.protocol === 'https:' || target?.protocol === 'http:') {
      void shell.openExternal(target.href).catch(() => {})
    }
  }
  wc.setWindowOpenHandler(({ url }) => {
    if (isXUrl(url)) void wc.loadURL(url).catch(() => {})
    else openExternal(url)
    return { action: 'deny' }
  })
  wc.on('will-navigate', (event) => {
    if (isXUrl(event.url)) return
    event.preventDefault()
    openExternal(event.url)
  })
  wc.on('will-redirect', (event) => {
    if (event.isMainFrame && !isXUrl(event.url)) event.preventDefault()
  })

  const syncNav = () => {
    state.url = wc.getURL()
    state.canGoBack = wc.navigationHistory.canGoBack()
    state.canGoForward = wc.navigationHistory.canGoForward()
    emitState()
  }
  wc.on('did-start-loading', () => {
    state.loading = true
    state.error = ''
    emitState()
  })
  const probeMedia = async (point?: { x: number; y: number; src: string; link: string; type: string }) => {
    if (wc.isDestroyed() || !visible || !isXUrl(wc.getURL())) return
    const value = await executeController(wc, `window.__capybaraXProbeMedia?.(${JSON.stringify(point) ?? 'undefined'})`).catch(() => undefined)
    if (!visible || wc.isDestroyed()) return
    return parseXPostCapture(value)
  }

  wc.on('context-menu', (_event, params) => {
    if (reader.hasCards()) return
    void probeMedia({ x: params.x, y: params.y, src: params.srcURL, link: params.linkURL, type: params.mediaType })
      .then((post) => {
        if (!post || win.isDestroyed()) return
        Menu.buildFromTemplate([
          { label: '收集到白板', accelerator: 'Alt+Shift+B', click: () => requestXCollection({ post }) },
          { label: post.attachments[0]?.kind === 'audioLink' ? '保存音频链接' : '下载', accelerator: 'Alt+Shift+D', click: () => requestXCollection({ post, download: true }) }
        ]).popup({ window: win })
      })
  })
  wc.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown' || input.isAutoRepeat || !input.alt || !input.shift || input.control || input.meta ||
        !['KeyB', 'KeyD'].includes(input.code)) return
    event.preventDefault()
    if (reader.hasCards()) {
      wc.send('x-timeline:shortcut', input.code === 'KeyB' ? 'collect' : 'download')
      return
    }
    void probeMedia().then((post) => {
      if (post) requestXCollection({ post, download: input.code === 'KeyD' })
    })
  })

  wc.on('did-stop-loading', () => {
    state.loading = false
    scheduleApplyStyles()
    void pushConfigToPage()
    syncNav()
    void refreshLoginState().then(() => maybeTriggerAutoSync())
  })
  wc.on('did-fail-load', (_event, code, _description, _url, isMainFrame) => {
    if (isMainFrame && code !== -3) reportLoadFailure()
  })
  wc.on('did-navigate', () => {
    documentVersion++
    state.activeTimeline = 'other'
    state.hiddenAds = 0
    state.hiddenMuted = 0
    state.hiddenKeywords = 0
    state.hiddenManual = 0
    syncNav()
  })
  wc.on('did-navigate-in-page', (_event, _url, isMainFrame) => {
    if (!isMainFrame) return
    syncNav()
    if (!/^\/home\/?$/.test(URL.parse(wc.getURL())?.pathname || '')) reader.select('other')
    void pushConfigToPage()
  })
  wc.on('dom-ready', () => {
    scheduleApplyStyles()
    void pushConfigToPage()
    void refreshLoginState()
  })
  wc.on('console-message', (event) => {
    if (event.frame === wc.mainFrame && isXUrl(event.frame.url)) handleConsoleEvent(event.message)
  })

  win.contentView.addChildView(view)
  xView = view
  const onCookiesChanged = (_event: unknown, cookie: Electron.Cookie) => {
    if (cookie.name !== 'auth_token') return
    if (!/^\.?x\.com$/.test(cookie.domain || '')) return
    if (!cookie.expirationDate || cookie.expirationDate < Date.now() / 1000) lastAutoSyncAt = 0
    void refreshLoginState().then(() => maybeTriggerAutoSync())
  }
  wc.session.cookies.on('changed', onCookiesChanged)
  const cookies = wc.session.cookies
  wc.once('destroyed', () => cookies.removeListener('changed', onCookiesChanged))
  autoSyncTimer = setInterval(() => void maybeTriggerAutoSync(), 60_000)

  const cfg = getXBrowserConfig()
  const initCookie = cfg.followTheme && currentTheme
    ? setNightModeCookie(currentTheme.isDark ? '2' : '0')
    : Promise.resolve()
  void initCookie.then(async () => {
    await Promise.race([reader.connect(), new Promise((resolve) => setTimeout(resolve, 300))])
    await loadXPage(wc, initialUrl)
  })

  return view
}

export function attachXBrowser(win: BrowserWindow, bounds: XBrowserBounds, requestedUrl?: string): XBrowserState {
  const view = ensureView(win, parseXPostLocation(requestedUrl)?.url)
  lastBounds = {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(0, Math.round(bounds.width)),
    height: Math.max(0, Math.round(bounds.height))
  }
  view.setBounds(lastBounds)
  setXBrowserVisible(true)
  scheduleApplyStyles()
  void pushConfigToPage()
  void refreshLoginState().then(() => maybeTriggerAutoSync())
  return { ...state }
}

export function setXBrowserBounds(bounds: XBrowserBounds): void {
  lastBounds = {
    x: Math.round(bounds.x),
    y: Math.round(bounds.y),
    width: Math.max(0, Math.round(bounds.width)),
    height: Math.max(0, Math.round(bounds.height))
  }
  if (!xView || xView.webContents.isDestroyed()) return
  xView.setBounds(lastBounds)
}

export function setXBrowserVisible(show: boolean): void {
  visible = show
  if (!xView || xView.webContents.isDestroyed()) return
  const wc = xView.webContents
  if (show && hostWindow && !hostWindow.isDestroyed()) hostWindow.contentView.addChildView(xView)
  xView.setVisible(show)
  timelineReader?.setVisible(show)
  if (!show && hostWindow && !hostWindow.isDestroyed()) hostWindow.webContents.focus()
  if (isXUrl(wc.getURL())) void executeController(wc, `window.__capybaraXSetActive?.(${show})`).catch(() => {})
  if (show && lastBounds.width > 0 && lastBounds.height > 0) {
    xView.setBounds(lastBounds)
  }
}

export function setXBrowserTheme(theme: XThemeVars): void {
  if (currentTheme && (Object.keys(theme) as (keyof XThemeVars)[]).every(key => currentTheme?.[key] === theme[key])) return
  const darkChanged = currentTheme ? currentTheme.isDark !== theme.isDark : false
  currentTheme = theme
  timelineReader?.refreshPreferences()
  if (darkChanged) lastReloadedForNightMode = null
  scheduleApplyStyles()
  void pushConfigToPage()
  const wc = xView?.webContents
  if (wc) void ensureNativeNightModeMatches(wc)
}

function reportLoadFailure(): void {
  state.error = '无法加载 X，请检查网络后重试'
  state.loading = false
  emitState()
}

async function loadXPage(wc: WebContents, url = X_HOME_URL): Promise<void> {
  if (wc.isDestroyed()) return
  try {
    await wc.loadURL(url)
  } catch (error) {
    if (!wc.isDestroyed() && !(error instanceof Error && error.message.includes('ERR_ABORTED'))) reportLoadFailure()
  }
}

export async function navigateXBrowser(action: XBrowserAction): Promise<void> {
  if (!xView || xView.webContents.isDestroyed()) return
  const wc = xView.webContents
  if (action === 'back' && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack()
  if (action === 'forward' && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward()
  if (action === 'reload') {
    if (!state.error && timelineReader?.hasCards()) {
      timelineReader.refresh()
      return
    }
    timelineReader?.useCards()
    void timelineReader?.connect()
    if (isXUrl(wc.getURL()) && !state.error) wc.reload()
    else await loadXPage(wc)
  }
}

export async function switchXTimeline(tab: XTimelineTab, restore = false): Promise<void> {
  if (!restore) timelineReader?.selecting(tab)
  if (!xView || xView.webContents.isDestroyed()) return
  const wc = xView.webContents
  if (!/^\/home\/?$/.test(URL.parse(wc.getURL())?.pathname || '')) await loadXPage(wc)
  await pushConfigToPage()
  const deadline = Date.now() + 5000
  let clicked = false
  let pollDelay = 16
  while (!wc.isDestroyed() && isXUrl(wc.getURL()) && Date.now() < deadline) {
    const result = await executeController(wc, `window.__capybaraXSelectTimeline?.(${JSON.stringify(tab)}, ${!clicked})`).catch(() => undefined)
    if (result === 'selected') {
      timelineReader?.select(tab)
      return
    }
    if (result === 'clicked') clicked = true
    await new Promise((resolve) => setTimeout(resolve, pollDelay))
    pollDelay = Math.min(150, pollDelay * 2)
  }
  throw new Error('X 首页时间线暂不可用，请刷新后重试')
}

export function destroyXBrowser(): void {
  clearInterval(autoSyncTimer)
  const view = xView
  xView = null
  timelineReader = undefined
  visible = false
  documentVersion++
  lastReloadedForNightMode = null
  hostWindow = null
  if (view && !view.webContents.isDestroyed()) view.webContents.close()
}
