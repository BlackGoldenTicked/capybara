import type { BookmarkLink, BookmarkTreeNode } from '../env'

export type Website = BookmarkLink & { host: string; address: string; path: string; search: string; ancestors: number[] }
export type Scope = number | 'all' | 'pins' | 'recent'
export type Sort = 'new' | 'old' | 'name' | 'domain'
export type Folder = BookmarkTreeNode & { path: string; ancestors: number[] }

export function indexWebsites(tree: BookmarkTreeNode[]) {
  const sites: Website[] = []
  const folders = new Map<number, Folder>()
  const counts = new Map<string, number>()
  function walk(nodes: BookmarkTreeNode[], parents: number[], titles: string[]) {
    for (const node of nodes) {
      const { id, title } = node.folder
      const ancestors = [...parents, id]
      const names = id === 1 ? titles : [...titles, title]
      const path = names.join(' / ') || '收藏夹'
      folders.set(id, { ...node, ancestors, path })
      for (const link of node.links) {
        const url = URL.parse(link.url)
        const host = url?.hostname.replace(/^www\./, '') || link.url
        const address = host + (url && url.pathname !== '/' ? url.pathname : '')
        counts.set(host, (counts.get(host) ?? 0) + 1)
        const search = [link.title, link.url, path, link.ai_category].join(' ').toLowerCase()
        sites.push({ ...link, title: link.title || host, host, path, ancestors, address, search })
      }
      walk(node.children, ancestors, names)
    }
  }
  walk(tree, [], [])
  for (const site of sites) if (counts.get(site.host) === 1) site.address = site.host
  return { sites, folders }
}

const collator = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
export function websiteResults(sites: Website[], scope: Scope, query: string, sort: Sort, recursive = true) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean)
  return sites.filter(site => {
    if (scope === 'pins' && !site.pinned) return false
    if (scope === 'recent' && !site.opened_at) return false
    if (typeof scope === 'number' && !(recursive ? site.ancestors.includes(scope) : site.folder_id === scope)) return false
    return words.every(word => site.search.includes(word))
  }).sort((a, b) => {
    if (scope === 'recent') return b.opened_at - a.opened_at || b.id - a.id
    if (sort === 'name') return collator.compare(a.title, b.title) || a.id - b.id
    if (sort === 'domain') return collator.compare(a.host, b.host) || collator.compare(a.title, b.title)
    if (!a.add_date !== !b.add_date) return a.add_date ? -1 : 1
    return (sort === 'old' ? 1 : -1) * (a.add_date - b.add_date || a.id - b.id)
  })
}

export function dateText(seconds: number, full = false) {
  if (!seconds) return '时间未知'
  const date = new Date(seconds * 1000)
  if (!Number.isFinite(date.getTime())) return '时间未知'
  if (full) return date.toLocaleDateString('zh-CN', { dateStyle: 'long' })
  const days = Math.floor((Date.now() - date.getTime()) / 86400000)
  if (days >= 0 && days < 8) return days ? days + ' 天前' : '24 小时内'
  return date.toLocaleDateString('zh-CN')
}
