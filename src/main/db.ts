import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import path from 'node:path'
import fs from 'node:fs'
import { app } from 'electron'
import { decodeHtmlEntities, htmlToSnippet } from './lib/html'
import { DISCOVER_ROLES, DISCOVER_SOURCES, ROLE_SOURCE_MAP } from './discover/data'
import type { XReadingHistoryEntry } from '../shared/x-browser'
import type { BoardLayoutChange } from '../shared/board-layout'

export type ItemStatus = 'inbox' | 'later' | 'favorite' | 'archived'
export type SourceType = 'rss' | 'x' | 'wechat' | 'tophub' | 'github' | 'x_bookmark' | 'manual'
/** 内容形态：图文 / 播客 / 视频（正交于 source_type 来源协议，两者都通过 RSS 抓取） */
export type MediaKind = 'article' | 'podcast' | 'video'

export interface Item {
  id: number
  source_type: SourceType
  source_name: string
  url: string
  title: string
  author: string
  summary: string
  content_text: string
  content_html: string
  cover_url: string
  cover_path: string
  status: ItemStatus
  is_read: number
  published_at: string
  feed_id: number
  fetched_at: string
  kind: MediaKind
  media_url: string
  media_type: '' | 'audio' | 'video'
  duration: number
  transcript: string
}

export interface Feed {
  id: number
  type: string
  name: string
  url: string
  config_json: string
  schedule_min: number
  last_fetched_at: string
  error_count: number
  last_error: string
  enabled: number
  etag: string
  last_modified: string
  kind: MediaKind
}

export interface Board {
  id: number
  name: string
  updated_at: string
}

export interface Document {
  id: number
  title: string
  content_json: string
  markdown_cache: string
  status: string
  updated_at: string
}

let dbPath = ''
let db: DatabaseSync
let assetsDir = ''
let imagesDir = ''

// ============ 数据库路径配置 ============

/** db-config.json 的固定位置（始终在 userData 根） */
function getDbConfigPath(): string {
  return path.join(app.getPath('userData'), 'db-config.json')
}

/** 读取自定义数据库路径配置，未设置则返回空字符串 */
function readDbConfig(): string | null {
  try {
    const raw = fs.readFileSync(getDbConfigPath(), 'utf-8')
    const cfg = JSON.parse(raw) as { dbPath?: string }
    if (cfg.dbPath && typeof cfg.dbPath === 'string' && cfg.dbPath.trim()) {
      const p = cfg.dbPath.trim()
      // 如果是目录，自动补全文件名
      try {
        if (fs.statSync(p).isDirectory()) return path.join(p, 'capybara.db')
      } catch { /* 文件还不存在，直接当文件路径使用 */ }
      return p
    }
  } catch { /* 配置文件不存在或格式错误，使用默认路径 */ }
  return null
}

/** 写入自定义数据库路径，传空字符串则清空配置（恢复默认） */
function writeDbConfig(dbPathValue: string): void {
  const p = getDbConfigPath()
  if (!dbPathValue.trim()) {
    try { fs.unlinkSync(p) } catch { /* 文件本来就不存在 */ }
  } else {
    fs.writeFileSync(p, JSON.stringify({ dbPath: dbPathValue.trim() }, null, 2), 'utf-8')
  }
}

/** 设置自定义数据库路径（由设置页调用，验证路径合法性） */
export function setCustomDbPath(newPath: string): { ok: boolean; error?: string } {
  if (!newPath.trim()) {
    writeDbConfig('')
    return { ok: true }
  }
  const resolved = path.resolve(newPath.trim())
  // 验证父目录存在
  const parent = path.dirname(resolved)
  if (!fs.existsSync(parent)) {
    return { ok: false, error: `目录不存在：${parent}` }
  }
  // 验证父目录可写
  try {
    fs.accessSync(parent, fs.constants.W_OK)
  } catch {
    return { ok: false, error: `目录不可写：${parent}` }
  }
  writeDbConfig(resolved)
  return { ok: true }
}

/** 获取当前已配置的自定义路径（用于 UI 显示），无则返回空 */
export function getCustomDbPath(): string {
  return readDbConfig() ?? ''
}

/** 获取当前使用的数据库文件绝对路径 */
export function canonicalDbPath(): string {
  return dbPath
}

export function getAssetsDir(): string { return assetsDir }
export function getImagesDir(): string { return imagesDir }
/** 诊断/内部用途：暴露 DatabaseSync 实例（仅限主进程内使用，绝不给渲染进程） */
export function getDb(): DatabaseSync { return db }
/** 清除单个 feed 的条件缓存头（etag/last_modified），下次请求不走 304 强制全量拉取 */
export function clearFeedCache(id: number) {
  db.prepare('UPDATE feeds SET etag = \'\', last_modified = \'\' WHERE id = ?').run(id)
}
/** 清除全部 feed 的条件缓存头，用于强制全量刷新 */
export function clearAllFeedCache() {
  db.prepare('UPDATE feeds SET etag = \'\', last_modified = \'\'').run()
}

// ===== 数据库路径（单一权威位置，禁止随意变更！） =====
// 所有应用数据（库 + images + backups + board-assets）统一集中在 userData/ 根目录下，
// 库文件固定为 userData/capybara.db。
// 历史上曾经改过路径（扁平的 userData/<旧名>.db 和嵌套的 userData/<旧名>/<旧名>.db），
// 导致「替换 app 后旧数据被孤立、开空库」的事故。
// 因此：本路径今后绝不能再改；若迫不得已要改，必须把旧路径加入 legacyDbCandidates() 以便自动迁移。
function defaultDbPath(): string {
  return path.join(app.getPath('userData'), 'capybara.db')
}
// 历史上曾用过的旧库路径（旧产品名时期）：
//   v0.7.33 嵌套位置 userData/<旧名>/<旧名>.db
//   v0.7.34 扁平位置 userData/<旧名>.db（改名 Capybara 之前）
// 启动时会把「旧位置有数据、新位置为空」的旧库原样复制过来，避免数据凭空消失。
// 注意：路径字符串中的旧名是硬编码的历史事实，改不得——改了老用户就找不到旧库了。
function legacyDbCandidates(): string[] {
  return [
    path.join(app.getPath('userData'), 'readflow.db'),               // v0.7.34 改名前
    path.join(app.getPath('userData'), 'readflow', 'readflow.db'),   // v0.7.33 嵌套
    path.join(app.getPath('userData'), 'capybara', 'capybara.db'),  // 历史嵌套同名
  ]
}

export function getDbFile(): string {
  // 惰性兜底：即便 initDb 因异常（如数据库被占用）未跑完，也能算出本应使用的库路径，
  // 避免设置页「数据库位置」永远显示「加载中」而给不出任何诊断信息。
  if (!dbPath) {
    try { dbPath = defaultDbPath() } catch { /* app 未就绪，返回空 */ }
  }
  return dbPath
}

/** 统计某库条目数；文件不存在 / 非合法库时返回 -1（视为「无数据」） */
function countItems(p: string): number {
  try {
    const d = new DatabaseSync(p)
    const n = (d.prepare('SELECT COUNT(*) c FROM items').get() as { c: number }).c
    d.close()
    return n
  } catch {
    return -1
  }
}

/**
 * 安全迁移历史旧库：仅当「权威库不存在或为空」且「某旧路径有数据」时，把旧库（含 -wal/-shm 兄弟文件）
 * 整体复制到权威位置。复制后做校验，成功才把旧库挪到 .migrated 备份（不再被使用，但保留以防万一）。
 * 绝不覆盖已有数据的权威库。
 */
function migrateLegacyDatabase(canonical: string) {
  const canonN = countItems(canonical)
  if (canonN > 0) return // 权威库已有数据，绝不覆盖
  let best = ''
  let bestN = 0
  for (const cand of legacyDbCandidates()) {
    if (cand === canonical || !fs.existsSync(cand)) continue
    const n = countItems(cand)
    if (n > bestN) { bestN = n; best = cand }
  }
  if (!best) return
  const dir = path.dirname(canonical)
  fs.mkdirSync(dir, { recursive: true })
  // 复制旧库（含 WAL 兄弟文件）到权威位置
  for (const ext of ['', '-wal', '-shm']) {
    const src = best + ext
    if (fs.existsSync(src)) { try { fs.copyFileSync(src, canonical + ext) } catch { /* 单文件失败忽略 */ } }
  }
  // 校验复制结果，成功则把旧库挪到 .migrated 备份
  const copiedN = countItems(canonical)
  if (copiedN >= bestN) {
    for (const ext of ['', '-wal', '-shm']) {
      try { fs.renameSync(best + ext, best + ext + '.migrated') } catch { /* 不存在则忽略 */ }
    }
    console.log(`[initDb] 已从历史旧路径迁移数据库：${best} -> ${canonical}（${copiedN} 条条目）`)
  } else {
    console.error(`[initDb] 旧库迁移校验失败，已保留原文件：${best}`)
  }
}

export function checkpoint(): void { try { db.exec('PRAGMA wal_checkpoint(TRUNCATE)') } catch { /* */ } }

// 定期 WAL checkpoint：每 30 分钟或 WAL 文件超过 10MB 时自动截断
let walTimer: ReturnType<typeof setInterval> | null = null
const WAL_CHECKPOINT_INTERVAL = 30 * 60 * 1000
const WAL_SIZE_THRESHOLD = 10 * 1024 * 1024

function startWalCheckpoint() {
  walTimer = setInterval(() => {
    try {
      const walFile = dbPath.replace(/\.db$/, '.db-wal')
      const stat = fs.statSync(walFile)
      if (stat.size > WAL_SIZE_THRESHOLD) {
        console.log(`[db] WAL 文件 ${(stat.size / 1024 / 1024).toFixed(1)}MB，执行 checkpoint`)
        checkpoint()
      }
    } catch { /* WAL 文件可能不存在 */ }
  }, WAL_CHECKPOINT_INTERVAL)
}

export function stopWalCheckpoint() {
  if (walTimer) { clearInterval(walTimer); walTimer = null }
}

/**
 * 单层化收尾：若仍存在 v0.7.33 的嵌套数据子目录 userData/<旧名>/，
 * 把里面的 images/backups/board-assets 上移到 userData 根，再删除空壳。
 * 若嵌套目录里还残留未迁移的库文件（.db/.migrated），则保留该目录，绝不误删。
 */
function relocateLegacyDataDir(userData: string) {
  const legacy = path.join(userData, 'readflow')
  if (!fs.existsSync(legacy) || !fs.statSync(legacy).isDirectory()) return
  // 上移数据子目录
  for (const name of ['images', 'backups', 'board-assets']) {
    const src = path.join(legacy, name)
    const dst = path.join(userData, name)
    if (fs.existsSync(src) && !fs.existsSync(dst)) {
      try {
        fs.renameSync(src, dst)
      } catch {
        try { fs.cpSync(src, dst, { recursive: true }); fs.rmSync(src, { recursive: true, force: true }) } catch { /* 忽略 */ }
      }
    }
  }
  // 把嵌套目录里遗留的 .migrated 备份文件上移到 userData 根（避免残留一个空壳旧文件夹）
  try {
    for (const f of fs.readdirSync(legacy)) {
      if (f.includes('.migrated')) {
        const s = path.join(legacy, f)
        const d = path.join(userData, 'legacy-' + f)
        if (!fs.existsSync(d)) { try { fs.renameSync(s, d) } catch { /* 忽略 */ } }
      }
    }
  } catch { /* 忽略 */ }
  // 删除空壳嵌套目录，实现真正单层
  try {
    if (fs.readdirSync(legacy).length === 0) fs.rmdirSync(legacy)
  } catch { /* 残留文件则保留 */ }
}

export function initDb() {
  // 读取自定义数据库路径（db-config.json），未设置则使用默认 userData 根
  const customPath = readDbConfig()
  const defaultDir = app.getPath('userData')
  let baseDir: string

  if (customPath) {
    dbPath = customPath
    // 数据目录（images/backups/board-assets）跟随数据库文件所在目录
    baseDir = path.dirname(customPath)
    console.log('[initDb] 使用自定义数据库路径：', dbPath)
  } else {
    baseDir = defaultDir
    dbPath = path.join(baseDir, 'capybara.db')
    console.log('[initDb] 使用默认数据库路径：', dbPath)
  }

  fs.mkdirSync(path.join(baseDir, 'images'), { recursive: true })
  fs.mkdirSync(path.join(baseDir, 'backups'), { recursive: true })
  // 仅在默认路径下做旧库迁移（自定义路径无需迁移）
  if (!customPath) {
    try { migrateLegacyDatabase(dbPath) } catch (e) { console.error('[initDb] 迁移旧库失败：', (e as Error).message) }
    try { relocateLegacyDataDir(defaultDir) } catch (e) { console.error('[initDb] 迁移数据子目录失败：', (e as Error).message) }
  }
  assetsDir = path.join(baseDir, 'board-assets')
  fs.mkdirSync(assetsDir, { recursive: true })
  imagesDir = path.join(baseDir, 'images')
  db = new DatabaseSync(dbPath)
  db.exec('PRAGMA journal_mode = WAL')
  console.log('[initDb] 数据库文件：', dbPath)
  console.log('[initDb] 数据目录：', baseDir)
  migrate()
  // 定期 WAL checkpoint，防止长时间运行后 WAL 文件膨胀
  startWalCheckpoint()
}

function migrate() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      source_type TEXT NOT NULL DEFAULT 'manual',
      source_name TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      title TEXT NOT NULL DEFAULT '',
      author TEXT NOT NULL DEFAULT '',
      summary TEXT NOT NULL DEFAULT '',
      content_text TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'inbox',
      is_read INTEGER NOT NULL DEFAULT 0,
      published_at TEXT NOT NULL DEFAULT '',
      fetched_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(url, source_type)
    );
    CREATE TABLE IF NOT EXISTS x_reading_history (
      id TEXT PRIMARY KEY,
      handle TEXT NOT NULL,
      url TEXT NOT NULL,
      text TEXT NOT NULL,
      seen_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS x_reading_history_seen ON x_reading_history(seen_at DESC);
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL DEFAULT ''
    );
    CREATE TABLE IF NOT EXISTS feeds (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      type TEXT NOT NULL DEFAULT 'rss',
      name TEXT NOT NULL DEFAULT '',
      url TEXT NOT NULL DEFAULT '',
      config_json TEXT NOT NULL DEFAULT '',
      schedule_min INTEGER NOT NULL DEFAULT 120,
      last_fetched_at TEXT NOT NULL DEFAULT '',
      error_count INTEGER NOT NULL DEFAULT 0,
      last_error TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      etag TEXT NOT NULL DEFAULT '',
      last_modified TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS highlights (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      item_id INTEGER NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      quote TEXT NOT NULL DEFAULT '',
      note TEXT NOT NULL DEFAULT '',
      color TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS boards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL DEFAULT '未命名白板',
      snapshot_json TEXT NOT NULL DEFAULT '{}',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE IF NOT EXISTS board_cards (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER NOT NULL,
      kind TEXT NOT NULL DEFAULT 'ref',
      item_id INTEGER,
      x REAL NOT NULL DEFAULT 0,
      y REAL NOT NULL DEFAULT 0,
      w REAL NOT NULL DEFAULT 240,
      h REAL NOT NULL DEFAULT 140,
      title TEXT NOT NULL DEFAULT '',
      body TEXT NOT NULL DEFAULT '',
      payload TEXT NOT NULL DEFAULT '{}',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_board_cards_board ON board_cards(board_id);
    CREATE TABLE IF NOT EXISTS board_links (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      board_id INTEGER NOT NULL,
      from_id INTEGER NOT NULL,
      to_id INTEGER NOT NULL,
      label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(board_id, from_id, to_id)
    );
    CREATE INDEX IF NOT EXISTS idx_board_links_board ON board_links(board_id);
    CREATE TABLE IF NOT EXISTS documents (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL DEFAULT '未命名文档',
      content_json TEXT NOT NULL DEFAULT '',
      markdown_cache TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_items_status ON items(status, fetched_at DESC);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_feeds_url ON feeds(url);
  `)
  // 去重迁移：删除已存在的重复 feeds（保留最低 id）；UNIQUE INDEX 后续会兜底
  try { db.exec(`DELETE FROM feeds WHERE id NOT IN (SELECT MIN(id) FROM feeds GROUP BY url)`) } catch { /* 忽略 */ }
  // 增量列迁移（node:sqlite 无 ALTER IF NOT EXISTS，try/catch 容错）
  for (const col of ['content_html TEXT NOT NULL DEFAULT ""', 'cover_path TEXT NOT NULL DEFAULT ""', 'cover_url TEXT NOT NULL DEFAULT ""']) {
    try { db.exec(`ALTER TABLE items ADD COLUMN ${col}`) } catch { /* 列已存在 */ }
  }
  // 增加 feed_id 列（cascade delete 用）+ 给已有 RSS items 按 source_name 回填
  try { db.exec(`ALTER TABLE items ADD COLUMN feed_id INTEGER NOT NULL DEFAULT 0`) } catch { /* 列已存在 */ }
  // 一次性回填：把已有的 rss items 按 source_name 关联到 feeds；
  // COALESCE 兜底孤儿条目（源已删/改名导致子查询为 NULL），避免 NOT NULL 约束失败中断后续迁移
  try {
    db.exec(`UPDATE items SET feed_id = COALESCE((SELECT id FROM feeds WHERE feeds.name = items.source_name LIMIT 1), 0) WHERE source_type = 'rss' AND feed_id = 0`)
  } catch { /* 忽略 */ }
  // 来源抓取失败的真实原因（排查「无法获取数据」用），老库补列
  try { db.exec(`ALTER TABLE feeds ADD COLUMN last_error TEXT NOT NULL DEFAULT ''`) } catch { /* 列已存在 */ }
  // 条件请求缓存头（ETag / Last-Modified），支持 304 增量跳过下载
  try { db.exec(`ALTER TABLE feeds ADD COLUMN etag TEXT NOT NULL DEFAULT ''`) } catch { /* 列已存在 */ }
  try { db.exec(`ALTER TABLE feeds ADD COLUMN last_modified TEXT NOT NULL DEFAULT ''`) } catch { /* 列已存在 */ }
  // 媒体类型（article/podcast/video）与媒体字段：播客/视频从 RSS 抽离的地基
  try { db.exec(`ALTER TABLE feeds ADD COLUMN kind TEXT NOT NULL DEFAULT 'article'`) } catch { /* 列已存在 */ }
  for (const col of [
    'kind TEXT NOT NULL DEFAULT "article"',
    'media_url TEXT NOT NULL DEFAULT ""',
    'x_bookmark_rank TEXT',
    'x_bookmarked_at TEXT',
    'media_type TEXT NOT NULL DEFAULT ""',
    'duration INTEGER NOT NULL DEFAULT 0',
    'transcript TEXT NOT NULL DEFAULT ""'
  ]) {
    try { db.exec(`ALTER TABLE items ADD COLUMN ${col}`) } catch { /* 列已存在 */ }
  }
  // FTS5 全文索引（不可用则降级 LIKE）
  try {
    db.exec(`
      CREATE VIRTUAL TABLE IF NOT EXISTS items_fts USING fts5(
        title, summary, content_text, content='items', content_rowid='id', tokenize='unicode61'
      );
      CREATE TRIGGER IF NOT EXISTS items_ai AFTER INSERT ON items BEGIN
        INSERT INTO items_fts(rowid,title,summary,content_text) VALUES(new.id,new.title,new.summary,new.content_text); END;
      CREATE TRIGGER IF NOT EXISTS items_ad AFTER DELETE ON items BEGIN
        INSERT INTO items_fts(items_fts,rowid,title,summary,content_text) VALUES('delete',old.id,old.title,old.summary,old.content_text); END;
      CREATE TRIGGER IF NOT EXISTS items_au AFTER UPDATE ON items BEGIN
        INSERT INTO items_fts(items_fts,rowid,title,summary,content_text) VALUES('delete',old.id,old.title,old.summary,old.content_text);
        INSERT INTO items_fts(rowid,title,summary,content_text) VALUES(new.id,new.title,new.summary,new.content_text); END;
    `)
    const ftsN = (db.prepare('SELECT COUNT(*) n FROM items_fts').get() as { n: number }).n
    const itemsN = (db.prepare('SELECT COUNT(*) n FROM items').get() as { n: number }).n
    // items 与 items_fts 行数不一致时全量重建索引（兜底触发器失效 / 老库脱节）
    if (ftsN !== itemsN) db.exec(`INSERT INTO items_fts(items_fts) VALUES('rebuild')`)
  } catch { /* FTS5 不可用，降级 LIKE */ }

  // 修复旧数据中 HTML 实体编码的摘要/正文（RSS description 常把 <img> 整段编码，导致卡片与阅读区裸奔源码）
  try { repairHtmlEncodedItems() } catch (e) { console.error('[initDb] 修复 HTML 实体编码失败：', (e as Error).message) }

  // 信源发现库（feeds 工作空间迁移）：roles / rss_sources / role_source_map 三表 + 种子数据
  try { migrateDiscover() } catch (e) { console.error('[initDb] 信源发现库迁移失败：', (e as Error).message) }
  // 浏览器收藏夹：bookmark_folders / bookmark_links 两表 + 根目录
  try { migrateBookmarks() } catch (e) { console.error('[initDb] 收藏夹表迁移失败：', (e as Error).message) }
}

// ===================== 信源发现库（feeds 工作空间迁移） =====================
function migrateDiscover() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS roles (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT    NOT NULL UNIQUE,
      domain      TEXT    NOT NULL,
      description TEXT
    );
    CREATE TABLE IF NOT EXISTS rss_sources (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      title       TEXT    NOT NULL,
      xml_url     TEXT    NOT NULL UNIQUE,
      html_url    TEXT,
      source_type TEXT    NOT NULL,
      tier        TEXT    NOT NULL,
      stars       INTEGER NOT NULL,
      tags        TEXT    DEFAULT '[]',
      language    TEXT    DEFAULT 'zh',
      description TEXT
    );
    CREATE TABLE IF NOT EXISTS role_source_map (
      role_id      INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
      source_id    INTEGER NOT NULL REFERENCES rss_sources(id) ON DELETE CASCADE,
      priority     TEXT    NOT NULL DEFAULT '选配',
      match_reason TEXT,
      PRIMARY KEY (role_id, source_id)
    );
  CREATE INDEX IF NOT EXISTS idx_rsm_source ON role_source_map(source_id);
  CREATE INDEX IF NOT EXISTS idx_rsm_role   ON role_source_map(role_id);
  `)
  seedDiscover()
  // 增量合并：把最新打包内的候选源同步进老用户库（见下方函数说明）
  syncDiscoverSources()
}

/** 首次启动一次性导入候选源 + 65 角色 + 角色映射（settings 标记防重复） */
function seedDiscover() {
  if (getSetting('discover_seeded') === '1') return
  const existing = (db.prepare('SELECT COUNT(*) c FROM rss_sources').get() as { c: number }).c
  if (existing > 0) { setSetting('discover_seeded', '1'); return }
  db.exec('BEGIN')
  try {
    const insRole = db.prepare('INSERT INTO roles (name, domain, description) VALUES (?, ?, ?)')
    for (const r of DISCOVER_ROLES) insRole.run(r.name, r.domain, r.description)

    const insSrc = db.prepare('INSERT INTO rss_sources (title, xml_url, html_url, source_type, tier, stars, tags, language, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    for (const s of DISCOVER_SOURCES) {
      insSrc.run(s[0], s[1], s[2], s[3], s[4], s[5], JSON.stringify(s[6]), s[7], s[8])
    }

    const insMap = db.prepare('INSERT INTO role_source_map (role_id, source_id, priority) VALUES (?, ?, ?)')
    for (const [ri, si, prio] of ROLE_SOURCE_MAP) {
      insMap.run(ri + 1, si + 1, prio)
    }
    db.exec('COMMIT')
    setSetting('discover_seeded', '1')
    console.log(`[seedDiscover] 导入 ${DISCOVER_SOURCES.length} 源 / ${DISCOVER_ROLES.length} 角色 / ${ROLE_SOURCE_MAP.length} 映射`)
  } catch (e) {
    db.exec('ROLLBACK')
    console.error('[seedDiscover] 失败：', (e as Error).message)
  }
}

/**
 * 增量同步（幂等，可每次启动调用）：把打包内最新候选源合并进运行时库。
 * - 按 xml_url 做 INSERT OR IGNORE，绝不删除 / 覆盖用户已有订阅与已导入候选源；
 * - roles 按 name 去重；role_source_map 按 (role_id, source_id) 去重；
 * - 新版本打包后，老用户首次启动即可在「信源发现」看到新增候选源，无需清库重置。
 * 这样「默认 app 打包」的信源数据更新后，已安装用户也能同步拿到，而不只是全新安装。
 */
function syncDiscoverSources() {
  const insRole = db.prepare('INSERT OR IGNORE INTO roles (name, domain, description) VALUES (?, ?, ?)')
  const insSrc = db.prepare('INSERT OR IGNORE INTO rss_sources (title, xml_url, html_url, source_type, tier, stars, tags, language, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const getSrcId = db.prepare('SELECT id FROM rss_sources WHERE xml_url = ?')
  const insMap = db.prepare('INSERT OR IGNORE INTO role_source_map (role_id, source_id, priority) VALUES (?, ?, ?)')
  db.exec('BEGIN')
  try {
    for (const r of DISCOVER_ROLES) insRole.run(r.name, r.domain, r.description)
    for (const s of DISCOVER_SOURCES) {
      insSrc.run(s[0], s[1], s[2], s[3], s[4], s[5], JSON.stringify(s[6]), s[7], s[8])
    }
    for (const [ri, si, prio] of ROLE_SOURCE_MAP) {
      const row = getSrcId.get(DISCOVER_SOURCES[si][1]) as { id: number } | undefined
      if (row) insMap.run(ri + 1, row.id, prio)
    }
    db.exec('COMMIT')
    setSetting('discover_seeded', '1')
    const total = (db.prepare('SELECT COUNT(*) c FROM rss_sources').get() as { c: number }).c
    console.log(`[syncDiscoverSources] 已合并候选源，rss_sources 现共 ${total} 条`)
  } catch (e) {
    db.exec('ROLLBACK')
    console.error('[syncDiscoverSources] 失败：', (e as Error).message)
  }
}

/** 一次性修复：把 summary / content_html / content_text 中仍含 &lt; &gt; 等实体编码的行清洗还原。
 * 注意：summary 只取前 300 字符，不能用来反推完整 content_html，因此 content_html 为空时保持为空，
 * 等下次非 304 刷新时由 rss.ts 写入完整 decoded HTML。
 */
function repairHtmlEncodedItems(): number {
  const rows = db.prepare(`
    SELECT id, summary, content_text, content_html FROM items
    WHERE summary LIKE '%&lt;%' OR summary LIKE '%&gt;%'
       OR content_text LIKE '%&lt;%' OR content_text LIKE '%&gt;%'
       OR content_html LIKE '%&lt;%' OR content_html LIKE '%&gt;%'
  `).all() as Array<{ id: number; summary: string; content_text: string; content_html: string }>
  if (!rows.length) return 0
  const update = db.prepare('UPDATE items SET summary = ?, content_text = ?, content_html = ? WHERE id = ?')
  let fixed = 0
  for (const row of rows) {
    const summary = htmlToSnippet(row.summary)
    const contentText = htmlToSnippet(row.content_text)
    const contentHtml = row.content_html ? decodeHtmlEntities(row.content_html) : ''
    update.run(summary, contentText, contentHtml, row.id)
    fixed++
  }
  console.log(`[initDb] 修复 ${fixed} 条 HTML 实体编码的摘要/正文`)
  return fixed
}

export type View = 'rss' | 'podcast' | 'video' | 'later' | 'favorite' | 'archived' | 'all'

/** 列表投影：只取列表/卡片需要的列，避免把整篇正文（content_html / content_text）跨 IPC 传来传去（性能优化 #1） */
export interface ItemRow {
  id: number
  source_type: SourceType
  source_name: string
  url: string
  title: string
  author: string
  summary: string
  cover_url: string
  cover_path: string
  status: ItemStatus
  is_read: number
  published_at: string
  fetched_at: string
}

const LIST_COLS = 'i.id,i.source_type,i.source_name,i.url,i.title,i.author,i.summary,i.cover_url,i.cover_path,i.status,i.is_read,i.published_at,i.fetched_at,i.kind,i.media_url,i.media_type,i.duration,i.x_bookmarked_at'

function hasFts(): boolean {
  return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='items_fts'").get()
}

function sanitizeMatch(input: string): string {
  // 把用户输入拆词、各自加引号，防止 FTS5 操作符注入；支持前缀匹配
  return input.split(/\s+/).filter(Boolean).map((t) => `"${t.replace(/"/g, '""')}"*`).join(' ')
}

function buildListWhere(view: View, search: string, sourceType: string | null, sourceName: string | null): { where: string; args: SQLInputValue[] } {
  const args: SQLInputValue[] = []
  const conds: string[] = []
  if (search && hasFts()) {
    conds.push('i.id IN (SELECT rowid FROM items_fts WHERE items_fts MATCH ?)')
    args.push(sanitizeMatch(search))
  } else if (search) {
    conds.push('(i.title LIKE ? OR i.summary LIKE ? OR i.content_text LIKE ?)')
    const q = `%${search}%`; args.push(q, q, q)
  }
  // 按来源过滤（GitHub ★ / Twitter 书签）时忽略 status 视图，展示该来源全部条目
  // '__search_all__' = 全局搜索模式（Cmd+K），不按来源类型过滤，搜索全部条目
  if (sourceType && sourceType !== '__search_all__') {
    conds.push('i.source_type = ?'); args.push(sourceType)
  } else if (sourceType !== '__search_all__') {
    if (view === 'later' || view === 'favorite') {
      // 「稍后读」与「标星收藏」跨来源聚合（包含 GitHub ★ 与 X 书签），形成统一知识漏斗
      conds.push('i.status = ?'); args.push(view)
    } else {
      // GitHub ★ / X 书签是独立侧栏集合，不混入 RSS 订阅流（含「全部」/「未读」），避免主阅读流被淹没
      conds.push("i.source_type NOT IN ('github','x_bookmark')")
      // 「未读订阅（rss）」统一包含所有未读订阅（图文/播客/视频），不再强拆孤岛；播客/视频作为按需筛选态
      if (view === 'rss') { conds.push("i.status = 'inbox' AND i.is_read = 0") }
      else if (view === 'podcast') { conds.push("i.status = 'inbox' AND i.is_read = 0 AND i.kind = 'podcast'") }
      else if (view === 'video') { conds.push("i.status = 'inbox' AND i.is_read = 0 AND i.kind = 'video'") }
      else if (view !== 'all') { conds.push('i.status = ?'); args.push(view) }
    }
  }
  // 按订阅源名称（source_name，即 feed.name）筛选；与上方视图条件叠加
  if (sourceName) { conds.push('i.source_name = ?'); args.push(sourceName) }
  const where = conds.length ? 'WHERE ' + conds.join(' AND ') : ''
  return { where, args }
}

/** 分页列表：按订阅源翻页浏览历史条目，每次一页 15 条 */
export function listItemsPage(view: View, search: string, sourceType: string | null, sourceName: string | null, page: number, pageSize: number): ItemRow[] {
  const { where, args } = buildListWhere(view, search, sourceType, sourceName)
  const orderBy = sourceType === 'x_bookmark'
    ? 'i.x_bookmark_rank DESC, i.fetched_at DESC, i.id DESC'
    : 'COALESCE(i.published_at, i.fetched_at) DESC'
  const limitArgs: SQLInputValue[] = [...args, pageSize, page * pageSize]
  console.log('[listItemsPage]', { view, search, sourceType, sourceName, page, pageSize, where, args })
  const rows = search && hasFts()
    ? db.prepare(`SELECT ${LIST_COLS} FROM items i ${where} ORDER BY (SELECT rank FROM items_fts WHERE rowid = i.id) LIMIT ? OFFSET ?`).all(...limitArgs) as unknown as ItemRow[]
    : db.prepare(`SELECT ${LIST_COLS} FROM items i ${where} ORDER BY ${orderBy} LIMIT ? OFFSET ?`).all(...limitArgs) as unknown as ItemRow[]
  console.log('[listItemsPage] returned', rows.length)
  return rows
}

export function listItems(view: View, search: string, sourceType?: string | null, sourceName?: string | null): ItemRow[] {
  return listItemsPage(view, search, sourceType ?? null, sourceName ?? null, 0, sourceType === 'x_bookmark' ? -1 : 500)
}

/** 各来源条目计数，供侧边栏 GitHub ★ / Twitter 书签 等分区显示数量 */
export function sourceCounts(): Record<string, number> {
  const rows = db.prepare('SELECT source_type, COUNT(*) AS n FROM items GROUP BY source_type').all() as unknown as Array<{ source_type: string; n: number }>
  const c: Record<string, number> = {}
  for (const r of rows) c[r.source_type] = r.n
  return c
}

/** 详情接口：按需取单条完整数据（含正文），避免列表把正文全量传来（性能优化 #1） */
export function getItem(id: number): Item | undefined {
  return db.prepare('SELECT * FROM items WHERE id = ?').get(id) as Item | undefined
}

export function counts(): Record<View, number> {
  const row = db.prepare(`
    SELECT
      COALESCE(SUM(CASE WHEN status = 'inbox' AND is_read = 0 AND source_type NOT IN ('github','x_bookmark') THEN 1 ELSE 0 END), 0) AS rss,
      COALESCE(SUM(CASE WHEN status = 'inbox' AND is_read = 0 AND kind = 'podcast' AND source_type NOT IN ('github','x_bookmark') THEN 1 ELSE 0 END), 0) AS podcast,
      COALESCE(SUM(CASE WHEN status = 'inbox' AND is_read = 0 AND kind = 'video' AND source_type NOT IN ('github','x_bookmark') THEN 1 ELSE 0 END), 0) AS video,
      COALESCE(SUM(CASE WHEN status = 'later' THEN 1 ELSE 0 END), 0) AS later,
      COALESCE(SUM(CASE WHEN status = 'favorite' THEN 1 ELSE 0 END), 0) AS favorite,
      COALESCE(SUM(CASE WHEN status = 'archived' AND source_type NOT IN ('github','x_bookmark') THEN 1 ELSE 0 END), 0) AS archived,
      COALESCE(SUM(CASE WHEN source_type NOT IN ('github','x_bookmark') THEN 1 ELSE 0 END), 0) AS "all"
    FROM items
  `).get() as unknown as Record<View, number>
  return row
}

export function updateStatus(id: number, status: ItemStatus) {
  db.prepare('UPDATE items SET status = ?, is_read = 1 WHERE id = ?').run(status, id)
}

export function markRead(id: number) {
  db.prepare('UPDATE items SET is_read = 1 WHERE id = ?').run(id)
}
/** 显式设置已读/未读（卡片列表的「已读」图标可切换） */
export function setRead(id: number, isRead: boolean) {
  db.prepare('UPDATE items SET is_read = ? WHERE id = ?').run(isRead ? 1 : 0, id)
}
/** 删除单条条目（item_tags 通过 ON DELETE CASCADE 自动清理；白板引用卡片保留自身副本） */
export function deleteItem(id: number): { removed: boolean } {
  const r = db.prepare('DELETE FROM items WHERE id = ?').run(id)
  return { removed: r.changes > 0 }
}

export function addItem(input: Partial<Item>): { id: number } {
  const r = db.prepare(`INSERT OR IGNORE INTO items (source_type, source_name, url, title, author, summary, content_text, cover_url, status, published_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'inbox', datetime('now'))`)
    .run(input.source_type ?? 'manual', input.source_name ?? '手动收集', input.url ?? '',
      input.title ?? '', input.author ?? '', input.summary ?? '', input.content_text ?? '', input.cover_url ?? '')
  return { id: Number(r.lastInsertRowid) }
}

export function listTags(): Array<{ id: number; name: string; color: string }> {
  return db.prepare('SELECT * FROM tags ORDER BY name').all() as unknown as Array<{ id: number; name: string; color: string }>
}

export function getSetting(key: string): string | undefined {
  const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  return r?.value
}

export function setSetting(key: string, value: string) {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value)
}

// ===================== Feeds（订阅源） =====================
export function listFeeds(): Feed[] {
  return db.prepare('SELECT * FROM feeds ORDER BY created_at DESC').all() as unknown as Feed[]
}

/** 分页列出已订阅源（RSS 管理页用） */
export function listFeedsPage(page: number, pageSize: number): Feed[] {
  return db.prepare('SELECT * FROM feeds ORDER BY created_at DESC LIMIT ? OFFSET ?').all(pageSize, page * pageSize) as unknown as Feed[]
}

/** 已订阅源总数 */
export function countFeeds(): number {
  return (db.prepare('SELECT COUNT(*) as c FROM feeds').get() as unknown as { c: number }).c
}
export function addFeed(f: { type: string; name: string; url: string; schedule_min?: number; config_json?: string; kind?: MediaKind }): Feed {
  // 幂等：相同 url 已存在时返回已有源，避免 UNIQUE(url) 约束抛错（手动添加与 Discover 批量行为一致）
  if (feedExists(f.url)) {
    const existing = listFeeds().find((x) => x.url === f.url)
    if (existing) return existing
  }
  const r = db.prepare('INSERT OR IGNORE INTO feeds (type, name, url, schedule_min, config_json, kind) VALUES (?, ?, ?, ?, ?, ?)')
    .run(f.type, f.name, f.url, f.schedule_min ?? 120, f.config_json ?? '', f.kind ?? 'article')
  return { id: Number(r.lastInsertRowid), type: f.type, name: f.name, url: f.url, config_json: f.config_json ?? '', schedule_min: f.schedule_min ?? 120, last_fetched_at: '', error_count: 0, last_error: '', enabled: 1, etag: '', last_modified: '', kind: f.kind ?? 'article' }
}
export function deleteFeed(id: number) {
  // 级联删除该订阅源已下载的待阅读内容
  // 优先按 feed_id 删（新数据）；同时按 source_name 兜底（兼容旧数据/重命名前已下载的条目）
  const f = db.prepare('SELECT name FROM feeds WHERE id = ?').get(id) as { name: string } | undefined
  if (f) {
    db.prepare(`DELETE FROM items WHERE source_type = 'rss' AND feed_id = ?`).run(id)
    if (f.name) db.prepare(`DELETE FROM items WHERE source_type = 'rss' AND feed_id = 0 AND source_name = ?`).run(f.name)
  }
  db.prepare('DELETE FROM feeds WHERE id = ?').run(id)
}
export function feedExists(url: string): boolean {
  return !!db.prepare('SELECT 1 FROM feeds WHERE url = ?').get(url)
}
export function dueFeeds(): Feed[] {
  return db.prepare(`SELECT * FROM feeds WHERE enabled = 1 AND (
      last_fetched_at = '' OR
      (julianday('now') - julianday(last_fetched_at)) * 1440 >= schedule_min
    ) ORDER BY last_fetched_at ASC`).all() as unknown as Feed[]
}
export function markFeedFetched(id: number, error: boolean, errMsg?: string, etag?: string, lastModified?: string) {
  if (error) db.prepare(`UPDATE feeds SET last_fetched_at = datetime('now'), error_count = error_count + 1, last_error = ? WHERE id = ?`).run(errMsg ? String(errMsg).slice(0, 300) : '', id)
  // 成功：复位错误并回存缓存头（304 时 etag/last_modified 为空 → 保留原值，故仅在前述非空时覆盖）
  else db.prepare(`UPDATE feeds SET last_fetched_at = datetime('now'), error_count = 0, last_error = '', etag = ?, last_modified = ? WHERE id = ?`).run(etag ?? '', lastModified ?? '', id)
}

// ===================== upsertItem（采集器去重写入） =====================
export function upsertItem(input: Partial<Item>): { id: number; changed: boolean; inserted: boolean } {
  const url = input.url ?? ''
  const st = input.source_type ?? 'manual'
  const existing = db.prepare('SELECT id, title, author, summary, content_text, content_html, cover_url, kind, media_url, media_type, duration, published_at, fetched_at FROM items WHERE url = ? AND source_type = ?').get(url, st) as
    { id: number; title: string; author: string; summary: string; content_text: string; content_html: string; cover_url: string; kind: string; media_url: string; media_type: string; duration: number; published_at: string; fetched_at: string } | undefined

  // 未显式传入的字段保留库内已有值，避免增量同步 GitHub Star 时清空已缓存的 README（content_html）或描述（content_text）
  const nextTitle = input.title !== undefined ? input.title : (existing?.title ?? '')
  const nextAuthor = input.author !== undefined ? input.author : (existing?.author ?? '')
  const nextSummary = input.summary !== undefined ? input.summary : (existing?.summary ?? '')
  const nextContentText = input.content_text !== undefined ? input.content_text : (existing?.content_text ?? '')
  const nextContentHtml = input.content_html !== undefined ? input.content_html : (existing?.content_html ?? '')
  const nextCoverUrl = input.cover_url !== undefined ? input.cover_url : (existing?.cover_url ?? '')
  const nextKind = input.kind !== undefined ? input.kind : (existing?.kind ?? 'article')
  const nextMediaUrl = input.media_url !== undefined ? input.media_url : (existing?.media_url ?? '')
  const nextMediaType = input.media_type !== undefined ? input.media_type : (existing?.media_type ?? '')
  const nextDuration = input.duration !== undefined ? input.duration : (existing?.duration ?? 0)

  if (existing) {
    // 内容完全相同则跳过（避免每次抓取都触发表上的 FTS5 触发器重建索引，写放大修复 #10）
    const same =
      existing.title === nextTitle &&
      existing.author === nextAuthor &&
      existing.summary === nextSummary &&
      existing.content_text === nextContentText &&
      existing.content_html === nextContentHtml &&
      existing.cover_url === nextCoverUrl &&
      existing.kind === nextKind &&
      existing.media_url === nextMediaUrl &&
      existing.media_type === nextMediaType &&
      existing.duration === nextDuration &&
      !(st === 'x_bookmark' && input.published_at && input.published_at !== existing.published_at)
    if (same) return { id: existing.id, changed: false, inserted: false }
  }
  // 增量更新策略：已有条目不覆盖 published_at（除非原来就没有）
  // 防止 RSS 源重新生成 pubDate 导致历史时间被冲掉
  let finalPubDate = input.published_at ?? new Date().toISOString()
  if (existing && existing.published_at && !(st === 'x_bookmark' && input.published_at)) {
    // 已有条目：检测原 published_at 是否是回退值（与 fetched_at 几乎同时）
    try {
      const pd = new Date(existing.published_at.includes('T') ? existing.published_at : existing.published_at.replace(' ', 'T') + 'Z')
      const fd = new Date(existing.fetched_at.includes('T') ? existing.fetched_at : existing.fetched_at.replace(' ', 'T') + 'Z')
      const wasFallback = Math.abs(pd.getTime() - fd.getTime()) < 60_000
      // 原来是回退值且新值有真实日期 → 更新；否则保留原值
      if (!wasFallback) {
        finalPubDate = existing.published_at
      }
    } catch { finalPubDate = existing.published_at }
  }
  const r = db.prepare(`INSERT INTO items (source_type, source_name, url, title, author, summary, content_text, content_html, cover_url, status, published_at, feed_id, kind, media_url, media_type, duration)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'inbox', ?, ?, ?, ?, ?, ?)
    ON CONFLICT(url, source_type) DO UPDATE SET
      title = excluded.title, author = excluded.author, summary = excluded.summary,
      content_text = excluded.content_text, content_html = excluded.content_html,
      cover_url = excluded.cover_url, published_at = excluded.published_at,
      feed_id = excluded.feed_id, kind = excluded.kind,
      media_url = excluded.media_url, media_type = excluded.media_type, duration = excluded.duration`)
    .run(st, input.source_name ?? '', url,
      nextTitle, nextAuthor, nextSummary, nextContentText,
      nextContentHtml, nextCoverUrl, finalPubDate,
      input.feed_id ?? 0, nextKind, nextMediaUrl, nextMediaType, nextDuration)
  const id = existing?.id ?? Number(r.lastInsertRowid)
  // 手动同步 items_fts：先删该 rowid 再重插（覆盖 ON CONFLICT UPDATE 路径触发器可能失效的情况，确保 FTS 索引与 items 一致）
  if (id) {
    try {
      db.prepare(`INSERT INTO items_fts(items_fts, rowid) VALUES('delete', ?)`).run(id)
      db.prepare(`INSERT INTO items_fts(rowid, title, summary, content_text) VALUES (?,?,?,?)`).run(id, nextTitle, nextSummary, nextContentText)
    } catch { /* FTS5 不可用时忽略 */ }
  }
  return { id, changed: r.changes > 0, inserted: !existing }
}

/**
 * 仅当条目当前无封面时补一个（不覆盖已有 og:image）。
 * 用于 RSS 自带缩略图给预算外条目兜底，避免把已抓取到的更好封面降级成媒体缩略图。
 */
export function fillCoverIfEmpty(id: number, url: string): boolean {
  if (!url) return false
  const cur = db.prepare('SELECT cover_url, cover_path FROM items WHERE id = ?').get(id) as
    { cover_url: string; cover_path: string } | undefined
  if (!cur) return false
  if (cur.cover_url || cur.cover_path) return false
  db.prepare('UPDATE items SET cover_url = ? WHERE id = ?').run(url, id)
  return true
}

/** 封面下载并发限制：最多同时 3 个，防止占满 HTTP 连接池影响主流程 */
let coverActive = 0
const coverQueue: Array<() => void> = []
const COVER_CONCURRENCY = 3

/** 下载封面到本地 images/，离线可用（配合画廊/白板，修复 #8 封面本地化） */
export async function storeCover(id: number, url: string): Promise<void> {
  if (!url || !imagesDir) return
  // 排队等信号量
  if (coverActive >= COVER_CONCURRENCY) {
    await new Promise<void>((resolve) => coverQueue.push(resolve))
  }
  coverActive++
  try {
    const res = await fetch(url, { headers: { 'User-Agent': 'Capybara' }, signal: AbortSignal.timeout(15_000) })
    if (!res.ok) return
    const buf = Buffer.from(await res.arrayBuffer())
    let ext = path.extname(new URL(url).pathname)
    if (ext.length > 5 || ext.length < 2) ext = '.jpg'
    const file = path.join(imagesDir, `${id}${ext}`)
    fs.writeFileSync(file, buf)
    db.prepare('UPDATE items SET cover_path = ? WHERE id = ?').run(`${id}${ext}`, id)
  } catch { /* 封面下载失败不阻塞主流程 */ }
  finally {
    coverActive--
    coverQueue.shift()?.()
  }
}

/** 数据保留策略：清理过量/过旧条目，但永久保留“已收藏 / 白板引用 / GitHub ★ / X 书签”（修复 #11） */
export function enforceRetention(maxTotal = 8000, keepArchived = 3000): { removed: number } {
  const whereSafe = (extra: string) =>
    `${extra} AND id NOT IN (SELECT COALESCE(item_id,-1) FROM board_cards) AND status != 'favorite' AND source_type NOT IN ('github','x_bookmark')`
  // 1) 归档超量：保留最新 keepArchived 条，删除更旧的归档
  db.prepare(`DELETE FROM items WHERE ${whereSafe("status = 'archived'")} AND id IN (
    SELECT id FROM items WHERE ${whereSafe("status = 'archived'")} ORDER BY fetched_at DESC LIMIT -1 OFFSET ?)`).run(keepArchived)
  // 2) 总量封顶：保留最新 maxTotal 条，删除更旧的
  db.prepare(`DELETE FROM items WHERE ${whereSafe('1=1')} AND id IN (
    SELECT id FROM items WHERE ${whereSafe('1=1')} ORDER BY fetched_at DESC LIMIT -1 OFFSET ?)`).run(maxTotal)
  // 3) 维护 FTS 索引与体积
  try { db.exec('INSERT INTO items_fts(items_fts) VALUES("optimize")') } catch { /* */ }
  return { removed: 0 }
}

/** 按来源类型批量删除条目（例如切换 GitHub 账号或清空本地 GitHub ★ 缓存） */
export function deleteItemsBySource(sourceType: SourceType): number {
  const ids = db.prepare('SELECT id FROM items WHERE source_type = ?').all(sourceType) as Array<{ id: number }>
  const r = db.prepare('DELETE FROM items WHERE source_type = ?').run(sourceType)
  for (const { id } of ids) {
    try { db.prepare(`INSERT INTO items_fts(items_fts, rowid) VALUES('delete', ?)`).run(id) } catch { /* */ }
  }
  try { db.exec('INSERT INTO items_fts(items_fts) VALUES("optimize")') } catch { /* */ }
  return Number(r.changes)
}

/**
 * 用户触发的保留策略清理（设置 → 操作 → 立即清理）。
 * 仅清理「已归档」且抓取早于 keepArchivedDays 天的条目，以及单库超出 maxItems 时
 * 最旧的归档；白板引用、收藏、GitHub ★ 与 X 书签永不被自动清理。返回实际删除条数。
 */
export function purgeOldItems(keepArchivedDays: number, maxItems: number): { purged: number } {
  const safe = "id NOT IN (SELECT COALESCE(item_id,-1) FROM board_cards) AND status != 'favorite' AND source_type NOT IN ('github','x_bookmark')"
  const before = (db.prepare('SELECT COUNT(*) AS c FROM items').get() as { c: number }).c
  const days = Math.max(0, Math.floor(keepArchivedDays))
  if (days > 0) {
    db.prepare(`DELETE FROM items WHERE status = 'archived' AND ${safe} AND datetime(fetched_at) < datetime('now', '-' || ? || ' days')`).run(days)
  }
  const cap = Math.max(100, Math.floor(maxItems))
  db.prepare(`DELETE FROM items WHERE ${safe} AND id IN (
    SELECT id FROM items WHERE ${safe} ORDER BY datetime(fetched_at) DESC LIMIT -1 OFFSET ?)`).run(cap)
  try { db.exec('INSERT INTO items_fts(items_fts) VALUES("optimize")') } catch { /* */ }
  const after = (db.prepare('SELECT COUNT(*) AS c FROM items').get() as { c: number }).c
  return { purged: Math.max(0, before - after) }
}

/** 批量添加订阅源（来源管理批量导入，减少 IPC 往返） */
export function addFeeds(list: Array<{ type: string; name: string; url: string; schedule_min?: number; kind?: MediaKind }>): number {
  // 先去重入参，再 INSERT OR IGNORE 兜底（DB 有 UNIQUE INDEX）
  const seen = new Set<string>()
  const stmt = db.prepare('INSERT OR IGNORE INTO feeds (type, name, url, schedule_min, kind) VALUES (?, ?, ?, ?, ?)')
  let added = 0
  for (const f of list) {
    if (seen.has(f.url)) continue
    seen.add(f.url)
    const r = stmt.run(f.type, f.name, f.url, f.schedule_min ?? 120, f.kind ?? 'article'); if (r.changes) added++
  }
  return added
}

/** 批量操作（修复 #19）：按视图标记全部已读 / 清空收集箱 */
export function markAllRead(view: View) {
  if (view === 'rss' || view === 'podcast' || view === 'video') {
    const kind = view === 'rss' ? 'article' : view
    db.prepare("UPDATE items SET is_read = 1 WHERE status = 'inbox' AND is_read = 0 AND kind = ? AND source_type NOT IN ('github','x_bookmark')").run(kind)
  }
  else if (view === 'all') db.prepare("UPDATE items SET is_read = 1 WHERE status != 'favorite' AND source_type NOT IN ('github','x_bookmark')").run()
  else db.prepare('UPDATE items SET is_read = 1 WHERE status = ?').run(view)
}
export function clearInbox() {
  db.prepare("DELETE FROM items WHERE status = 'inbox' AND id NOT IN (SELECT COALESCE(item_id,-1) FROM board_cards)").run()
}

export function recordXReadingHistory(posts: Omit<XReadingHistoryEntry, 'seenAt'>[]): void {
  const insert = db.prepare(`INSERT INTO x_reading_history(id, handle, url, text, seen_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET handle=excluded.handle, url=excluded.url, text=excluded.text, seen_at=excluded.seen_at`)
  const seenAt = Date.now()
  db.exec('BEGIN IMMEDIATE')
  try {
    for (const post of posts) insert.run(post.id, post.handle, post.url, post.text, seenAt)
    db.exec(`DELETE FROM x_reading_history WHERE id IN (
      SELECT id FROM x_reading_history ORDER BY seen_at DESC, id DESC LIMIT -1 OFFSET 500
    )`)
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function listXReadingHistory(query: string): XReadingHistoryEntry[] {
  const term = query.trim().replace(/^@/, '').toLowerCase().slice(0, 160)
  return db.prepare(`SELECT id, handle, url, text, seen_at AS seenAt FROM x_reading_history
    WHERE instr(lower(handle || ' ' || text), ?) > 0 ORDER BY seen_at DESC, id DESC LIMIT 100`)
    .all(term) as unknown as XReadingHistoryEntry[]
}

export function clearXReadingHistory(): void {
  db.exec('DELETE FROM x_reading_history')
}

// ===================== Boards（白板） =====================
export function listBoards(): Board[] {
  return db.prepare('SELECT id, name, updated_at FROM boards ORDER BY updated_at DESC').all() as unknown as Board[]
}
export function createBoard(name: string): Board {
  const r = db.prepare('INSERT INTO boards (name) VALUES (?)').run(name || '未命名白板')
  return { id: Number(r.lastInsertRowid), name: name || '未命名白板', updated_at: new Date().toISOString() }
}

// ===================== Board Cards（白板卡片，独立持久化） =====================
export interface StoredCard {
  id: number
  board_id: number
  kind: 'ref' | 'text' | 'link' | 'image' | 'file' | 'video'
  item_id: number | null
  x: number; y: number; w: number; h: number
  title: string; body: string; payload: string
  created_at: string
}
export interface NewCard {
  board_id: number
  kind: 'ref' | 'text' | 'link' | 'image' | 'file' | 'video'
  item_id: number | null
  x: number; y: number; w: number; h: number
  title: string; body: string; payload: string
  _sourcePath?: string
}

function getCard(id: number): StoredCard {
  return db.prepare('SELECT * FROM board_cards WHERE id = ?').get(id) as unknown as StoredCard
}

/** 把本地文件拷入 board-assets 目录，以 cardId 命名，避免重名；返回可被 board-asset:// 协议访问的元数据 */
function stageAsset(sourcePath: string, cardId: number, move = false): { file: string; name: string; size: number; mime: string } {
  const ext = path.extname(sourcePath) || ''
  const name = path.basename(sourcePath)
  const dest = path.join(assetsDir, `${cardId}${ext}`)
  const size = fs.statSync(sourcePath).size
  if (move) fs.renameSync(sourcePath, dest)
  else fs.copyFileSync(sourcePath, dest)
  return { file: `${cardId}${ext}`, name, size, mime: '' }
}

function removeAsset(payload: string) {
  try { const p = JSON.parse(payload || '{}'); if (p.file) fs.unlinkSync(path.join(assetsDir, p.file)) } catch { /* 已不存在 */ }
}

function migrateSnapshotToCards(boardId: number) {
  const existing = db.prepare('SELECT COUNT(*) n FROM board_cards WHERE board_id = ?').get(boardId) as { n: number }
  if (existing.n > 0) return
  const b = db.prepare('SELECT snapshot_json FROM boards WHERE id = ?').get(boardId) as { snapshot_json: string }
  let nodes: Array<{ itemId?: number; x?: number; y?: number; w?: number; h?: number }> = []
  try { nodes = JSON.parse(b.snapshot_json || '{}').nodes || [] } catch { nodes = [] }
  if (!nodes.length) return
  const stmt = db.prepare(`INSERT INTO board_cards (board_id, kind, item_id, x, y, w, h) VALUES (?, 'ref', ?, ?, ?, ?, ?)`)
  for (const n of nodes) stmt.run(boardId, n.itemId ?? null, n.x ?? 0, n.y ?? 0, n.w ?? 240, n.h ?? 140)
}

export function listCards(boardId: number): StoredCard[] {
  migrateSnapshotToCards(boardId)
  return db.prepare('SELECT * FROM board_cards WHERE board_id = ? ORDER BY created_at ASC, id ASC').all(boardId) as unknown as StoredCard[]
}

export function addCard(c: NewCard, moveAsset = false): StoredCard {
  const r = db.prepare(`INSERT INTO board_cards (board_id, kind, item_id, x, y, w, h, title, body, payload)
    VALUES (?,?,?,?,?,?,?,?,?,?)`)
    .run(c.board_id, c.kind, c.item_id ?? null, c.x, c.y, c.w, c.h, c.title, c.body, c.payload || '{}')
  const id = Number(r.lastInsertRowid)
  if (c._sourcePath && (c.kind === 'image' || c.kind === 'file' || c.kind === 'video')) {
    const p = JSON.parse(c.payload || '{}')
    if (c.kind === 'video' && !moveAsset) {
      // 视频只引用原始路径，不拷贝（文件通常很大，拷贝浪费空间）
      p.localPath = c._sourcePath
      p.name = path.basename(c._sourcePath)
      try { p.size = fs.statSync(c._sourcePath).size } catch { p.size = 0 }
      p.mime = ''
    } else {
      // 图片/文件仍拷贝到 board-assets
      let meta
      try {
        meta = stageAsset(c._sourcePath, id, moveAsset)
      } catch (error) {
        db.prepare('DELETE FROM board_cards WHERE id = ?').run(id)
        throw error
      }
      p.file = meta.file; p.name = meta.name; p.size = meta.size; p.mime = meta.mime
    }
    try {
      db.prepare('UPDATE board_cards SET payload = ? WHERE id = ?').run(JSON.stringify(p), id)
    } catch (error) {
      if (moveAsset && p.file) fs.rmSync(path.join(assetsDir, p.file), { force: true })
      db.prepare('DELETE FROM board_cards WHERE id = ?').run(id)
      throw error
    }
  }
  return getCard(id)
}

export function updateCard(
  id: number,
  patch: Partial<{ title: string; body: string; payload: string; w: number; h: number; kind: string; item_id: number | null }>,
  _sourcePath?: string
): StoredCard {
  const cur = getCard(id)
  let payload = patch.payload ?? cur.payload
  const isAsset = cur.kind === 'image' || cur.kind === 'file' || cur.kind === 'video'
  if (_sourcePath && isAsset) {
    const p = JSON.parse(payload || '{}')
    if (cur.kind === 'video') {
      // 视频只引用路径，不拷贝
      p.localPath = _sourcePath
      p.name = path.basename(_sourcePath)
      try { p.size = fs.statSync(_sourcePath).size } catch { p.size = 0 }
      p.mime = ''
    } else {
      // 图片/文件替换时删除旧拷贝
      removeAsset(cur.payload)
      const meta = stageAsset(_sourcePath, id)
      p.file = meta.file; p.name = meta.name; p.size = meta.size; p.mime = meta.mime
    }
    payload = JSON.stringify(p)
  }
  const sets: string[] = []
  const args: SQLInputValue[] = []
  if (patch.title !== undefined) { sets.push('title = ?'); args.push(patch.title) }
  if (patch.body !== undefined) { sets.push('body = ?'); args.push(patch.body) }
  if (patch.payload !== undefined || _sourcePath) { sets.push('payload = ?'); args.push(payload) }
  if (patch.w !== undefined) { sets.push('w = ?'); args.push(patch.w) }
  if (patch.h !== undefined) { sets.push('h = ?'); args.push(patch.h) }
  if (patch.kind !== undefined) { sets.push('kind = ?'); args.push(patch.kind) }
  if (patch.item_id !== undefined) { sets.push('item_id = ?'); args.push(patch.item_id) }
  if (sets.length) { args.push(id); db.prepare(`UPDATE board_cards SET ${sets.join(', ')} WHERE id = ?`).run(...args) }
  return getCard(id)
}

export function moveCard(id: number, x: number, y: number) {
  db.prepare('UPDATE board_cards SET x = ?, y = ? WHERE id = ?').run(x, y, id)
}

export function applyBoardLayout(boardId: number, changes: BoardLayoutChange[]): StoredCard[] {
  const update = db.prepare(`
    UPDATE board_cards
    SET x = ?, y = ?, w = COALESCE(?, w), h = COALESCE(?, h),
        payload = CASE WHEN ? THEN json_set(
          CASE WHEN json_valid(payload) THEN
            CASE WHEN json_type(payload) = 'object' THEN payload ELSE '{}' END
          ELSE '{}' END,
          '$.parentId', ?
        ) ELSE payload END
    WHERE board_id = ? AND id = ?
    RETURNING *
  `)
  db.exec('BEGIN')
  try {
    const cards = changes.map(({ id, x, y, w, h, parentId }) => {
      const card = update.get(x, y, w ?? null, h ?? null, Number(parentId !== undefined), parentId ?? null, boardId, id)
      if (!card) throw new Error('Board card no longer exists')
      return card as unknown as StoredCard
    })
    db.exec('COMMIT')
    return cards
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

export function deleteCard(id: number) {
  const cur = getCard(id)
  if (cur) removeAsset(cur.payload)
  db.prepare('DELETE FROM board_links WHERE from_id = ? OR to_id = ?').run(id, id)
  db.prepare('DELETE FROM board_cards WHERE id = ?').run(id)
}

export function renameBoard(id: number, name: string) {
  db.prepare(`UPDATE boards SET name = ?, updated_at = datetime('now') WHERE id = ?`).run(name, id)
}

export function deleteBoard(id: number) {
  const cards = db.prepare('SELECT payload FROM board_cards WHERE board_id = ?').all(id) as Array<{ payload: string }>
  for (const c of cards) removeAsset(c.payload)
  db.prepare('DELETE FROM board_links WHERE board_id = ?').run(id)
  db.prepare('DELETE FROM board_cards WHERE board_id = ?').run(id)
  db.prepare('DELETE FROM boards WHERE id = ?').run(id)
}

// ===================== Board Links（卡片间关系连线） =====================
export interface BoardLink { id: number; board_id: number; from_id: number; to_id: number; label: string }

export function listLinks(boardId: number): BoardLink[] {
  return db.prepare('SELECT * FROM board_links WHERE board_id = ?').all(boardId) as unknown as BoardLink[]
}
export function addLink(boardId: number, fromId: number, toId: number, label = ''): BoardLink | null {
  if (fromId === toId) return null
  const r = db.prepare('INSERT OR IGNORE INTO board_links (board_id, from_id, to_id, label) VALUES (?,?,?,?)')
    .run(boardId, fromId, toId, label)
  if (r.changes === 0) return null
  return { id: Number(r.lastInsertRowid), board_id: boardId, from_id: fromId, to_id: toId, label }
}
export function deleteLink(id: number) {
  db.prepare('DELETE FROM board_links WHERE id = ?').run(id)
}
export function updateLink(id: number, label: string) {
  db.prepare('UPDATE board_links SET label = ? WHERE id = ?').run(label, id)
}

// ===================== Documents（写作） =====================
export function listDocuments(): Document[] {
  return db.prepare('SELECT id, title, status, updated_at FROM documents ORDER BY updated_at DESC').all() as unknown as Document[]
}
export function createDocument(title: string): Document {
  const r = db.prepare('INSERT INTO documents (title) VALUES (?)').run(title || '未命名文档')
  return { id: Number(r.lastInsertRowid), title: title || '未命名文档', content_json: '', markdown_cache: '', status: 'draft', updated_at: new Date().toISOString() }
}
export function getDocument(id: number): Document {
  return db.prepare('SELECT * FROM documents WHERE id = ?').get(id) as unknown as Document
}
export function saveDocument(id: number, content_json: string, markdown_cache: string, title: string) {
  db.prepare(`UPDATE documents SET content_json = ?, markdown_cache = ?, title = ?, updated_at = datetime('now') WHERE id = ?`)
    .run(content_json, markdown_cache, title, id)
}
export function deleteDocument(id: number) { db.prepare('DELETE FROM documents WHERE id = ?').run(id) }

// ===================== 数据库内省（开发者模式 / 数据查看） =====================
// 仅列出用户表（排除 sqlite_ 内部表），列结构来自 PRAGMA table_info。
// dbRows 的表名强制走白名单校验，杜绝 SQL 注入。
export interface TableColumn { name: string; type: string; pk: boolean }
export interface TableInfo { name: string; columns: TableColumn[]; rowCount: number }

export function dbTables(): TableInfo[] {
  const names = (db.prepare(`SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name`).all() as Array<{ name: string }>).map((r) => r.name)
  return names.map((name) => {
    const cols = db.prepare(`PRAGMA table_info(${quoteIdent(name)})`).all() as Array<{ name: string; type: string; pk: number }>
    const n = (db.prepare(`SELECT COUNT(*) c FROM ${quoteIdent(name)}`).get() as { c: number }).c
    return {
      name,
      columns: cols.map((c) => ({ name: c.name, type: c.type || '', pk: c.pk === 1 })),
      rowCount: n
    }
  })
}

export function dbRows(table: string, limit = 100, offset = 0): { columns: string[]; rows: Array<Record<string, unknown>> } {
  const allowed = new Set(dbTables().map((t) => t.name))
  if (!allowed.has(table)) throw new Error('未知或受保护的表：' + table)
  const l = Math.max(1, Math.min(1000, Math.floor(limit)))
  const o = Math.max(0, Math.floor(offset))
  const cols = db.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as Array<{ name: string }>
  const rows = db.prepare(`SELECT * FROM ${quoteIdent(table)} LIMIT ? OFFSET ?`).all(l, o) as Array<Record<string, unknown>>
  return { columns: cols.map((c) => c.name), rows }
}

/** 安全引用标识符：双重校验，仅放行 [A-Za-z0-9_]，其余一律拒绝（PRAGMA/表名不接收外部参数绑定） */
function quoteIdent(name: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) throw new Error('非法标识符：' + name)
  return '"' + name.replace(/"/g, '') + '"'
}

// ===================== 信源发现查询 =====================
export interface DiscoverRole { id: number; name: string; domain: string; description: string }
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
  subscribed: number // 0/1 是否已订阅
}
export interface DiscoverFilter {
  roleIds?: number[]      // 命中任一角色
  tags?: string[]         // 命中任一标签（OR）
  tiers?: string[]        // T0-T4
  sourceTypes?: string[]  // 企业/个人/机构
  languages?: string[]    // zh/en
  keyword?: string        // 标题/URL 模糊
  page: number
  pageSize: number
}

/** 65 种角色（按 domain 分组的筛选维度） */
export function discoverRoles(): DiscoverRole[] {
  return db.prepare('SELECT id, name, domain, description FROM roles ORDER BY id').all() as unknown as DiscoverRole[]
}

/** 全量标签集合（从 rss_sources.tags JSON 聚合去重） */
export function discoverTags(): string[] {
  const rows = db.prepare("SELECT tags FROM rss_sources WHERE tags IS NOT NULL AND tags != '[]'").all() as Array<{ tags: string }>
  const set = new Set<string>()
  for (const r of rows) {
    try { for (const t of JSON.parse(r.tags)) if (t) set.add(t) } catch { /* 忽略坏 JSON */ }
  }
  return [...set].sort((a, b) => a.localeCompare(b, 'zh'))
}

function parseTags(raw: string): string[] {
  try { const a = JSON.parse(raw); return Array.isArray(a) ? a : [] } catch { return [] }
}

/** 按多条件筛选候选源；LEFT JOIN feeds 标记是否已订阅 */
export function discoverFeeds(opts: DiscoverFilter): { rows: DiscoverFeed[]; total: number } {
  const where: string[] = []
  const params: SQLInputValue[] = []
  const inClause = (n: number) => Array.from({ length: n }, () => '?').join(',')

  if (opts.roleIds && opts.roleIds.length) {
    where.push(`s.id IN (SELECT source_id FROM role_source_map WHERE role_id IN (${inClause(opts.roleIds.length)}))`)
    params.push(...opts.roleIds)
  }
  if (opts.tags && opts.tags.length) {
    where.push(`s.id IN (SELECT DISTINCT s2.id FROM rss_sources s2, json_each(s2.tags) j WHERE j.value IN (${inClause(opts.tags.length)}))`)
    params.push(...opts.tags)
  }
  if (opts.tiers && opts.tiers.length) { where.push(`s.tier IN (${inClause(opts.tiers.length)})`); params.push(...opts.tiers) }
  if (opts.sourceTypes && opts.sourceTypes.length) { where.push(`s.source_type IN (${inClause(opts.sourceTypes.length)})`); params.push(...opts.sourceTypes) }
  if (opts.languages && opts.languages.length) { where.push(`s.language IN (${inClause(opts.languages.length)})`); params.push(...opts.languages) }
  let relevanceOrder = ''
  const relevanceParams: SQLInputValue[] = []
  if (opts.keyword) {
    const kw = `%${opts.keyword}%`
    // 字段覆盖补全：标题 / feed URL / 站点 URL / 描述 / 标签 全部可搜
    where.push('(s.title LIKE ? OR s.xml_url LIKE ? OR s.html_url LIKE ? OR s.description LIKE ? OR s.tags LIKE ?)')
    params.push(kw, kw, kw, kw, kw)
    // 相关性排序：标题命中优先，其次 feed URL / 站点 URL / 描述
    relevanceOrder = 'CASE WHEN s.title LIKE ? THEN 0 WHEN s.xml_url LIKE ? THEN 1 WHEN s.html_url LIKE ? THEN 2 WHEN s.description LIKE ? THEN 3 ELSE 4 END, '
    relevanceParams.push(kw, kw, kw, kw)
  }

  const whereSql = where.length ? 'WHERE ' + where.join(' AND ') : ''
  const total = (db.prepare(`SELECT COUNT(*) c FROM rss_sources s ${whereSql}`).get(...params) as { c: number }).c

  const page = Math.max(0, Math.floor(opts.page))
  const size = Math.max(1, Math.min(200, Math.floor(opts.pageSize)))
  const rows = db.prepare(`
    SELECT s.id, s.title, s.xml_url, s.html_url, s.source_type, s.tier, s.stars, s.tags, s.language, s.description,
           (f.id IS NOT NULL) AS subscribed
    FROM rss_sources s
    LEFT JOIN feeds f ON f.url = s.xml_url
    ${whereSql}
    ORDER BY ${relevanceOrder}s.stars DESC, s.tier ASC, s.id ASC
    LIMIT ? OFFSET ?
  `).all(...params, ...relevanceParams, size, page * size) as Array<Omit<DiscoverFeed, 'tags'> & { tags: string }>

  return {
    total,
    rows: rows.map((r) => ({ ...r, tags: parseTags(r.tags), subscribed: r.subscribed ? 1 : 0 }))
  }
}

// ===================== 浏览器收藏夹 =====================

/** 收藏夹文件夹 */
export interface BookmarkFolder {
  id: number
  parent_id: number       // 父文件夹 ID，根目录为 0
  title: string
  /** 排序序号 */
  sort_order: number
  /** 源浏览器导入时添加时间戳 */
  add_date: number
  created_at: string
}

/** 收藏夹链接 */
export interface BookmarkLink {
  pinned: number
  opened_at: number
  id: number
  folder_id: number       // 所属文件夹 ID
  title: string
  url: string
  icon: string            // favicon URL 或空
  /** 源浏览器导入时添加时间戳 */
  add_date: number
  /** AI 归类建议的目录路径（如 "技术/前端"），未归类为空 */
  ai_category: string
  /** 是否已确认归类（用户已接受/拒绝 AI 建议） */
  ai_categorized: number
  created_at: string
}

/** 树形节点（前端展示用） */
export interface BookmarkTreeNode {
  folder: BookmarkFolder
  children: BookmarkTreeNode[]  // 子文件夹
  links: BookmarkLink[]          // 该文件夹下的直接链接
  /** 子树链接总数（含子文件夹） */
  linkCount: number
}

function migrateBookmarks() {
  // Independent of bookmark IDs so deletion and reimport retain the preview.
  db.exec(`CREATE TABLE IF NOT EXISTS bookmark_thumbnails (
    url TEXT PRIMARY KEY,
    filename TEXT,
    verification INTEGER NOT NULL DEFAULT 0,
    updated_at INTEGER NOT NULL DEFAULT (unixepoch())
  )`)

  // 建表分步执行（避免 node:sqlite 对多语句 exec + 自引用外键的兼容问题）
  db.exec(`CREATE TABLE IF NOT EXISTS bookmark_folders (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    parent_id   INTEGER NOT NULL DEFAULT 0,
    title       TEXT    NOT NULL DEFAULT '',
    sort_order  INTEGER NOT NULL DEFAULT 0,
    add_date    INTEGER NOT NULL DEFAULT 0,
    created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
  )`)
  db.exec(`CREATE INDEX IF NOT EXISTS idx_bm_folders_parent ON bookmark_folders(parent_id)`)

  db.exec(`CREATE TABLE IF NOT EXISTS bookmark_links (
    id             INTEGER PRIMARY KEY AUTOINCREMENT,
    folder_id      INTEGER NOT NULL DEFAULT 0,
    title          TEXT    NOT NULL DEFAULT '',
    url            TEXT    NOT NULL DEFAULT '',
    icon           TEXT    NOT NULL DEFAULT '',
    add_date       INTEGER NOT NULL DEFAULT 0,
    ai_category    TEXT    NOT NULL DEFAULT '',
    ai_categorized INTEGER NOT NULL DEFAULT 0,
    created_at     TEXT    NOT NULL DEFAULT (datetime('now'))
  )`)
  const fields = db.prepare('PRAGMA table_info(bookmark_links)').all()
  for (const name of ['pinned', 'opened_at']) {
    if (!fields.some(field => field.name === name)) db.exec(`ALTER TABLE bookmark_links ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`)
  }
  db.exec(`CREATE INDEX IF NOT EXISTS idx_bm_links_folder ON bookmark_links(folder_id)`)
  try { db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_bm_links_url ON bookmark_links(url)`) } catch { /* 索引已存在 */ }

  // 外键约束会阻止更新 parent_id，先关闭
  db.exec('PRAGMA foreign_keys = OFF')
  // 去重合并：同一 parent_id + title 只保留 id 最小的，将其余重复文件夹的链接移到保留的文件夹里后删除空壳
  const dupGroups = db.prepare(
    'SELECT parent_id, title, MIN(id) AS keep_id FROM bookmark_folders GROUP BY parent_id, title HAVING COUNT(*) > 1'
  ).all() as Array<{ parent_id: number; title: string; keep_id: number }>
  for (const dup of dupGroups) {
    const dupIds = db.prepare(
      'SELECT id FROM bookmark_folders WHERE parent_id = ? AND title = ? AND id != ?'
    ).all(dup.parent_id, dup.title, dup.keep_id) as Array<{ id: number }>
    for (const { id } of dupIds) {
      // 把重复文件夹下的链接移到保留文件夹
      db.prepare('UPDATE bookmark_links SET folder_id = ? WHERE folder_id = ?').run(dup.keep_id, id)
      // 把重复文件夹下的子文件夹移到保留文件夹（避免孤儿）
      db.prepare('UPDATE bookmark_folders SET parent_id = ? WHERE parent_id = ?').run(dup.keep_id, id)
      // 删除重复文件夹
      db.prepare('DELETE FROM bookmark_folders WHERE id = ?').run(id)
    }
  }
  db.exec('PRAGMA foreign_keys = ON')
  // 添加唯一约束，防止同一父目录下再出现同名文件夹
  try { db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_bm_folders_unique ON bookmark_folders(parent_id, title)`) } catch { /* 索引已存在或数据仍有重复（已处理） */ }

  // 确保根目录存在（id=1, parent_id=0, title="收藏夹"）
  // 兼容旧库：若 id=1 已存在则确保其 parent_id=0 且 title="收藏夹"（临时禁用外键约束防 FK 报错）
  db.exec('PRAGMA foreign_keys = OFF')
  const row1 = db.prepare('SELECT id, parent_id, title FROM bookmark_folders WHERE id = 1').get() as { id: number; parent_id: number; title: string } | undefined
  if (row1) {
    if (row1.title !== '收藏夹' || row1.parent_id !== 0) {
      db.prepare('UPDATE bookmark_folders SET parent_id = 0, title = ? WHERE id = 1').run('收藏夹')
    }
  } else {
    // id=1 不存在（极旧的空库），直接插入
    db.prepare('INSERT INTO bookmark_folders (id, parent_id, title, sort_order) VALUES (1, 0, ?, 0)').run('收藏夹')
  }
  db.exec('PRAGMA foreign_keys = ON')
}

// ---- 收藏夹文件夹 CRUD ----

/** 递归构建树形结构 */
export function buildBookmarkTree(parentId: number = 0): BookmarkTreeNode[] {
  const folders = db.prepare('SELECT * FROM bookmark_folders WHERE parent_id = ? ORDER BY sort_order ASC, id ASC').all(parentId) as unknown as BookmarkFolder[]
  return folders.map((folder) => {
    const children = buildBookmarkTree(folder.id)
    const links = db.prepare('SELECT * FROM bookmark_links WHERE folder_id = ? ORDER BY add_date DESC').all(folder.id) as unknown as BookmarkLink[]
    const linkCount = links.length + children.reduce((sum, c) => sum + c.linkCount, 0)
    return { folder, children, links, linkCount }
  })
}

/** 获取整棵树（从根目录开始） */
export function getBookmarkTree(): BookmarkTreeNode[] {
  return buildBookmarkTree(0)
}

/** 创建文件夹 */
export function createBookmarkFolder(parentId: number, title: string): BookmarkFolder {
  const maxOrder = (db.prepare('SELECT MAX(sort_order) m FROM bookmark_folders WHERE parent_id = ?').get(parentId) as { m: number | null })?.m ?? 0
  const r = db.prepare('INSERT INTO bookmark_folders (parent_id, title, sort_order) VALUES (?, ?, ?)').run(parentId, title, maxOrder + 1)
  return db.prepare('SELECT * FROM bookmark_folders WHERE id = ?').get(r.lastInsertRowid) as unknown as BookmarkFolder
}

/** 重命名文件夹 */
export function renameBookmarkFolder(id: number, title: string): void {
  db.prepare('UPDATE bookmark_folders SET title = ? WHERE id = ?').run(title, id)
}

/** 删除文件夹（级联删除子文件夹和链接） */
export function deleteBookmarkFolder(id: number, keepLinks = false): void {
  // 不允许删除根目录
  if (id <= 1) return
  // 递归收集所有子文件夹 ID（含自身）
  const ids: number[] = [id]
  const collect = (parentId: number) => {
    const children = db.prepare('SELECT id FROM bookmark_folders WHERE parent_id = ?').all(parentId) as { id: number }[]
    for (const c of children) { ids.push(c.id); collect(c.id) }
  }
  collect(id)
  // 批量删除所有子文件夹的链接 + 文件夹本身
  db.exec('BEGIN')
  try {
    const placeholders = ids.map(() => '?').join(',')
    if (keepLinks) {
      const parent = db.prepare('SELECT parent_id FROM bookmark_folders WHERE id = ?').get(id)
      if (!parent || !parent.parent_id) throw new Error('找不到上级文件夹')
      db.prepare(`UPDATE bookmark_links SET folder_id=? WHERE folder_id IN (${placeholders})`).run(parent.parent_id, ...ids)
    } else {
      db.prepare(`DELETE FROM bookmark_links WHERE folder_id IN (${placeholders})`).run(...ids)
    }
    db.prepare(`DELETE FROM bookmark_folders WHERE id IN (${placeholders})`).run(...ids)
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/** 移动文件夹到新父 */
export function moveBookmarkFolder(id: number, newParentId: number): void {
  if (id <= 1) return
  db.prepare('UPDATE bookmark_folders SET parent_id = ? WHERE id = ?').run(newParentId, id)
}

// ---- 收藏夹链接 CRUD ----

/** 批量导入收藏夹链接（来自 Netscape HTML 解析） */
export function importBookmarkLinks(links: Array<{ folderId: number; title: string; url: string; icon?: string; addDate?: number }>): number {
  let inserted = 0
  db.exec('BEGIN')
  try {
    for (const link of links) {
      const r = db.prepare('INSERT OR IGNORE INTO bookmark_links (folder_id, title, url, icon, add_date) VALUES (?, ?, ?, ?, ?)').run(
        link.folderId, link.title, link.url, link.icon ?? '', link.addDate ?? 0
      )
      if (r.changes > 0) inserted++
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
  return inserted
}

/** 获取某个文件夹下的链接 */
export function listBookmarkLinks(folderId: number): BookmarkLink[] {
  return db.prepare('SELECT * FROM bookmark_links WHERE folder_id = ? ORDER BY add_date DESC').all(folderId) as unknown as BookmarkLink[]
}

/** 获取所有未归类（ai_categorized=0）的链接 */
export function getUncategorizedBookmarks(): BookmarkLink[] {
  return db.prepare('SELECT * FROM bookmark_links WHERE ai_categorized = 0 ORDER BY id ASC').all() as unknown as BookmarkLink[]
}

/** 更新链接的 AI 归类结果 */
export function updateBookmarkAiCategory(id: number, category: string): void {
  db.prepare('UPDATE bookmark_links SET ai_category = ?, ai_categorized = 1 WHERE id = ?').run(category, id)
}

/** 批量更新 AI 归类结果 */
export function batchUpdateBookmarkAiCategory(updates: Array<{ id: number; category: string; folderId: number }>): void {
  db.exec('BEGIN')
  try {
    for (const u of updates) {
      db.prepare('UPDATE bookmark_links SET ai_category = ?, ai_categorized = 1, folder_id = ? WHERE id = ?').run(u.category, u.folderId, u.id)
    }
    db.exec('COMMIT')
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/** 删除链接 */
export function deleteBookmarkLink(id: number): void {
  db.prepare('DELETE FROM bookmark_links WHERE id = ?').run(id)
}

/** 统计收藏夹总数 */
export function bookmarkStats(): { folderCount: number; linkCount: number } {
  const folders = (db.prepare('SELECT COUNT(*) c FROM bookmark_folders').get() as { c: number }).c
  const links = (db.prepare('SELECT COUNT(*) c FROM bookmark_links').get() as { c: number }).c
  return { folderCount: folders, linkCount: links }
}

