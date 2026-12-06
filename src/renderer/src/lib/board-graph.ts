/**
 * 白板图谱工具集（参考 Canvasight 设计）：
 * - 语义分组（Group）边界计算、折叠聚合边（Aggregate Edges）推导
 * - 一键智能分层排版（DAG / 脑图 / 散落节点）
 * - 结构化 Markdown 编译器（按 Group 分章节、按连线拓扑顺序输出、保留资产与引用）
 */

import type { BoardLink, Card, CardPayload, ItemRow } from '../env'

export const GROUP_HEADER_H = 44
export const GROUP_PAD_X = 24
export const GROUP_PAD_BOTTOM = 24
export const GROUP_COLLAPSED_W = 320
export const GROUP_COLLAPSED_H = 74

export function parsePayload(raw?: string): CardPayload {
  if (!raw) return {}
  try {
    const parsed = JSON.parse(raw)
    return parsed && typeof parsed === 'object' ? (parsed as CardPayload) : {}
  } catch {
    return {}
  }
}

export function patchPayload(raw: string | undefined, patch: Partial<CardPayload>): string {
  const next = { ...parsePayload(raw), ...patch }
  return JSON.stringify(next)
}

export function fmtBytes(n?: number): string {
  if (!n || n <= 0) return ''
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / 1024 / 1024).toFixed(1)} MB`
}

export function estimateCardSize(card: Card): { w: number; h: number } {
  if (card.kind === 'group') {
    const p = parsePayload(card.payload)
    if (p.collapsed) return { w: GROUP_COLLAPSED_W, h: GROUP_COLLAPSED_H }
    return { w: Math.max(360, card.w || 460), h: Math.max(200, card.h || 260) }
  }
  const w = card.w >= 260 ? card.w : 340
  const h = Math.max(120, card.h || 168)
  return { w, h }
}

/** 根据一组绝对坐标成员计算 Semantic Group 的包围框 */
export function computeGroupBounds(
  members: Card[],
  measuredHeights?: Record<number, number>
): { x: number; y: number; w: number; h: number } {
  if (members.length === 0) {
    return { x: 120, y: 120, w: 420, h: 240 }
  }
  let minX = Infinity
  let minY = Infinity
  let maxX = -Infinity
  let maxY = -Infinity
  for (const m of members) {
    const sz = estimateCardSize(m)
    const mh = measuredHeights?.[m.id] || sz.h
    minX = Math.min(minX, m.x)
    minY = Math.min(minY, m.y)
    maxX = Math.max(maxX, m.x + sz.w)
    maxY = Math.max(maxY, m.y + mh)
  }
  const x = Math.floor(minX - GROUP_PAD_X)
  const y = Math.floor(minY - GROUP_HEADER_H - 16)
  const w = Math.max(380, Math.ceil(maxX + GROUP_PAD_X - x))
  const h = Math.max(200, Math.ceil(maxY + GROUP_PAD_BOTTOM - y))
  return { x, y, w, h }
}

export function arrangeGroupDrop(
  group: Card,
  existing: Card[],
  incoming: Card[],
  measuredHeights: Record<number, number>
) {
  const columns = Math.min(3, Math.ceil(Math.sqrt(incoming.length)))
  const ordered = [...incoming].sort((a, b) => a.y - b.y || a.x - b.x || a.id - b.id)
  const bounds = existing.length ? computeGroupBounds(existing, measuredHeights) : null
  const gap = GROUP_PAD_X
  let y = Math.ceil(group.y + GROUP_HEADER_H + 16)
  for (const member of existing) {
    const height = measuredHeights[member.id] || estimateCardSize(member).h
    y = Math.max(y, Math.ceil(member.y + height + gap))
  }

  const placed: Card[] = []
  for (let i = 0; i < ordered.length; i += columns) {
    let x = Math.ceil(Math.min(group.x, bounds?.x ?? group.x) + GROUP_PAD_X)
    let rowHeight = 0
    for (const member of ordered.slice(i, i + columns)) {
      const size = estimateCardSize(member)
      placed.push({ ...member, x, y })
      x += Math.ceil(size.w) + gap
      rowHeight = Math.max(rowHeight, measuredHeights[member.id] || size.h)
    }
    y += Math.ceil(rowHeight) + gap
  }
  return placed
}

export function growGroupToFit(group: Card, members: Card[], measuredHeights: Record<number, number>) {
  const size = estimateCardSize(group)
  const bounds = computeGroupBounds(members, measuredHeights)
  const x = Math.min(group.x, bounds.x)
  const y = Math.min(group.y, bounds.y)
  return {
    x, y,
    w: Math.max(group.x + size.w, bounds.x + bounds.w) - x,
    h: Math.max(group.y + size.h, bounds.y + bounds.h) - y
  }
}

export interface VisibleEdge {
  id: string
  linkId?: number
  source: string
  target: string
  label: string
  aggregate?: boolean
  count?: number
}

/**
 * 推导当前画布的可见节点与可见连线：
 * - 折叠的 Group 会隐藏其直属成员与内部连线；
 * - 跨越折叠 Group 边界的连线自动聚合成带 ×N 徽章的虚线摘要边（参考 Canvasight）。
 */
export function deriveVisibleGraph(cards: Card[], links: BoardLink[]): {
  visibleCards: Card[]
  hiddenCardIds: Set<number>
  collapsedGroupIds: Set<number>
  groupMemberCounts: Record<number, number>
  visibleEdges: VisibleEdge[]
} {
  const collapsedGroupIds = new Set<number>()
  const groupMemberCounts: Record<number, number> = {}
  const parentOf = new Map<number, number>()

  for (const c of cards) {
    const p = parsePayload(c.payload)
    if (c.kind === 'group') {
      if (p.collapsed) collapsedGroupIds.add(c.id)
      groupMemberCounts[c.id] = 0
    } else if (p.parentId != null) {
      parentOf.set(c.id, p.parentId)
    }
  }

  const cardIdSet = new Set(cards.map((c) => c.id))
  const hiddenCardIds = new Set<number>()

  for (const [childId, gid] of parentOf.entries()) {
    if (!cardIdSet.has(gid)) {
      parentOf.delete(childId)
      continue
    }
    groupMemberCounts[gid] = (groupMemberCounts[gid] ?? 0) + 1
    if (collapsedGroupIds.has(gid)) {
      hiddenCardIds.add(childId)
    }
  }

  // Group 节点必须排在普通节点前面渲染（保证底层视觉层级）
  const visibleCards = cards
    .filter((c) => !hiddenCardIds.has(c.id))
    .sort((a, b) => {
      if (a.kind === 'group' && b.kind !== 'group') return -1
      if (a.kind !== 'group' && b.kind === 'group') return 1
      return a.id - b.id
    })

  const visibleEdges: VisibleEdge[] = []
  const aggMap = new Map<string, { source: number; target: number; count: number }>()

  for (const lk of links) {
    if (!cardIdSet.has(lk.from_id) || !cardIdSet.has(lk.to_id)) continue
    const effFrom = hiddenCardIds.has(lk.from_id) ? parentOf.get(lk.from_id)! : lk.from_id
    const effTo = hiddenCardIds.has(lk.to_id) ? parentOf.get(lk.to_id)! : lk.to_id
    if (effFrom === effTo) continue // 同一折叠组内部连线隐藏

    const isAggregate = effFrom !== lk.from_id || effTo !== lk.to_id
    if (!isAggregate) {
      visibleEdges.push({
        id: `e-${lk.id}`,
        linkId: lk.id,
        source: String(lk.from_id),
        target: String(lk.to_id),
        label: lk.label || ''
      })
    } else {
      const key = `${effFrom}->${effTo}`
      const cur = aggMap.get(key)
      if (cur) cur.count++
      else aggMap.set(key, { source: effFrom, target: effTo, count: 1 })
    }
  }

  for (const [key, agg] of aggMap.entries()) {
    visibleEdges.push({
      id: `agg-${key}`,
      source: String(agg.source),
      target: String(agg.target),
      label: '',
      aggregate: true,
      count: agg.count
    })
  }

  return { visibleCards, hiddenCardIds, collapsedGroupIds, groupMemberCounts, visibleEdges }
}

/**
 * 一键智能分层排版（从左到右 DAG 流向，自动避让、保持 Group 紧凑包围）
 */
export function computeSmartLayout(
  cards: Card[],
  links: BoardLink[]
): Array<{ id: number; x: number; y: number; w?: number; h?: number }> {
  const nonGroups = cards.filter((c) => c.kind !== 'group')
  const groups = cards.filter((c) => c.kind === 'group')
  if (nonGroups.length === 0) return []

  const incoming = new Map<number, number[]>()
  const outgoing = new Map<number, number[]>()
  const idSet = new Set(nonGroups.map((c) => c.id))
  for (const c of nonGroups) {
    incoming.set(c.id, [])
    outgoing.set(c.id, [])
  }
  for (const lk of links) {
    if (!idSet.has(lk.from_id) || !idSet.has(lk.to_id)) continue
    outgoing.get(lk.from_id)!.push(lk.to_id)
    incoming.get(lk.to_id)!.push(lk.from_id)
  }

  // BFS 计算层级（从入度 0 节点开始）
  const depth = new Map<number, number>()
  const queue: number[] = []
  for (const c of nonGroups) {
    if ((incoming.get(c.id)?.length ?? 0) === 0) {
      depth.set(c.id, 0)
      queue.push(c.id)
    }
  }
  while (queue.length > 0) {
    const cur = queue.shift()!
    const d = depth.get(cur) ?? 0
    for (const nxt of outgoing.get(cur) ?? []) {
      const prev = depth.get(nxt)
      if (prev === undefined || d + 1 > prev) {
        depth.set(nxt, Math.min(8, d + 1))
        queue.push(nxt)
      }
    }
  }
  // 环路或孤立节点兜底
  for (const c of nonGroups) {
    if (!depth.has(c.id)) depth.set(c.id, 0)
  }

  const columns = new Map<number, Card[]>()
  for (const c of nonGroups) {
    const col = depth.get(c.id) ?? 0
    const arr = columns.get(col) ?? []
    arr.push(c)
    columns.set(col, arr)
  }

  const COL_GAP = 420
  const ROW_GAP = 220
  const posMap = new Map<number, { x: number; y: number }>()
  const sortedCols = Array.from(columns.keys()).sort((a, b) => a - b)

  for (const col of sortedCols) {
    const list = columns.get(col)!
    // 按原 Y 坐标排序，保持用户原有的上下直觉
    list.sort((a, b) => a.y - b.y || a.id - b.id)
    list.forEach((c, idx) => {
      posMap.set(c.id, { x: 80 + col * COL_GAP, y: 80 + idx * ROW_GAP })
    })
  }

  const updates: Array<{ id: number; x: number; y: number; w?: number; h?: number }> = []
  for (const c of nonGroups) {
    const p = posMap.get(c.id)!
    updates.push({ id: c.id, x: p.x, y: p.y })
  }

  // 重新包裹每个 Semantic Group
  for (const g of groups) {
    const members = nonGroups
      .filter((c) => parsePayload(c.payload).parentId === g.id)
      .map((c) => ({ ...c, ...(posMap.get(c.id) ?? { x: c.x, y: c.y }) }))
    if (members.length > 0) {
      const b = computeGroupBounds(members)
      updates.push({ id: g.id, x: b.x, y: b.y, w: b.w, h: b.h })
    }
  }

  return updates
}

/**
 * 将整个白板编译为结构化 Markdown 文档（参考 Canvasight 的 Markdown Review & Export）：
 * - 每个 Semantic Group 输出为一个二级章节 `## 分组名称`
 * - 未分组卡片统一归入 `## 画布节点`
 * - 节点按画布阅读顺序（从左到右、从上到下）排列，并附带上下游关系连线说明
 */
export function buildBoardMarkdown(
  boardName: string,
  cards: Card[],
  links: BoardLink[],
  itemMap: Record<number, ItemRow>
): string {
  const lines: string[] = [`# ${boardName || '未命名白板'}`, '']

  const groups = cards.filter((c) => c.kind === 'group').sort((a, b) => a.x - b.x || a.y - b.y)
  const nonGroups = cards.filter((c) => c.kind !== 'group')
  const cardById = new Map(cards.map((c) => [c.id, c]))

  const titleOf = (c: Card): string => {
    const p = parsePayload(c.payload)
    if (c.kind === 'ref' && c.item_id && itemMap[c.item_id]) {
      return c.title || itemMap[c.item_id].title || `条目 #${c.item_id}`
    }
    if (c.kind === 'link') return p.previewTitle || c.title || p.url || '链接'
    if (c.kind === 'image' || c.kind === 'video' || c.kind === 'file') {
      return p.name || c.title || ({ image: '图片资产', video: '视频资产', file: '文件资产' }[c.kind])
    }
    return c.title || (c.body ? c.body.split('\n')[0].slice(0, 32) : '未命名节点')
  }

  const renderCardMd = (c: Card): string[] => {
    const p = parsePayload(c.payload)
    const out: string[] = []
    const heading = titleOf(c)
    const kindBadge: Record<Card['kind'], string> = {
      text: '笔记',
      ref: '引用',
      link: '链接',
      image: '图片',
      video: '视频',
      file: '文件',
      group: '分组'
    }
    out.push(`### [${kindBadge[c.kind]}] ${heading}`)

    if (c.kind === 'ref') {
      const it = c.item_id ? itemMap[c.item_id] : undefined
      const url = it?.url || p.url
      if (url) out.push(`- 来源：[${it?.source_name || url}](${url})`)
      const body = (c.body || it?.summary || '').trim()
      if (body) out.push('', body)
    } else if (c.kind === 'link') {
      if (p.url) out.push(`- 链接：[${p.previewTitle || p.url}](${p.url})`)
      if (p.previewDesc) out.push(`- 摘要：${p.previewDesc}`)
      if (c.body?.trim()) out.push('', c.body.trim())
    } else if (c.kind === 'image' || c.kind === 'video' || c.kind === 'file') {
      const sizeStr = fmtBytes(p.size)
      out.push(`- 资产文件：\`${p.name || p.file || p.localPath || '未命名'}\`${sizeStr ? ` (${sizeStr})` : ''}`)
      if (c.body?.trim()) out.push('', c.body.trim())
    } else {
      if (c.body?.trim()) out.push('', c.body.trim())
    }

    const outs = links.filter((l) => l.from_id === c.id && cardById.has(l.to_id))
    if (outs.length > 0) {
      out.push('')
      for (const l of outs) {
        const target = cardById.get(l.to_id)!
        const lbl = l.label ? `（${l.label}）` : ''
        out.push(`> → 指向 **${titleOf(target)}**${lbl}`)
      }
    }

    out.push('')
    return out
  }

  const groupedIds = new Set<number>()

  for (const g of groups) {
    const p = parsePayload(g.payload)
    const members = nonGroups
      .filter((c) => parsePayload(c.payload).parentId === g.id)
      .sort((a, b) => a.x - b.x || a.y - b.y)
    members.forEach((m) => groupedIds.add(m.id))

    lines.push(`## ${g.title || '未命名分组'} (${members.length})`)
    if (p.description?.trim()) lines.push(`> ${p.description.trim()}`)
    lines.push('')
    if (members.length === 0) {
      lines.push('_（暂无成员节点）_', '')
    } else {
      for (const m of members) lines.push(...renderCardMd(m))
    }
  }

  const ungrouped = nonGroups
    .filter((c) => !groupedIds.has(c.id))
    .sort((a, b) => a.x - b.x || a.y - b.y)

  if (ungrouped.length > 0) {
    if (groups.length > 0) lines.push(`## 未分组节点 (${ungrouped.length})`, '')
    for (const c of ungrouped) lines.push(...renderCardMd(c))
  }

  if (nonGroups.length === 0 && groups.length === 0) {
    lines.push('_当前白板为空，添加节点或从阅读页一键生成知识脑图即可在此预览结构化 Markdown。_')
  }

  return lines.join('\n').trim() + '\n'
}
