export const X_NAVIGATION_ITEMS = {
  logo: 'X 标志', home: '主页', explore: '探索', notifications: '通知',
  chat: '聊天与私信', calls: '呼叫', grok: 'Grok', history: '历史',
  bookmarks: '书签', lists: '列表', communities: '社群', premium: 'Premium',
  verified: '认证组织', articles: '文章', studio: '创作者工作室',
  profile: '个人资料', more: '更多', compose: '发帖'
} as const

export type XNavigationItem = keyof typeof X_NAVIGATION_ITEMS

export interface XBrowserConfig {
  hideNavigation: boolean
  hiddenNavigationItems: XNavigationItem[]
  hideFloatingGrok: boolean
  hideFloatingChat: boolean
  hideSidebar: boolean
  hideAds: boolean
  widenContent: boolean
  contentWidth: number
  readerColumns: 1 | 2
  followTheme: boolean
  mutedAccounts: string[]
  autoImportBookmarks: boolean
  quietMetrics: boolean
  showReadVelocity: boolean
  readVelocityDensity: 'compact' | 'standard'
  mutedKeywords: string[]
  hideComposer: boolean
  keepReadingHistory: boolean
}

export interface XThemeVars {
  isDark: boolean
  bgPrimary: string
  bgSecondary: string
  bgTertiary: string
  textPrimary: string
  textSecondary: string
  borderColor: string
  accentColor: string
}

export interface XBrowserBounds {
  x: number
  y: number
  width: number
  height: number
}

export interface XHiddenPost {
  id: string
  handle: string
  preview: string
}

export interface XBrowserState {
  url: string
  canGoBack: boolean
  canGoForward: boolean
  loading: boolean
  error: string
  activeTimeline: 'for-you' | 'following' | 'other'
  loggedIn: boolean
  handle: string
  hiddenAds: number
  hiddenMuted: number
  hiddenKeywords: number
  hiddenManual: number
  hiddenPosts: XHiddenPost[]
}

export const DEFAULT_X_BROWSER_CONFIG: XBrowserConfig = {
  hideNavigation: false,
  hiddenNavigationItems: [],
  hideFloatingGrok: false,
  hideFloatingChat: false,
  hideSidebar: true,
  hideAds: true,
  widenContent: true,
  contentWidth: 760,
  readerColumns: 1,
  followTheme: true,
  mutedAccounts: [],
  autoImportBookmarks: true,
  quietMetrics: false,
  showReadVelocity: false,
  readVelocityDensity: 'compact',
  mutedKeywords: [],
  hideComposer: false,
  keepReadingHistory: true
}

export const DEFAULT_X_BROWSER_STATE: XBrowserState = {
  url: 'https://x.com/home',
  canGoBack: false,
  canGoForward: false,
  loading: true,
  error: '',
  activeTimeline: 'other',
  loggedIn: false,
  handle: '',
  hiddenAds: 0,
  hiddenMuted: 0,
  hiddenKeywords: 0,
  hiddenManual: 0,
  hiddenPosts: []
}

export type XBrowserAction = 'back' | 'forward' | 'reload'
export type XTimelineTab = 'for-you' | 'following'

export interface XAttachment {
  kind: 'image' | 'video' | 'file' | 'audioLink'
  url: string
}

export interface XPostCapture {
  id: string
  handle: string
  url: string
  text: string
  publishedAt: string
  attachments: XAttachment[]
  unavailableVideos: number
  assetOnly?: boolean
}

export interface XReadingHistoryEntry {
  id: string
  handle: string
  url: string
  text: string
  seenAt: number
}

export interface XCollectionResult {
  cardId?: number
  directory?: string
  saved: number
  unavailable: number
}

export interface XCollectionRequest {
  post: XPostCapture
  download?: boolean
}

export type XPreviewRequest =
  | { kind: 'post'; url: string; post?: XPostCapture }
  | { kind: 'image'; post: XPostCapture; imageKey: string }

export function xImageKey(url: string): string {
  return URL.parse(url)?.pathname || url
}

export interface XLocalMuteChange {
  handle: string
  muted: boolean
  accounts: string[]
}
