import { contextBridge, ipcRenderer, webUtils } from 'electron'

/**
 * 安全基线：contextBridge + 通道白名单，绝不暴露 ipcRenderer。
 * 新增 channels 需同步登记，否则渲染进程调用会抛 Invalid channel。
 */
const validChannels = [
  'app:version',
  'app:fontList',
  'app:fontListRefresh',
  'app:logoList',
  'app:setLogo',
  'app:bootstrap',
  'shell:openExternal',
  'items:list', 'items:listPage', 'items:get', 'items:counts', 'items:updateStatus', 'items:markRead', 'items:setRead', 'items:delete',
  'items:markAllRead', 'items:clearInbox',
  'feeds:list', 'feeds:add', 'feeds:addMany', 'feeds:delete', 'feeds:refresh', 'sources:refreshAll',
  'items:quickAdd', 'settings:get', 'settings:set', 'settings:purge',
  'boards:list', 'boards:create', 'boards:delete',
  'boards:cards', 'boards:addCard', 'boards:updateCard', 'boards:moveCard', 'boards:deleteCard', 'boards:rename', 'boards:openFile',
  'boards:applyLayout',
  'boards:links', 'boards:addLink', 'boards:deleteLink', 'boards:updateLink', 'boards:fetchLinkPreview',
  'github:config', 'github:saveConfig', 'github:verifyToken', 'github:clearStars',
  'github:fetchStars', 'github:fetchReadme', 'github:tokenStatus', 'github:setToken', 'twitter:importBookmarks', 'items:sourceCounts',
  'x:status', 'x:login', 'x:logout', 'x:importBookmarks', 'x:getCachedCards', 'x:fetchCard', 'x:cacheState', 'x:fetchBatch', 'x:markSynced',
  'feeds:importOpml',
  'feeds:listPage', 'feeds:count', 'feeds:validate',
  'discover:roles', 'discover:tags', 'discover:feeds', 'discover:add',
  'settings:export', 'settings:import', 'settings:getDbPath', 'settings:setDbPath', 'settings:pickDbPath',
  'sync:backup', 'devtools:toggle',
  'db:tables', 'db:rows',
  'diag:snapshot', 'diag:testPurge', 'diag:testRefreshOne', 'diag:testRefreshAll', 'diag:testForceOne', 'diag:testForceAll',
  'bookmarks:tree', 'bookmarks:stats', 'bookmarks:createFolder', 'bookmarks:renameFolder', 'bookmarks:deleteFolder', 'bookmarks:moveFolder', 'bookmarks:listLinks', 'bookmarks:deleteLink', 'bookmarks:import', 'bookmarks:detectBrowsers', 'bookmarks:importFromBrowser', 'bookmarks:aiClassify',
  'bookmarks:thumbs',
  'bookmarks:thumbRefresh',
  'llm:providers', 'llm:config', 'llm:saveConfig', 'llm:test'
] as const

type Channel = (typeof validChannels)[number]

contextBridge.exposeInMainWorld('capybara', {
  invoke: async (channel: Channel, ...args: unknown[]) => {
    if (!validChannels.includes(channel)) throw new Error(`Invalid channel: ${channel}`)
    return ipcRenderer.invoke(channel, ...args)
  },
  onSourcesUpdated: (cb: () => void) => {
    ipcRenderer.on('sources:updated', () => cb())
  },
  /** 订阅全局订阅源同步进度 */
  onSyncState: (cb: (state: { syncing: boolean; done: number; total: number; added: number; failed: number; lastSyncAt?: string }) => void) => {
    const handler = (_e: unknown, payload: { syncing: boolean; done: number; total: number; added: number; failed: number; lastSyncAt?: string }) => cb(payload)
    ipcRenderer.on('sources:syncState', handler)
    return () => ipcRenderer.removeListener('sources:syncState', handler)
  },
  /** 订阅 GitHub Star 拉取进度（每拉完一页触发）；返回取消订阅函数防止重复注册泄漏 */
  onGithubProgress: (cb: (progress: { fetched: number; added: number; page: number; mode: 'incremental' | 'full' }) => void) => {
    const handler = (_e: unknown, payload: { fetched: number; added: number; page: number; mode: 'incremental' | 'full' }) => cb(payload)
    ipcRenderer.on('github:progress', handler)
    return () => ipcRenderer.removeListener('github:progress', handler)
  },
  /** 订阅 X 登录/书签导入进度（设置页每次重挂载会重新订阅，先清掉旧监听避免堆积） */
  onXProgress: (cb: (progress: { phase: string; count: number }) => void) => {
    ipcRenderer.removeAllListeners('x:progress')
    ipcRenderer.on('x:progress', (_e, payload) => cb(payload))
  },
  /** 订阅主进程网络诊断日志（开发者模式开启时，应用内面板会显示） */
  onNetLog: (cb: (entry: unknown) => void) => {
    ipcRenderer.on('net:log', (_e, payload) => cb(payload))
  },
  /** 订阅书签网页缩略图捕获完成事件；返回取消订阅函数 */
  onBookmarkThumb: (cb: (payload: { url: string; rel: string | null }) => void) => {
    const handler = (_e: unknown, payload: { url: string; rel: string | null }) => cb(payload)
    ipcRenderer.on('bookmarks:thumbReady', handler)
    return () => ipcRenderer.removeListener('bookmarks:thumbReady', handler)
  },
  /** 在隔离渲染进程中拿到 <input type=file> 选择的真实磁盘路径，供主进程拷贝附件 */
  getPathForFile: (file: File): string => webUtils.getPathForFile(file)
})
