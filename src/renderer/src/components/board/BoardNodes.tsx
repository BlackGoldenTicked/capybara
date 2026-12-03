/**
 * 商用级白板节点集合（参考 Canvasight）：
 * - 通过 useBoardActions() 获取稳定回调，配合 React.memo 彻底杜绝多余重渲染与边框闪烁；
 * - NoteNode：单击标题直接编辑 + TipTap 内联 WYSIWYG Markdown 编辑器（读写一体、IME 安全、ResizeObserver 同步连线端口）；
 * - LinkNode：内联 URL 输入框（彻底告别 window.prompt）+ 自动抓取 OG 封面/标题/摘要；
 * - RefNode：资料库引用卡片，一键跳回阅读器查看原文；
 * - AssetNode：无边框图片直出、原生视频控制条不遮挡、单层文件格式徽章卡；
 * - GroupNode：语义化分组容器（内联标题/说明、克制的色标切换、折叠摘要卡、拖边缩放）。
 */

import { memo, useEffect, useRef, useState } from 'react'
import { Handle, NodeResizer, Position, useUpdateNodeInternals, type NodeProps } from '@xyflow/react'
import type { Card, ItemRow } from '../../env'
import { fmtBytes, parsePayload, patchPayload } from '../../lib/board-graph'
import { useBoardActions } from './BoardActionsContext'
import { NoteRichEditor } from './NoteRichEditor'
import { Icon } from '../icons'

export interface BoardNodeData extends Record<string, unknown> {
  card: Card
  item?: ItemRow
  related?: boolean
  memberCount?: number
  isDropTarget?: boolean
  autoFocus?: boolean
}

/** 节点左右居中连接手柄（悬停显现，点击直接唤出创建并连接菜单） */
function NodeHandles({ cardId }: { cardId: number }) {
  const actions = useBoardActions()
  return (
    <>
      <Handle
        type="target"
        position={Position.Left}
        className="cb-handle cb-handle-left"
        onClick={(e) => {
          e.stopPropagation()
          actions.onQuickAddFromHandle(cardId, 'left', e.clientX, e.clientY)
        }}
        title="拖线连接，或点击新建上游节点"
      />
      <Handle
        type="source"
        position={Position.Right}
        className="cb-handle cb-handle-right"
        onClick={(e) => {
          e.stopPropagation()
          actions.onQuickAddFromHandle(cardId, 'right', e.clientX, e.clientY)
        }}
        title="拖线连接，或点击新建下游节点"
      />
    </>
  )
}

/** 1. 笔记节点（内联标题 + TipTap WYSIWYG Markdown 正文，读写无跳动） */
export const NoteNode = memo(function NoteNode({ id, data, selected }: NodeProps) {
  const { card, related, autoFocus } = data as BoardNodeData
  const actions = useBoardActions()
  const updateNodeInternals = useUpdateNodeInternals()
  const rootRef = useRef<HTMLDivElement>(null)
  const titleInputRef = useRef<HTMLInputElement>(null)
  const [titleDraft, setTitleDraft] = useState(card.title || '')
  const composingTitleRef = useRef(false)

  // 仅当外部（非当前聚焦）修改标题时同步
  useEffect(() => {
    if (document.activeElement !== titleInputRef.current) {
      setTitleDraft(card.title || '')
    }
  }, [card.title])

  // 新建节点自动聚焦标题输入框
  useEffect(() => {
    if (autoFocus && titleInputRef.current) {
      titleInputRef.current.focus()
      titleInputRef.current.select()
      actions.onClearAutoFocus()
    }
  }, [autoFocus, actions])

  // 内容增高时通知 XYFlow 重新测量，保证左右手柄和贝塞尔连线永不错位
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    let raf = 0
    const ro = new ResizeObserver(() => {
      cancelAnimationFrame(raf)
      raf = requestAnimationFrame(() => updateNodeInternals(id))
    })
    ro.observe(el)
    return () => {
      cancelAnimationFrame(raf)
      ro.disconnect()
    }
  }, [id, updateNodeInternals])

  const commitTitle = () => {
    if (composingTitleRef.current) return
    const next = titleDraft.trim()
    if (next !== (card.title || '')) {
      actions.onUpdateCard(card.id, { title: next })
    }
  }

  return (
    <div ref={rootRef} className={`cb-node cb-note-node ${selected ? 'is-selected' : ''} ${related ? 'is-related' : ''}`}>
      <NodeHandles cardId={card.id} />

      <div className="cb-node-head">
        <span className="cb-node-badge">
          <Icon name="type" size={11} /> 笔记
        </span>
        <div className="cb-node-tools nodrag">
          <button type="button" title="弹窗精编" onClick={() => actions.onOpenEditor(card.id)}>
            <Icon name="edit" size={12} />
          </button>
          <button type="button" title="复制副本" onClick={() => actions.onDuplicateCard(card)}>
            <Icon name="plus" size={12} />
          </button>
          <button type="button" className="danger" title="删除节点" onClick={() => actions.onDeleteCard(card.id)}>
            <Icon name="trash" size={12} />
          </button>
        </div>
      </div>

      {/* 单击即可直接输入标题（无双层切换跳动） */}
      <input
        ref={titleInputRef}
        className="cb-inline-title nodrag"
        value={titleDraft}
        placeholder="输入标题…"
        onMouseDown={(e) => e.stopPropagation()}
        onCompositionStart={() => { composingTitleRef.current = true }}
        onCompositionEnd={() => { composingTitleRef.current = false }}
        onChange={(e) => setTitleDraft(e.target.value)}
        onBlur={commitTitle}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            commitTitle()
            // 回车直接把焦点交给下方正文编辑器
            const editorEl = rootRef.current?.querySelector('.cb-tiptap-content') as HTMLElement | null
            editorEl?.focus()
          }
          if (e.key === 'Escape') {
            setTitleDraft(card.title || '')
            titleInputRef.current?.blur()
          }
        }}
      />

      {/* TipTap WYSIWYG Markdown 正文编辑器 */}
      <NoteRichEditor
        value={card.body || ''}
        onChange={(nextMd) => actions.onUpdateCard(card.id, { body: nextMd })}
        onOpenExternal={(u) => actions.onOpenExternal(u)}
      />
    </div>
  )
})

/** 2. 知识库引用节点 */
export const RefNode = memo(function RefNode({ data, selected }: NodeProps) {
  const { card, item, related } = data as BoardNodeData
  const actions = useBoardActions()
  const p = parsePayload(card.payload)
  const sourceLabel = item?.source_name || p.note || '资料库引用'
  const title = card.title || item?.title || `条目 #${card.item_id ?? ''}`
  const summary = card.body || item?.summary || '（无摘要）'

  return (
    <div className={`cb-node cb-ref-node ${selected ? 'is-selected' : ''} ${related ? 'is-related' : ''}`}>
      <NodeHandles cardId={card.id} />
      <div className="cb-node-head">
        <span className="cb-node-badge is-ref">
          <Icon name="ref" size={11} /> {sourceLabel}
        </span>
        <div className="cb-node-tools nodrag">
          {card.item_id != null && (
            <button type="button" title="在阅读器中打开原文" onClick={() => actions.onOpenItem(card.item_id!)}>
              <Icon name="book" size={12} />
            </button>
          )}
          {p.url && (
            <button type="button" title="在浏览器打开原网页" onClick={() => actions.onOpenExternal(p.url!)}>
              <Icon name="external" size={12} />
            </button>
          )}
          <button type="button" title="编辑卡片" onClick={() => actions.onOpenEditor(card.id)}>
            <Icon name="edit" size={12} />
          </button>
          <button type="button" className="danger" title="删除卡片" onClick={() => actions.onDeleteCard(card.id)}>
            <Icon name="trash" size={12} />
          </button>
        </div>
      </div>

      <div
        className="cb-ref-title"
        onDoubleClick={() => {
          if (card.item_id != null) actions.onOpenItem(card.item_id)
          else if (p.url) actions.onOpenExternal(p.url)
        }}
      >
        {title}
      </div>
      <p className="cb-ref-summary">{summary}</p>
    </div>
  )
})

/** 3. 链接富预览节点（内联 URL 输入，彻底告别 window.prompt） */
export const LinkNode = memo(function LinkNode({ data, selected }: NodeProps) {
  const { card, related, autoFocus } = data as BoardNodeData
  const actions = useBoardActions()
  const p = parsePayload(card.payload)
  const [editingUrl, setEditingUrl] = useState(!p.url)
  const [urlDraft, setUrlDraft] = useState(p.url || '')
  const [fetching, setFetching] = useState(false)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if ((autoFocus || !p.url) && editingUrl && inputRef.current) {
      inputRef.current.focus()
      if (autoFocus) actions.onClearAutoFocus()
    }
  }, [autoFocus, editingUrl, p.url, actions])

  const submitUrl = async () => {
    let raw = urlDraft.trim()
    if (!raw) {
      if (p.url) setEditingUrl(false)
      return
    }
    if (!/^https?:\/\//i.test(raw)) raw = `https://${raw}`
    setEditingUrl(false)
    setFetching(true)
    try {
      await actions.onFetchLinkPreview(card.id, raw)
    } finally {
      setFetching(false)
    }
  }

  const host = p.previewSite || (() => {
    try { return p.url ? new URL(p.url).hostname.replace(/^www\./, '') : '' } catch { return '' }
  })()

  return (
    <div className={`cb-node cb-link-node ${selected ? 'is-selected' : ''} ${related ? 'is-related' : ''}`}>
      <NodeHandles cardId={card.id} />
      <div className="cb-node-head">
        <span className="cb-node-badge">
          <Icon name="link" size={11} /> {fetching ? '正在抓取预览…' : (host || '网页链接')}
        </span>
        <div className="cb-node-tools nodrag">
          {p.url && (
            <button type="button" title="打开网页" onClick={() => actions.onOpenExternal(p.url!)}>
              <Icon name="external" size={12} />
            </button>
          )}
          <button
            type="button"
            title="修改链接地址"
            onClick={() => { setUrlDraft(p.url || ''); setEditingUrl(true) }}
          >
            <Icon name="edit" size={12} />
          </button>
          <button type="button" className="danger" title="删除" onClick={() => actions.onDeleteCard(card.id)}>
            <Icon name="trash" size={12} />
          </button>
        </div>
      </div>

      {editingUrl ? (
        <div className="cb-link-inline-form nodrag" onMouseDown={(e) => e.stopPropagation()}>
          <input
            ref={inputRef}
            className="cb-link-url-input"
            value={urlDraft}
            placeholder="粘贴或输入网页链接，回车自动抓取预览…"
            onChange={(e) => setUrlDraft(e.target.value)}
            onBlur={() => {
              if (urlDraft.trim()) void submitUrl()
              else if (p.url) setEditingUrl(false)
            }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); void submitUrl() }
              if (e.key === 'Escape') {
                if (p.url) setEditingUrl(false)
                else actions.onDeleteCard(card.id)
              }
            }}
          />
          <button type="button" className="cb-link-submit" onMouseDown={(e) => e.preventDefault()} onClick={() => void submitUrl()}>
            确认
          </button>
        </div>
      ) : (
        <>
          {p.previewImage && (
            <div
              className="cb-link-cover"
              style={{ backgroundImage: `url(${p.previewImage})` }}
              onClick={() => p.url && actions.onOpenExternal(p.url)}
            />
          )}
          <div
            className="cb-link-title"
            onClick={() => p.url && actions.onOpenExternal(p.url)}
          >
            {p.previewTitle || card.title || p.url || '未命名链接'}
          </div>
          {(p.previewDesc || card.body) && (
            <p className="cb-ref-summary">{card.body || p.previewDesc}</p>
          )}
        </>
      )}
    </div>
  )
})

function fileFormatBadge(filename?: string): { ext: string; color: string } {
  const ext = (filename?.split('.').pop() || '').toUpperCase().slice(0, 5)
  if (!ext || ext === filename?.toUpperCase()) return { ext: 'FILE', color: '#6b7280' }
  if (ext === 'PDF') return { ext, color: '#dc2626' }
  if (ext === 'MD' || ext === 'TXT') return { ext, color: '#2563eb' }
  if (ext === 'CSV' || ext === 'XLS' || ext === 'XLSX') return { ext, color: '#16a34a' }
  if (ext === 'PPT' || ext === 'PPTX' || ext === 'KEY') return { ext, color: '#ea580c' }
  if (ext === 'ZIP' || ext === 'TAR' || ext === 'GZ') return { ext, color: '#7c3aed' }
  if (['TS', 'TSX', 'JS', 'PY', 'RS', 'GO', 'JSON', 'YAML', 'HTML', 'CSS'].includes(ext)) return { ext, color: '#0284c7' }
  return { ext, color: '#6b7280' }
}

/** 4. 一等资产节点（Image / Video / File） */
export const AssetNode = memo(function AssetNode({ data, selected }: NodeProps) {
  const { card, related } = data as BoardNodeData
  const actions = useBoardActions()
  const p = parsePayload(card.payload)
  const assetSrc = p.localPath
    ? `local-path://${encodeURIComponent(p.localPath)}`
    : p.file
      ? `board-asset://${p.file}`
      : p.url || ''

  if (card.kind === 'image') {
    return (
      <div className={`cb-asset cb-asset-image ${selected ? 'is-selected' : ''} ${related ? 'is-related' : ''}`}>
        <NodeHandles cardId={card.id} />
        <div className="cb-asset-float-tools nodrag">
          {assetSrc && (
            <button type="button" title="放大预览" onClick={() => actions.onZoomImage(assetSrc)}>
              <Icon name="maximize" size={12} />
            </button>
          )}
          <button type="button" title="编辑说明" onClick={() => actions.onOpenEditor(card.id)}>
            <Icon name="edit" size={12} />
          </button>
          <button type="button" className="danger" title="删除图片节点" onClick={() => actions.onDeleteCard(card.id)}>
            <Icon name="trash" size={12} />
          </button>
        </div>
        <div
          className="cb-asset-media-surface"
          onDoubleClick={() => assetSrc && actions.onZoomImage(assetSrc)}
        >
          {assetSrc ? (
            <img src={assetSrc} alt={p.name || card.title || '图片资产'} draggable={false} />
          ) : (
            <div className="cb-asset-placeholder">图片资源不可用</div>
          )}
        </div>
      </div>
    )
  }

  if (card.kind === 'video') {
    return (
      <div className={`cb-asset cb-asset-video ${selected ? 'is-selected' : ''} ${related ? 'is-related' : ''}`}>
        <NodeHandles cardId={card.id} />
        <div className="cb-asset-float-tools nodrag">
          <button type="button" className="danger" title="删除视频节点" onClick={() => actions.onDeleteCard(card.id)}>
            <Icon name="trash" size={12} />
          </button>
        </div>
        <div className="cb-asset-media-surface cb-video-stage">
          {assetSrc ? (
            <>
              <video className="cb-video-el nodrag" src={assetSrc} controls preload="metadata" />
              <div className="cb-video-select-layer" title="拖拽移动或选中视频节点" />
            </>
          ) : (
            <div className="cb-asset-placeholder">视频资源不可用</div>
          )}
        </div>
      </div>
    )
  }

  const badge = fileFormatBadge(p.name || card.title)
  const sizeStr = fmtBytes(p.size)
  return (
    <div
      className={`cb-asset cb-asset-file ${selected ? 'is-selected' : ''} ${related ? 'is-related' : ''}`}
      onDoubleClick={() => { if (p.file) actions.onOpenFile(p.file) }}
    >
      <NodeHandles cardId={card.id} />
      <div className="cb-asset-float-tools nodrag">
        {p.file && (
          <button type="button" title="用系统默认程序打开文件" onClick={() => actions.onOpenFile(p.file!)}>
            <Icon name="external" size={12} />
          </button>
        )}
        <button type="button" title="编辑" onClick={() => actions.onOpenEditor(card.id)}>
          <Icon name="edit" size={12} />
        </button>
        <button type="button" className="danger" title="删除" onClick={() => actions.onDeleteCard(card.id)}>
          <Icon name="trash" size={12} />
        </button>
      </div>
      <div className="cb-file-body">
        <div className="cb-file-badge" style={{ '--fmt-color': badge.color } as React.CSSProperties}>
          <span>{badge.ext}</span>
        </div>
        <div className="cb-file-copy">
          <div className="cb-file-name" title={p.name || card.title}>{p.name || card.title || '未命名文件'}</div>
          <div className="cb-file-meta">
            {badge.ext}{sizeStr ? ` · ${sizeStr}` : ''}
          </div>
        </div>
      </div>
    </div>
  )
})

const GROUP_TONES: Array<{ id: string; label: string; dot: string }> = [
  { id: '', label: '中性灰', dot: '#8b92a1' },
  { id: 'blue', label: '沉稳蓝', dot: '#4f86f7' },
  { id: 'amber', label: '暖琥珀', dot: '#d99b26' },
  { id: 'rose', label: '绯红标', dot: '#d95b72' }
]

/** 5. 语义分组容器节点（单层归属、单击重命名、可选副标题、克制色标） */
export const GroupNode = memo(function GroupNode({ data, selected }: NodeProps) {
  const { card, memberCount = 0, isDropTarget, autoFocus } = data as BoardNodeData
  const actions = useBoardActions()
  const p = parsePayload(card.payload)
  const collapsed = Boolean(p.collapsed)
  const tone = p.note || ''
  const [nameDraft, setNameDraft] = useState(card.title || '未命名分组')
  const [descDraft, setDescDraft] = useState(p.description || '')
  const nameRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (document.activeElement !== nameRef.current) setNameDraft(card.title || '未命名分组')
  }, [card.title])

  useEffect(() => {
    setDescDraft(p.description || '')
  }, [p.description])

  useEffect(() => {
    if (autoFocus && nameRef.current) {
      nameRef.current.focus()
      nameRef.current.select()
      actions.onClearAutoFocus()
    }
  }, [autoFocus, actions])

  const commitName = () => {
    const trimmed = nameDraft.trim() || '未命名分组'
    if (trimmed !== card.title) actions.onUpdateCard(card.id, { title: trimmed })
  }

  const commitDesc = () => {
    const trimmed = descDraft.trim()
    if (trimmed !== (p.description || '')) {
      actions.onUpdateCard(card.id, { payload: patchPayload(card.payload, { description: trimmed }) })
    }
  }

  const setTone = (nextTone: string) => {
    actions.onUpdateCard(card.id, { payload: patchPayload(card.payload, { note: nextTone }) })
  }

  return (
    <div
      className={`cb-group ${tone ? `tone-${tone}` : ''} ${collapsed ? 'is-collapsed' : ''} ${selected ? 'is-selected' : ''} ${isDropTarget ? 'is-drop-target' : ''}`}
    >
      {!collapsed && (
        <NodeResizer
          isVisible={Boolean(selected)}
          minWidth={360}
          minHeight={180}
          lineClassName="cb-group-resize-line"
          handleClassName="cb-group-resize-handle"
          onResizeEnd={(_ev, params) => {
            actions.onResizeGroup(card.id, Math.round(params.x), Math.round(params.y), Math.round(params.width), Math.round(params.height))
          }}
        />
      )}

      {collapsed && (
        <>
          <Handle type="target" position={Position.Left} className="cb-handle cb-handle-group" />
          <Handle type="source" position={Position.Right} className="cb-handle cb-handle-group" />
        </>
      )}

      <header className="cb-group-head">
        <div className="cb-group-copy">
          <input
            ref={nameRef}
            className="cb-group-title-input nodrag"
            value={nameDraft}
            placeholder="分组名称…"
            onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => setNameDraft(e.target.value)}
            onBlur={commitName}
            onKeyDown={(e) => {
              if (e.key === 'Enter') nameRef.current?.blur()
              if (e.key === 'Escape') { setNameDraft(card.title || '未命名分组'); nameRef.current?.blur() }
            }}
          />
          {!collapsed && (
            <input
              className="cb-group-desc-input nodrag"
              value={descDraft}
              placeholder="添加分组说明（可选）…"
              onMouseDown={(e) => e.stopPropagation()}
              onChange={(e) => setDescDraft(e.target.value)}
              onBlur={commitDesc}
              onKeyDown={(e) => {
                if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur()
              }}
            />
          )}
        </div>

        {/* 选中时显示克制的语义色标点 */}
        {selected && !collapsed && (
          <div className="cb-group-tones nodrag" onMouseDown={(e) => e.stopPropagation()}>
            {GROUP_TONES.map((t) => (
              <button
                key={t.id || 'neutral'}
                type="button"
                className={`cb-tone-dot ${tone === t.id ? 'active' : ''}`}
                style={{ background: t.dot }}
                title={`分组色标：${t.label}`}
                onClick={() => setTone(t.id)}
              />
            ))}
          </div>
        )}

        <span className="cb-group-count">{memberCount} 节点</span>

        <div className="cb-group-controls nodrag">
          {!collapsed && (
            <button
              type="button"
              disabled={memberCount === 0}
              title={memberCount === 0 ? '分组内暂无节点' : '按成员内容自适应分组尺寸'}
              onClick={() => actions.onFitGroup(card.id)}
            >
              <Icon name="frame" size={13} />
            </button>
          )}
          <button
            type="button"
            title={collapsed ? '展开分组' : '折叠为紧凑摘要卡'}
            onClick={() => actions.onToggleGroupCollapse(card.id)}
          >
            <Icon name={collapsed ? 'chevronRight' : 'chevronDown'} size={13} />
          </button>
          <button
            type="button"
            title="解散分组（保留全部节点与连线）"
            onClick={() => actions.onUngroup(card.id)}
          >
            <Icon name="undo" size={13} />
          </button>
          <button
            type="button"
            className="danger"
            title="删除分组框架（成员留在原地）"
            onClick={() => actions.onDeleteCard(card.id)}
          >
            <Icon name="trash" size={13} />
          </button>
        </div>
      </header>

      {!collapsed && memberCount === 0 && (
        <div className="cb-group-empty">将节点拖入此区域，或选中多个节点按 ⌘G 分组</div>
      )}
    </div>
  )
})
