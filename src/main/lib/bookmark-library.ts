import { randomUUID } from 'node:crypto'
import { shell } from 'electron'
import { getDb, addCard, listCards, createBoard, type BookmarkLink } from '../db'

function transaction<T>(action: () => T): T {
  const db = getDb()
  db.exec('BEGIN IMMEDIATE')
  try {
    const value = action()
    db.exec('COMMIT')
    return value
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function requireFolder(id: number) {
  if (!getDb().prepare('SELECT 1 FROM bookmark_folders WHERE id=?').get(id)) throw new Error('文件夹已不存在')
}

function selected(ids: number[]) {
  if (!Array.isArray(ids) || !ids.length || !ids.every(Number.isSafeInteger)) throw new Error('请选择网站')
  const get = getDb().prepare('SELECT * FROM bookmark_links WHERE id=?')
  return [...new Set(ids)].map(id => {
    const link = get.get(id)
    if (!link) throw new Error('部分网站已被移除，请刷新后重试')
    return link as unknown as BookmarkLink
  })
}

export function addWebsite(folder: number, title: string, raw: string) {
  requireFolder(folder)
  const url = URL.parse(raw.trim())
  if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password) throw new Error('请输入有效的 http 或 https 网址')
  const db = getDb()
  const existing = db.prepare('SELECT id FROM bookmark_links WHERE url IN (?,?)').get(url.href, raw.trim())
  if (existing) return { id: Number(existing.id), added: false }
  const result = db.prepare('INSERT INTO bookmark_links(folder_id,title,url,add_date) VALUES(?,?,?,unixepoch())')
    .run(folder, title.trim() || url.hostname, url.href)
  return { id: Number(result.lastInsertRowid), added: true }
}

export async function openWebsite(id: number) {
  const [link] = selected([id])
  const url = URL.parse(link.url)
  if (!url || !['http:', 'https:'].includes(url.protocol)) throw new Error('只支持打开 http 和 https 网站')
  await shell.openExternal(url.href)
  getDb().prepare('UPDATE bookmark_links SET opened_at=? WHERE id=?').run(Date.now(), id)
}

// One undo record per library session. Restore in one transaction, including original IDs and metadata.
let deleted: { token: string; rows: BookmarkLink[]; db: ReturnType<typeof getDb> } | undefined
export function editWebsites(ids: number[], action: 'move' | 'pin' | 'unpin' | 'delete', folder?: number) {
  const db = getDb()
  const rows = transaction(() => {
    const links = selected(ids)
    if (action === 'move') requireFolder(folder!)
    const sql = {
      pin: 'UPDATE bookmark_links SET pinned=1 WHERE id=?',
      unpin: 'UPDATE bookmark_links SET pinned=0 WHERE id=?',
      move: 'UPDATE bookmark_links SET folder_id=? WHERE id=?',
      delete: 'DELETE FROM bookmark_links WHERE id=?'
    }[action]
    if (typeof sql !== 'string') throw new Error('不支持的操作')
    const update = db.prepare(sql)
    for (const row of links) {
      if (action === 'move') update.run(folder!, row.id)
      else update.run(row.id)
    }
    return links
  })
  if (action !== 'delete') return
  deleted = { token: randomUUID(), rows, db }
  return deleted.token
}

export function restoreWebsites(token: string) {
  const backup = deleted
  if (!backup || backup.token !== token || backup.db !== getDb()) throw new Error('撤销记录已失效')
  transaction(() => {
    const insert = backup.db.prepare(`INSERT INTO bookmark_links
      (id,folder_id,title,url,icon,add_date,ai_category,ai_categorized,created_at,pinned,opened_at)
      VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(url) DO NOTHING`)
    const folder = backup.db.prepare('SELECT 1 FROM bookmark_folders WHERE id=?')
    for (const l of backup.rows) {
      insert.run(l.id, folder.get(l.folder_id) ? l.folder_id : 1, l.title, l.url, l.icon, l.add_date,
        l.ai_category, l.ai_categorized, l.created_at, l.pinned, l.opened_at)
    }
  })
  deleted = undefined
}

export function collectWebsites(ids: number[], boardId: number, name: string) {
  return transaction(() => {
    const links = selected(ids)
    const db = getDb()
    if (!boardId && name.trim()) boardId = createBoard(name.trim()).id
    if (!db.prepare('SELECT 1 FROM boards WHERE id=?').get(boardId)) throw new Error('请选择有效的白板')
    const existing = new Map<string, number>()
    let y = 40
    for (const card of listCards(boardId)) {
      y = Math.max(y, card.y + card.h + 40)
      if (card.kind !== 'link') continue
      try { existing.set(JSON.parse(card.payload).url, card.id) } catch { /* legacy card */ }
    }
    let added = 0
    const cards = links.map(link => {
      const found = existing.get(link.url)
      if (found) return found
      const card = addCard({
        board_id: boardId, kind: 'link', item_id: null, x: 40 + (added % 3) * 380,
        y: y + Math.floor(added / 3) * 212, w: 340, h: 168, title: link.title, body: '',
        payload: JSON.stringify({ url: link.url, title: link.title, site: URL.parse(link.url)?.hostname })
      })
      added++
      existing.set(link.url, card.id)
      return card.id
    })
    if (added) db.prepare("UPDATE boards SET updated_at=datetime('now') WHERE id=?").run(boardId)
    return { boardId, first: cards[0], added }
  })
}
