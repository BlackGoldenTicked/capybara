/**
 * 第三栏正文阅读增强与知识花园沉淀工具集：
 * - 阅读字数与预计时长统计（中英文混排）
 * - 文章结构化大纲提取（供一键生成知识花园脑图）
 * - 划词摘录 / 整篇收藏到白板
 * - 一键在白板中生成可交互、带连线的「知识花园脑图」
 */

import type { Board, Card, Item } from '../env'

export interface ReadingStats {
  chars: number
  minutes: number
}

/** 统计中英文混排字数与预计阅读时间（中文 ~350 字/分，英文 ~220 词/分） */
export function computeReadingStats(html: string, fallbackText = ''): ReadingStats {
  let plain = fallbackText
  if (html) {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      plain = (doc.body?.textContent ?? '').trim()
    } catch {
      plain = html.replace(/<[^>]+>/g, ' ')
    }
  }
  const clean = plain.replace(/\s+/g, ' ').trim()
  if (!clean) return { chars: 0, minutes: 0 }
  const cjk = (clean.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length
  const latinWords = clean
    .replace(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g, ' ')
    .split(/\s+/)
    .filter((w) => /[A-Za-z0-9]/.test(w)).length
  const totalUnits = cjk + latinWords
  const minutes = Math.max(1, Math.round(cjk / 360 + latinWords / 220))
  return { chars: totalUnits, minutes }
}

/** 格式化发布日期为简洁可读形式 */
export function formatArticleDate(iso?: string): string {
  if (!iso) return ''
  try {
    const d = new Date(iso.includes('T') ? iso : iso.replace(' ', 'T') + 'Z')
    if (Number.isNaN(d.getTime())) return ''
    const now = new Date()
    const sameYear = d.getFullYear() === now.getFullYear()
    return d.toLocaleDateString('zh-CN', sameYear
      ? { month: 'short', day: 'numeric' }
      : { year: 'numeric', month: 'short', day: 'numeric' }
    )
  } catch { return '' }
}

/** 提取链接的主域名 */
export function extractHost(url?: string): string {
  if (!url) return ''
  try { return new URL(url).hostname.replace(/^www\./, '') } catch { return '' }
}

export interface MindMapBranch {
  title: string
  summary: string
}

/**
 * 从文章正文 HTML 提取结构化脑图分支：
 * - 优先按 H1 / H2 / H3 章节标题 + 该章节首个有效段落提炼；
 * - 若文章没有子标题，则从正文段落中均匀抽取 4~6 个核心句作为知识节点。
 */
export function extractMindMapBranches(html: string, fallbackText = ''): MindMapBranch[] {
  const branches: MindMapBranch[] = []
  if (html) {
    try {
      const doc = new DOMParser().parseFromString(html, 'text/html')
      const nodes = Array.from(doc.body.querySelectorAll('h1, h2, h3, p, li'))
      let current: MindMapBranch | null = null

      for (const el of nodes) {
        const tag = el.tagName.toLowerCase()
        const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim()
        if (!text) continue

        if (tag === 'h1' || tag === 'h2' || tag === 'h3') {
          if (branches.length >= 8) break
          current = { title: text.slice(0, 42), summary: '' }
          branches.push(current)
        } else if (current && !current.summary && text.length >= 16) {
          current.summary = text.length > 130 ? text.slice(0, 128) + '…' : text
        }
      }

      // 若正文无章节标题，则按信息量抽取关键段落
      if (branches.length < 2) {
        branches.length = 0
        const paras = Array.from(doc.body.querySelectorAll('p, li'))
          .map((p) => (p.textContent ?? '').replace(/\s+/g, ' ').trim())
          .filter((t) => t.length >= 24)
        const step = Math.max(1, Math.floor(paras.length / 5))
        for (let i = 0; i < paras.length && branches.length < 5; i += step) {
          const t = paras[i]
          const firstSentence = t.split(/[。！？.!?\n]/)[0]?.trim() || t
          branches.push({
            title: firstSentence.slice(0, 32) + (firstSentence.length > 32 ? '…' : ''),
            summary: t.length > 130 ? t.slice(0, 128) + '…' : t
          })
        }
      }
    } catch { /* fallback below */ }
  }

  if (branches.length === 0 && fallbackText.trim()) {
    const chunks = fallbackText
      .split(/\n+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 15)
      .slice(0, 5)
    for (const c of chunks) {
      branches.push({
        title: c.slice(0, 28) + (c.length > 28 ? '…' : ''),
        summary: c.length > 130 ? c.slice(0, 128) + '…' : c
      })
    }
  }

  return branches
}

/** 确保目标白板存在；若未指定且无白板则自动创建一个「知识花园」白板 */
async function resolveTargetBoard(boardId?: number | null): Promise<Board> {
  const boards = await window.capybara.invoke('boards:list') as Board[]
  if (boardId != null) {
    const found = boards.find((b) => b.id === boardId)
    if (found) return found
  }
  if (boards.length > 0) return boards[0]
  return await window.capybara.invoke('boards:create', '知识花园') as Board
}

/** 计算目标白板上的不重叠落位 */
async function nextBoardPosition(boardId: number): Promise<{ x: number; y: number }> {
  const cards = await window.capybara.invoke('boards:cards', boardId) as Card[]
  const i = cards.length
  return { x: 80 + (i % 4) * 280, y: 80 + Math.floor(i / 4) * 190 }
}

/** 将当前整篇文章作为引用卡片存入指定白板 */
export async function saveArticleToBoard(item: Item, boardId?: number | null): Promise<{ board: Board; card: Card }> {
  const board = await resolveTargetBoard(boardId)
  const pos = await nextBoardPosition(board.id)
  const summary = (item.summary || item.content_text || '').replace(/\s+/g, ' ').trim().slice(0, 180)
  const card = await window.capybara.invoke('boards:addCard', {
    board_id: board.id,
    kind: 'ref',
    item_id: item.id,
    x: pos.x,
    y: pos.y,
    w: 260,
    h: 156,
    title: item.title || item.url,
    body: summary,
    payload: JSON.stringify({ url: item.url, note: item.source_name || extractHost(item.url) })
  }) as Card
  return { board, card }
}

/** 将正文划词摘录作为金句笔记卡片存入指定白板 */
export async function saveExcerptToBoard(item: Item, quote: string, boardId?: number | null): Promise<{ board: Board; card: Card }> {
  const board = await resolveTargetBoard(boardId)
  const pos = await nextBoardPosition(board.id)
  const cleanQuote = quote.replace(/\s+/g, ' ').trim()
  const card = await window.capybara.invoke('boards:addCard', {
    board_id: board.id,
    kind: 'text',
    item_id: item.id,
    x: pos.x,
    y: pos.y,
    w: 280,
    h: Math.min(240, Math.max(130, 96 + Math.ceil(cleanQuote.length / 26) * 22)),
    title: `摘录 · ${(item.title || '').slice(0, 22)}`,
    body: `“${cleanQuote}”\n\n—— ${item.author || item.source_name || extractHost(item.url)}`,
    payload: JSON.stringify({ url: item.url, note: item.title })
  }) as Card
  return { board, card }
}

/**
 * 一键为当前文章在白板中生成「知识花园脑图」：
 * - 左侧生成中心主题卡片（文章核心引用卡）
 * - 右侧按树状/扇形整齐排布各章节要点卡片，并自动连线（boards:addLink）
 */
export async function generateMindMapBoard(item: Item, cleanHtml: string): Promise<{ board: Board; nodeCount: number }> {
  const shortTitle = (item.title || '未命名文章').trim().slice(0, 18)
  const board = await window.capybara.invoke('boards:create', `脑图 · ${shortTitle}`) as Board

  const branches = extractMindMapBranches(cleanHtml || item.content_html || '', item.content_text || item.summary || '')
  const count = Math.max(1, branches.length)

  // 计算垂直居中位置，让中心节点与右侧分支形成标准脑图树形布局
  const branchGapY = 172
  const totalH = (count - 1) * branchGapY
  const startY = 80
  const centerY = Math.max(startY, startY + Math.round(totalH / 2) - 20)

  const rootSummary = (item.summary || item.content_text || '').replace(/\s+/g, ' ').trim().slice(0, 140)
  const rootCard = await window.capybara.invoke('boards:addCard', {
    board_id: board.id,
    kind: 'ref',
    item_id: item.id,
    x: 80,
    y: centerY,
    w: 270,
    h: 164,
    title: item.title || item.url,
    body: rootSummary || `${item.source_name || extractHost(item.url)}`,
    payload: JSON.stringify({ url: item.url })
  }) as Card

  let createdBranches = 0
  for (let i = 0; i < branches.length; i++) {
    const b = branches[i]
    // 超过 5 个分支时，后半部分放到中心节点左侧形成双翼放射状知识花园
    const onLeft = branches.length > 5 && i >= Math.ceil(branches.length / 2)
    const idxInSide = onLeft ? i - Math.ceil(branches.length / 2) : i
    const x = onLeft ? 80 : 440
    const rootX = branches.length > 5 ? 430 : 80
    if (onLeft && i === Math.ceil(branches.length / 2)) {
      // 若形成双翼布局，把中心卡移到中间列
      await window.capybara.invoke('boards:moveCard', rootCard.id, rootX, centerY)
    }
    const cardX = branches.length > 5 ? (onLeft ? 60 : 790) : x
    const cardY = startY + idxInSide * branchGapY
    const child = await window.capybara.invoke('boards:addCard', {
      board_id: board.id,
      kind: 'text',
      item_id: item.id,
      x: cardX,
      y: cardY,
      w: 270,
      h: 146,
      title: `${i + 1}. ${b.title}`,
      body: b.summary || '（点击补充你的思考与笔记）',
      payload: JSON.stringify({ url: item.url })
    }) as Card
    await window.capybara.invoke('boards:addLink', board.id, rootCard.id, child.id)
    createdBranches++
  }

  return { board, nodeCount: 1 + createdBranches }
}
