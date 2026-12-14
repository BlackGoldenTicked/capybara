import type { XBrowserState, XCollectionRequest, XLocalMuteChange, XPreviewRequest } from '../../shared/x-browser'
export type MediaKind = 'article' | 'podcast' | 'video'

export interface Item {
  id: number
  source_type: 'rss' | 'x' | 'wechat' | 'tophub' | 'github' | 'x_bookmark' | 'manual'
  source_name: string
  url: string
  title: string
  author: string
  summary: string
  content_text: string
  content_html: string
  cover_url: string
  cover_path: string
  status: 'inbox' | 'later' | 'favorite' | 'archived'
  is_read: number
  x_bookmarked_at?: string | null
  published_at: string
  fetched_at: string
  kind: MediaKind
  media_url: string
  media_type: '' | 'audio' | 'video'
  duration: number
  transcript: string
}

/** 列表投影行：列表/卡片只用到这些列（不含 content_text / content_html，按需通过 items:get 取详情） */
export interface ItemRow {
  id: number
  source_type: 'rss' | 'x' | 'wechat' | 'tophub' | 'github' | 'x_bookmark' | 'manual'
  source_name: string
  url: string
  title: string
  author: string
  summary: string
  cover_url: string
  cover_path: string
  status: 'inbox' | 'later' | 'favorite' | 'archived'
  is_read: number
  x_bookmarked_at?: string | null
  published_at: string
  fetched_at: string
  kind: MediaKind
  media_url: string
  media_type: '' | 'audio' | 'video'
  duration: number
}

export type View = 'rss' | 'podcast' | 'video' | 'later' | 'favorite' | 'archived' | 'all'
export type Screen = 'library' | 'board' | 'bookmarks'

export interface Feed { id: number; type: string; name: string; url: string; schedule_min: number; last_fetched_at: string; error_count: number; last_error: string; enabled: number; etag: string; last_modified: string; kind: MediaKind }
export interface Board { id: number; name: string; updated_at: string }

/** 信源发现：角色（用户特点筛选维度，feeds 工作空间迁移） */
export interface DiscoverRole { id: number; name: string; domain: string; description: string }
/** 信源发现：候选源（feeds 工作空间迁移的 2242 条库） */
export interface DiscoverFeed {
  id: number
  title: string
  xml_url: string
  html_url: string
  source_type: string
  tier: string
  stars: number
  tags: string[]
  language: string
  description: string
  subscribed: number
}

/** 浏览器收藏夹：文件夹 */
export interface BookmarkFolder {
  id: number
  parent_id: number
  title: string
  sort_order: number
  add_date: number
  created_at: string
}

/** 浏览器收藏夹：链接 */
export interface BookmarkLink {
  pinned: number
  opened_at: number
  id: number
  folder_id: number
  title: string
  url: string
  icon: string
  add_date: number
  ai_category: string
  ai_categorized: number
  created_at: string
}

/** 浏览器收藏夹：本机检测到的浏览器 Profile */
export interface BrowserProfileInfo {
  id: string
  browserId: string
  browserName: string
  profileDir: string
  profileName: string
  accountEmail: string
  bookmarksPath: string
  bookmarkCount: number
  folderCount: number
  updatedAt: string
}

/** 浏览器收藏夹：树形节点 */
export interface BookmarkTreeNode {
  folder: BookmarkFolder
  children: BookmarkTreeNode[]
  links: BookmarkLink[]
  linkCount: number
}

/** LLM 厂商预设 */
export interface LlmProvider {
  id: string
  label: string
  baseUrl: string
  defaultModel: string
  keyHint: string
  website: string
}

/** 白板卡片：独立持久化，按 board_id 归属。kind 决定内容与可承载的附件类型。 */
export type CardKind = 'ref' | 'text' | 'link' | 'image' | 'file' | 'video' | 'group'
export interface Card {
  id: number
  board_id: number
  kind: CardKind
  item_id: number | null
  x: number; y: number; w: number; h: number
  title: string; body: string; payload: string
  created_at: string
}
export interface CardPayload {
  file?: string   // 本地附件在 board-assets 内的文件名（board-asset://file 访问）
  name?: string   // 原始文件名
  size?: number
  mime?: string
  url?: string    // 链接 / 远程图片视频地址
  note?: string
  localPath?: string  // 视频/大文件的本地绝对路径（local-path:// 引用，不拷贝）
  // 链接卡片富预览（OG meta 抓取）
  previewTitle?: string
  previewDesc?: string
  previewImage?: string
  previewSite?: string
  // Canvasight 语义分组（Group）扩展字段
  parentId?: number | null   // 所属语义分组卡片 ID（单层归属，独立于语义连线）
  collapsed?: boolean        // 分组是否折叠为紧凑摘要卡
  description?: string       // 分组副标题 / 说明
}

/** 白板卡片之间的连线关系 */
export interface BoardLink { id: number; board_id: number; from_id: number; to_id: number; label: string }

/** 网络诊断日志条目（开发者模式面板用） */
export interface NetLogEntry {
  time: number
  url: string
  method?: string
  status: number
  ms: number
  bytes: number
  ok: boolean
  error: string
  source?: string
}

/** GitHub 模块配置与同步类型 */
export interface GithubRateLimit {
  limit: number
  remaining: number
  reset: number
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

export interface GithubSyncProgress {
  fetched: number
  added: number
  page: number
  mode: 'incremental' | 'full'
}

export interface GithubSyncResult {
  added: number
  updated: number
  total: number
  mode: 'incremental' | 'full'
  rateLimit?: GithubRateLimit
}

export interface SyncProgressState {
  syncing: boolean
  done: number
  total: number
  added: number
  failed: number
  lastSyncAt?: string
}

/** X（Twitter）社交卡片本地磁盘缓存元数据 */
export interface XCardMeta {
  tweetId: string
  name: string
  screenName: string
  avatar: string
  verified?: boolean
  text: string
  createdAt?: string
  photos: string[]
  likeCount?: number
  replyCount?: number
  quote?: {
    name: string
    screenName: string
    text: string
    url?: string
  }
  fetchedAt: number
}

interface CapybaraBridge {
  invoke(channel: string, ...args: unknown[]): Promise<unknown>
  onSourcesUpdated(cb: () => void): void
  onSyncState(cb: (state: SyncProgressState) => void): () => void
  onGithubProgress(cb: (progress: GithubSyncProgress) => void): () => void
  /** 订阅 X 登录/书签导入进度 */
  onXProgress(cb: (progress: { phase: string; count: number }) => void): () => void
  onNetLog(cb: (entry: NetLogEntry) => void): void
  /** 订阅书签网页缩略图捕获完成事件；返回取消订阅函数 */
  onBookmarkThumbStatus(cb: (status: import('../../shared/bookmark-thumbs').ThumbStatus) => void): () => void
  onBookmarkThumb(cb: (payload: { url: string; rel: string | null }) => void): () => void
  onXOriginalEvent(cb: (token: string, failed: boolean) => void): () => void
  onXPreviewImage(cb: (request: XPreviewRequest) => void): () => void
  onXCollect(cb: (request: XCollectionRequest) => void): () => void
  onXLocalMute(cb: (change: XLocalMuteChange) => void): () => void
  onXReaderColumns(cb: (columns: 1 | 2) => void): () => void
  onXBrowserState(cb: (state: XBrowserState) => void): () => void
  onXBookmarkAdded(cb: (payload: { added: number; handle?: string; batch?: boolean }) => void): () => void
  getPathForFile(file: File): string
}

declare global {
  interface Window { capybara: CapybaraBridge }
}
