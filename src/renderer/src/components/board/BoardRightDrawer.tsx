/**
 * Canvasight 风格右侧上下文抽屉：
 * - 大纲模式（outline）：按分组与流程节点索引整张白板，支持搜索与一键平滑定位跳转；
 * - Markdown 模式（markdown）：结构化编译白板为 Markdown 文档（分组即章节、连线即脉络），
 *   支持「渲染预览 / 源码」切换、一键复制与导出 .md 文件。
 */

import { useMemo, useState } from 'react'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import type { BoardLink, Card, ItemRow } from '../../env'
import { buildBoardMarkdown, parsePayload } from '../../lib/board-graph'
import { Icon, type IconName } from '../icons'

export type BoardDrawerMode = 'outline' | 'markdown' | null

interface BoardRightDrawerProps {
  mode: BoardDrawerMode
  boardName: string
  cards: Card[]
  links: BoardLink[]
  itemMap: Record<number, ItemRow>
  selectedCardId: number | null
  onClose: () => void
  onChangeMode: (mode: Exclude<BoardDrawerMode, null>) => void
  onLocateCard: (cardId: number) => void
  onToast: (msg: string) => void
}

const KIND_ICON: Record<Card['kind'], IconName> = {
  text: 'type',
  ref: 'ref',
  link: 'link',
  image: 'image',
  video: 'video',
  file: 'file',
  group: 'frame'
}

const KIND_LABEL: Record<Card['kind'], string> = {
  text: '笔记',
  ref: '引用',
  link: '链接',
  image: '图片',
  video: '视频',
  file: '文件',
  group: '分组'
}

function cardDisplayTitle(c: Card, itemMap: Record<number, ItemRow>): string {
  const p = parsePayload(c.payload)
  if (c.kind === 'ref' && c.item_id && itemMap[c.item_id]) {
    return c.title || itemMap[c.item_id].title || `条目 #${c.item_id}`
  }
  if (c.kind === 'link') return p.previewTitle || c.title || p.url || '未命名链接'
  if (c.kind === 'image' || c.kind === 'video' || c.kind === 'file') {
    return p.name || c.title || `${KIND_LABEL[c.kind]}资产`
  }
  if (c.kind === 'group') return c.title || '未命名分组'
  return c.title || (c.body ? c.body.split('\n')[0].slice(0, 32) : '空白笔记')
}

export function BoardRightDrawer({
  mode,
  boardName,
  cards,
  links,
  itemMap,
  selectedCardId,
  onClose,
  onChangeMode,
  onLocateCard,
  onToast
}: BoardRightDrawerProps) {
  const [search, setSearch] = useState('')
  const [mdTab, setMdTab] = useState<'preview' | 'source'>('preview')

  const markdown = useMemo(() => {
    if (mode !== 'markdown') return ''
    return buildBoardMarkdown(boardName, cards, links, itemMap)
  }, [mode, boardName, cards, links, itemMap])

  const previewHtml = useMemo(() => {
    if (mode !== 'markdown' || mdTab !== 'preview') return ''
    try {
      const raw = marked.parse(markdown, { async: false, breaks: true, gfm: true }) as string
      return DOMPurify.sanitize(raw)
    } catch {
      return ''
    }
  }, [mode, mdTab, markdown])

  const filteredCards = useMemo(() => {
    const q = search.trim().toLowerCase()
    const sorted = [...cards].sort((a, b) => {
      if (a.kind === 'group' && b.kind !== 'group') return -1
      if (a.kind !== 'group' && b.kind === 'group') return 1
      return a.y - b.y || a.x - b.x
    })
    if (!q) return sorted
    return sorted.filter((c) => {
      const t = cardDisplayTitle(c, itemMap).toLowerCase()
      return t.includes(q) || (c.body || '').toLowerCase().includes(q)
    })
  }, [cards, itemMap, search])

  if (!mode) return null

  const copyMarkdown = async () => {
    try {
      await navigator.clipboard.writeText(markdown)
      onToast('已复制结构化 Markdown 到剪贴板')
    } catch {
      onToast('复制失败，请手动选中复制')
    }
  }

  const downloadMarkdown = () => {
    const blob = new Blob([markdown], { type: 'text/markdown;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `${(boardName || 'capybara-board').replace(/[\\/:*?"<>|]/g, '_')}.md`
    document.body.appendChild(a)
    a.click()
    document.body.removeChild(a)
    URL.revokeObjectURL(url)
    onToast('已导出 Markdown 文件')
  }

  return (
    <aside className="cb-drawer" onPointerDown={(e) => e.stopPropagation()}>
      <header className="cb-drawer-head">
        <div className="cb-drawer-tabs">
          <button
            type="button"
            className={mode === 'outline' ? 'active' : ''}
            onClick={() => onChangeMode('outline')}
          >
            <Icon name="list" size={13} /> 大纲 ({cards.length})
          </button>
          <button
            type="button"
            className={mode === 'markdown' ? 'active' : ''}
            onClick={() => onChangeMode('markdown')}
          >
            <Icon name="book" size={13} /> Markdown
          </button>
        </div>
        <button type="button" className="cb-drawer-close" onClick={onClose} title="关闭抽屉">
          <Icon name="close" size={14} />
        </button>
      </header>

      {mode === 'outline' ? (
        <div className="cb-drawer-body">
          <div className="cb-drawer-search">
            <Icon name="search" size={13} />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索节点标题或正文…"
            />
            {search && (
              <button type="button" onClick={() => setSearch('')}>
                <Icon name="close" size={11} />
              </button>
            )}
          </div>

          <div className="cb-outline-list">
            {filteredCards.length === 0 ? (
              <div className="cb-drawer-empty">没有找到匹配的节点</div>
            ) : (
              filteredCards.map((c) => {
                const title = cardDisplayTitle(c, itemMap)
                const outCount = links.filter((l) => l.from_id === c.id).length
                const p = parsePayload(c.payload)
                const memberCount = c.kind === 'group'
                  ? cards.filter((m) => m.kind !== 'group' && parsePayload(m.payload).parentId === c.id).length
                  : 0
                return (
                  <button
                    key={c.id}
                    type="button"
                    className={`cb-outline-item ${selectedCardId === c.id ? 'is-selected' : ''} ${c.kind === 'group' ? 'is-group' : ''}`}
                    onClick={() => onLocateCard(c.id)}
                  >
                    <span className="cb-oi-icon">
                      <Icon name={KIND_ICON[c.kind]} size={13} />
                    </span>
                    <span className="cb-oi-copy">
                      <span className="cb-oi-title">{title}</span>
                      <span className="cb-oi-meta">
                        {KIND_LABEL[c.kind]}
                        {c.kind === 'group' ? ` · ${memberCount} 成员${p.collapsed ? ' · 已折叠' : ''}` : ''}
                        {outCount > 0 ? ` · ${outCount} 连线` : ''}
                      </span>
                    </span>
                  </button>
                )
              })
            )}
          </div>
        </div>
      ) : (
        <div className="cb-drawer-body">
          <div className="cb-md-toolbar">
            <div className="cb-md-seg">
              <button type="button" className={mdTab === 'preview' ? 'active' : ''} onClick={() => setMdTab('preview')}>
                渲染预览
              </button>
              <button type="button" className={mdTab === 'source' ? 'active' : ''} onClick={() => setMdTab('source')}>
                源码
              </button>
            </div>
            <div className="cb-md-actions">
              <button type="button" onClick={() => void copyMarkdown()} title="复制 Markdown">
                复制
              </button>
              <button type="button" className="primary" onClick={downloadMarkdown} title="导出为 .md 文件">
                导出 .md
              </button>
            </div>
          </div>

          {mdTab === 'preview' ? (
            <div className="cb-md-drawer-preview" dangerouslySetInnerHTML={{ __html: previewHtml }} />
          ) : (
            <pre className="cb-md-drawer-source"><code>{markdown}</code></pre>
          )}
        </div>
      )}
    </aside>
  )
}
