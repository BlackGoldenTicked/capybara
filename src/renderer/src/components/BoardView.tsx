/**
 * Capybara 商用级知识白板（深度参考 Canvasight 架构）：
 * - 单向稳定数据流：XYFlow 原生持有拖拽坐标与选中状态，彻底杜绝 setRfNodes ↔ onSelectionChange 循环闪烁；
 * - Ref-backed BoardActionsProvider：节点回调引用永久稳定，React.memo 精准生效；
 * - 极速内联编辑：笔记支持 TipTap WYSIWYG Markdown 实时排版，链接支持卡内 URL 表单，分组支持单击改名与色标；
 * - 完整空间工作流：语义分组（折叠+跨界聚合边）、拖线/点击手柄创建菜单、智能排版、右侧大纲与 Markdown 导出抽屉。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Background,
  BackgroundVariant,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
  type Node,
  type OnConnectEnd,
  type OnNodeDrag
} from '@xyflow/react'
import '@xyflow/react/dist/style.css'
import { useStore } from '../store'
import type { BoardLink, Card, CardKind, ItemRow } from '../env'
import type { BoardLayoutChange } from '../../../shared/board-layout'
import {
  arrangeGroupDrop,
  computeGroupBounds,
  computeSmartLayout,
  deriveVisibleGraph,
  estimateCardSize,
  GROUP_COLLAPSED_H,
  GROUP_COLLAPSED_W,
  growGroupToFit,
  parsePayload,
  patchPayload
} from '../lib/board-graph'
import { BoardActionsProvider, type BoardNodeActions } from './board/BoardActionsContext'
import { AssetNode, GroupNode, LinkNode, NoteNode, RefNode, type BoardNodeData } from './board/BoardNodes'
import { BoardEdge, type BoardEdgeData } from './board/BoardEdge'
import { BoardRightDrawer, type BoardDrawerMode } from './board/BoardRightDrawer'
import { CardEditor } from './CardEditor'
import { Icon } from './icons'

const NODE_TYPES = {
  text: NoteNode,
  ref: RefNode,
  link: LinkNode,
  image: AssetNode,
  video: AssetNode,
  file: AssetNode,
  group: GroupNode
}

const EDGE_TYPES = {
  scatter: BoardEdge
}

const ZOOM_PRESETS = [0.5, 0.75, 1, 1.25, 1.5, 2]

interface ConnectMenuState {
  screenX: number
  screenY: number
  flowX: number
  flowY: number
  fromCardId: number
  direction: 'source' | 'target'
}

type UndoSnapshot =
  | { type: 'move' | 'delete'; cards: Card[]; links?: BoardLink[] }
  | { type: 'layout'; boardId: number; before: BoardLayoutChange[]; after: BoardLayoutChange[] }

function setsEqual(a: Set<number>, b: Set<number>): boolean {
  if (a.size !== b.size) return false
  for (const v of a) if (!b.has(v)) return false
  return true
}

function BoardCanvasInner() {
  const {
    cards,
    links,
    activeBoardId,
    boards,
    createBoard,
    addCard,
    updateCard,
    moveCard,
    applyBoardLayout,
    deleteCard,
    addLink,
    deleteLink,
    updateLink,
    renameBoard,
    deleteBoard,
    openInBrowser,
    showToast
  } = useStore()

  const rf = useReactFlow()
  const canvasWrapRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const [itemMap, setItemMap] = useState<Record<number, ItemRow>>({})
  const [tool, setTool] = useState<'select' | 'pan'>('select')
  const [spacePan, setSpacePan] = useState(false)
  const [drawer, setDrawer] = useState<BoardDrawerMode>(null)
  const [showMiniMap, setShowMiniMap] = useState(false)
  const [zoomPct, setZoomPct] = useState(100)
  const [zoomMenuOpen, setZoomMenuOpen] = useState(false)

  // 选中态（由 XYFlow 单向通知，绝不反向触发 useEffect 重建全部节点）
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set())
  const selectedEdgeLinkIdsRef = useRef<number[]>([])
  const pendingSelectIdsRef = useRef<Set<string> | null>(null)
  const [hoveredNodeId, setHoveredNodeId] = useState<number | null>(null)
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null)
  const [dropGroupId, setDropGroupId] = useState<number | null>(null)
  const focusCardId = useStore((state) => state.boardFocusCardId)
  const [autoFocusCardId, setAutoFocusCardId] = useState<number | null>(null)

  // 拖拽状态全部放进 Ref：60fps 零多余 React 重渲染
  const draggingIdsRef = useRef<Set<string>>(new Set())
  const dragStartRef = useRef<{
    cards: Map<number, Card>
    carriedMembers: Map<number, Card[]>
  } | null>(null)

  // 弹窗与浮层
  const [editingId, setEditingId] = useState<number | null>(null)
  const [editingBoardName, setEditingBoardName] = useState(false)
  const [boardNameDraft, setBoardNameDraft] = useState('')
  const [lightbox, setLightbox] = useState<string | null>(null)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [pickerItems, setPickerItems] = useState<ItemRow[]>([])
  const [pickerQ, setPickerQ] = useState('')
  const [connectMenu, setConnectMenu] = useState<ConnectMenuState | null>(null)

  const pendingCreateRef = useRef<{
    kind: CardKind
    flowX: number
    flowY: number
    connect?: { fromCardId: number; direction: 'source' | 'target' }
  } | null>(null)

  // 撤销 / 重做栈 & 剪贴板
  const undoStack = useRef<UndoSnapshot[]>([])
  const redoStack = useRef<UndoSnapshot[]>([])
  const clipboardRef = useRef<Card[]>([])
  const [undoCount, setUndoCount] = useState(0)
  const [redoCount, setRedoCount] = useState(0)

  const syncUndoCounts = () => {
    setUndoCount(undoStack.current.length)
    setRedoCount(redoStack.current.length)
  }

  const pushUndo = (snap: UndoSnapshot) => {
    undoStack.current.push(snap)
    if (undoStack.current.length > 40) undoStack.current.shift()
    redoStack.current = []
    syncUndoCounts()
  }

  // XYFlow 原生受控节点表（唯一数据源，保留 measured 与 selected）
  const [rfNodes, setRfNodes, onNodesChange] = useNodesState<Node<BoardNodeData>>([])

  /** 一次性程序化选中指定节点（兼容刚新建尚未同步进 rfNodes 的节点，0 循环） */
  const selectOnly = useCallback((ids: number[]) => {
    const idStrSet = new Set(ids.map(String))
    pendingSelectIdsRef.current = idStrSet
    setRfNodes((prev) => prev.map((n) => (
      n.selected === idStrSet.has(n.id) ? n : { ...n, selected: idStrSet.has(n.id) }
    )))
    setSelectedIds(new Set(ids))
  }, [setRfNodes])

  // 加载资料库条目映射
  useEffect(() => {
    void window.capybara.invoke('items:list', 'all', '').then((r) => {
      const map: Record<number, ItemRow> = {}
      for (const it of (r as ItemRow[]) || []) map[it.id] = it
      setItemMap(map)
    })
  }, [activeBoardId])

  // 切换白板时重置局部状态并自适应视野
  useEffect(() => {
    setSelectedIds(new Set())
    setConnectMenu(null)
    setAutoFocusCardId(null)
    setDropGroupId(null)
    dragStartRef.current = null
    draggingIdsRef.current.clear()
    undoStack.current = []
    redoStack.current = []
    syncUndoCounts()
    const t = setTimeout(() => {
      const card = useStore.getState().cards.find((entry) => entry.id === focusCardId)
      if (card) {
        const size = estimateCardSize(card)
        selectOnly([card.id])
        void rf.setCenter(card.x + size.w / 2, card.y + size.h / 2, { zoom: 1, duration: 220 })
      } else {
        void rf.fitView({ padding: 0.16, duration: 220, maxZoom: 1.05 })
      }
    }, 80)
    return () => clearTimeout(t)
  }, [activeBoardId, focusCardId, rf, selectOnly])

  const board = boards.find((b) => b.id === activeBoardId)

  const getViewportCenter = useCallback(() => {
    const rect = canvasWrapRef.current?.getBoundingClientRect()
    if (!rect) return { x: 240, y: 180 }
    return rf.screenToFlowPosition({ x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 })
  }, [rf])

  const openItemInReader = useCallback((itemId: number) => {
    const st = useStore.getState()
    st.setScreen('library')
    st.select(itemId)
  }, [])

  /** 抓取链接 OG 富预览并更新卡片（使用真实 IPC boards:fetchLinkPreview 并保留 parentId） */
  const fetchLinkPreview = useCallback(async (cardId: number, url: string) => {
    const trimmed = url.trim()
    const existing = useStore.getState().cards.find((c) => c.id === cardId)
    const basePayload = parsePayload(existing?.payload)
    await updateCard(cardId, {
      title: trimmed,
      payload: JSON.stringify({ ...basePayload, url: trimmed })
    })
    try {
      const og = await window.capybara.invoke('boards:fetchLinkPreview', trimmed) as { title?: string; desc?: string; image?: string; site?: string } | null
      if (og && (og.title || og.image || og.desc)) {
        const latest = useStore.getState().cards.find((c) => c.id === cardId)
        const latestPayload = parsePayload(latest?.payload)
        await updateCard(cardId, {
          title: og.title || trimmed,
          payload: JSON.stringify({
            ...latestPayload,
            url: trimmed,
            previewTitle: og.title || '',
            previewDesc: og.desc || '',
            previewImage: og.image || '',
            previewSite: og.site || ''
          })
        })
      }
    } catch { /* 静默保留原始链接 */ }
  }, [updateCard])

  const createLinkCardAt = useCallback(async (url: string, x: number, y: number): Promise<Card> => {
    const trimmed = url.trim()
    const created = await addCard({
      kind: 'link',
      title: trimmed,
      body: '',
      x: Math.round(x),
      y: Math.round(y),
      w: 340,
      h: 168,
      payload: JSON.stringify({ url: trimmed })
    })
    if (trimmed) void fetchLinkPreview(created.id, trimmed)
    return created
  }, [addCard, fetchLinkPreview])

  const attachPendingLink = useCallback(async (newCardId: number, connect?: { fromCardId: number; direction: 'source' | 'target' }) => {
    if (!connect) return
    if (connect.direction === 'source') await addLink(connect.fromCardId, newCardId)
    else await addLink(newCardId, connect.fromCardId)
  }, [addLink])

  /** 创建各类节点（无 window.prompt，创建即自动聚焦） */
  const spawnCard = useCallback(async (
    kind: CardKind,
    opts?: { flowX?: number; flowY?: number; connect?: { fromCardId: number; direction: 'source' | 'target' } }
  ) => {
    const center = getViewportCenter()
    const offset = (cards.length % 5) * 26
    const x = opts?.flowX ?? (center.x - 170 + offset)
    const y = opts?.flowY ?? (center.y - 80 + offset)

    if (kind === 'text') {
      const created = await addCard({
        kind: 'text',
        title: '',
        body: '',
        x: Math.round(x),
        y: Math.round(y),
        w: 340,
        h: 156
      })
      await attachPendingLink(created.id, opts?.connect)
      setAutoFocusCardId(created.id)
      selectOnly([created.id])
      return
    }

    if (kind === 'link') {
      const created = await addCard({
        kind: 'link',
        title: '',
        body: '',
        x: Math.round(x),
        y: Math.round(y),
        w: 340,
        h: 148,
        payload: JSON.stringify({ url: '' })
      })
      await attachPendingLink(created.id, opts?.connect)
      setAutoFocusCardId(created.id)
      selectOnly([created.id])
      return
    }

    if (kind === 'ref') {
      pendingCreateRef.current = { kind: 'ref', flowX: x, flowY: y, connect: opts?.connect }
      const list = await window.capybara.invoke('items:list', 'all', '') as ItemRow[]
      setPickerItems(list || [])
      setPickerQ('')
      setPickerOpen(true)
      return
    }

    if (kind === 'image' || kind === 'video' || kind === 'file') {
      pendingCreateRef.current = { kind, flowX: x, flowY: y, connect: opts?.connect }
      if (fileRef.current) {
        fileRef.current.accept = kind === 'image' ? 'image/*' : kind === 'video' ? 'video/*' : '*/*'
        fileRef.current.value = ''
        fileRef.current.click()
      }
      return
    }

    if (kind === 'group') {
      const created = await addCard({
        kind: 'group',
        title: '新语义分组',
        body: '',
        x: Math.round(x - 50),
        y: Math.round(y - 50),
        w: 440,
        h: 260,
        payload: JSON.stringify({ collapsed: false })
      })
      setAutoFocusCardId(created.id)
      selectOnly([created.id])
    }
  }, [addCard, attachPendingLink, cards.length, getViewportCenter, selectOnly])

  const onFileSelected = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    const ctx = pendingCreateRef.current
    pendingCreateRef.current = null
    if (!file || !ctx) return
    const localPath = window.capybara.getPathForFile(file)
    if (!localPath) { showToast('无法读取本地文件路径'); return }
    const detectedKind: CardKind = file.type.startsWith('image/')
      ? 'image'
      : file.type.startsWith('video/')
        ? 'video'
        : ctx.kind
    const created = await addCard({
      kind: detectedKind,
      title: file.name,
      body: '',
      x: Math.round(ctx.flowX),
      y: Math.round(ctx.flowY),
      w: 340,
      h: detectedKind === 'file' ? 112 : 240,
      _sourcePath: localPath
    })
    await attachPendingLink(created.id, ctx.connect)
    selectOnly([created.id])
  }

  const onPickRefItem = async (it: ItemRow) => {
    const ctx = pendingCreateRef.current
    pendingCreateRef.current = null
    setPickerOpen(false)
    const center = getViewportCenter()
    const x = ctx?.flowX ?? center.x - 170
    const y = ctx?.flowY ?? center.y - 80
    const created = await addCard({
      kind: 'ref',
      item_id: it.id,
      title: it.title,
      body: it.summary || '',
      x: Math.round(x),
      y: Math.round(y),
      w: 340,
      h: 168,
      payload: JSON.stringify({ url: it.url, note: it.source_name })
    })
    await attachPendingLink(created.id, ctx?.connect)
    selectOnly([created.id])
  }

  const groupSelected = useCallback(async () => {
    const members = cards.filter((c) => selectedIds.has(c.id) && c.kind !== 'group')
    if (members.length === 0) {
      await spawnCard('group')
      return
    }
    const measuredHeights: Record<number, number> = {}
    for (const m of members) {
      const h = rf.getNode(String(m.id))?.measured?.height
      if (h && h > 0) measuredHeights[m.id] = Math.ceil(h)
    }
    const bounds = computeGroupBounds(members, measuredHeights)
    const groupCard = await addCard({
      kind: 'group',
      title: `分组 (${members.length})`,
      body: '',
      x: bounds.x,
      y: bounds.y,
      w: bounds.w,
      h: bounds.h,
      payload: JSON.stringify({ collapsed: false })
    })
    await applyBoardLayout(groupCard.board_id, members.map(({ id, x, y }) => ({ id, x, y, parentId: groupCard.id })))
    setAutoFocusCardId(groupCard.id)
    selectOnly([groupCard.id])
    showToast(`已将 ${members.length} 个节点打包为语义分组`)
  }, [addCard, applyBoardLayout, cards, rf, selectOnly, selectedIds, showToast, spawnCard])

  const ungroupById = useCallback(async (groupId: number) => {
    const members = cards.filter((c) => c.kind !== 'group' && parsePayload(c.payload).parentId === groupId)
    for (const m of members) {
      await updateCard(m.id, { payload: patchPayload(m.payload, { parentId: null }) })
    }
    await deleteCard(groupId)
    showToast('已解散分组，全部节点与连线已保留')
  }, [cards, deleteCard, showToast, updateCard])

  const ungroupSelected = useCallback(async () => {
    const selCards = cards.filter((c) => selectedIds.has(c.id))
    const selGroups = selCards.filter((c) => c.kind === 'group')
    if (selGroups.length > 0) {
      for (const g of selGroups) await ungroupById(g.id)
      return
    }
    const groupedMembers = selCards.filter((c) => parsePayload(c.payload).parentId != null)
    if (groupedMembers.length > 0) {
      for (const m of groupedMembers) {
        await updateCard(m.id, { payload: patchPayload(m.payload, { parentId: null }) })
      }
      showToast(`已将 ${groupedMembers.length} 个节点移出分组`)
    }
  }, [cards, selectedIds, showToast, ungroupById, updateCard])

  const fitGroup = useCallback(async (groupId: number) => {
    const members = cards.filter((c) => c.kind !== 'group' && parsePayload(c.payload).parentId === groupId)
    if (members.length === 0) return
    const measuredHeights: Record<number, number> = {}
    for (const m of members) {
      const h = rf.getNode(String(m.id))?.measured?.height
      if (h && h > 0) measuredHeights[m.id] = Math.ceil(h)
    }
    const bounds = computeGroupBounds(members, measuredHeights)
    await moveCard(groupId, bounds.x, bounds.y)
    await updateCard(groupId, { w: bounds.w, h: bounds.h })
  }, [cards, moveCard, rf, updateCard])

  const toggleGroupCollapse = useCallback(async (groupId: number) => {
    const g = cards.find((c) => c.id === groupId)
    if (!g) return
    const p = parsePayload(g.payload)
    await updateCard(groupId, { payload: patchPayload(g.payload, { collapsed: !p.collapsed }) })
  }, [cards, updateCard])

  /** 批量原子删除多个选中节点（合并为单条 Undo 快照，⌘Z 可一次性恢复所有节点与相互连线） */
  const deleteSelectedCards = useCallback(async (ids: number[]) => {
    const idSet = new Set(ids)
    const groupsToDissolve = cards.filter((c) => idSet.has(c.id) && c.kind === 'group')
    const nodesToDelete = cards.filter((c) => idSet.has(c.id) && c.kind !== 'group')
    for (const g of groupsToDissolve) await ungroupById(g.id)
    if (nodesToDelete.length > 0) {
      const delSet = new Set(nodesToDelete.map((c) => c.id))
      const relatedLinks = links.filter((l) => delSet.has(l.from_id) || delSet.has(l.to_id))
      pushUndo({ type: 'delete', cards: nodesToDelete, links: relatedLinks })
      for (const l of relatedLinks) await deleteLink(l.id)
      for (const c of nodesToDelete) await deleteCard(c.id)
    }
    setSelectedIds(new Set())
  }, [cards, deleteCard, deleteLink, links, ungroupById])

  const handleDeleteCard = useCallback(async (cardId: number) => {
    await deleteSelectedCards([cardId])
  }, [deleteSelectedCards])

  const handleDuplicateCard = useCallback(async (card: Card) => {
    const p = parsePayload(card.payload)
    const created = await addCard({
      kind: card.kind,
      item_id: card.item_id,
      title: card.title,
      body: card.body,
      x: Math.round(card.x + 36),
      y: Math.round(card.y + 36),
      w: card.w,
      h: card.h,
      payload: JSON.stringify({ ...p, parentId: null })
    })
    selectOnly([created.id])
  }, [addCard, selectOnly])

  const handleSmartLayout = useCallback(async () => {
    const updates = computeSmartLayout(cards, links)
    if (updates.length === 0) return
    pushUndo({ type: 'move', cards: cards.map((c) => ({ ...c })) })
    for (const u of updates) {
      await moveCard(u.id, u.x, u.y)
      if (u.w != null && u.h != null) await updateCard(u.id, { w: u.w, h: u.h })
    }
    setTimeout(() => {
      try { rf.fitView({ padding: 0.16, duration: 280, maxZoom: 1.05 }) } catch { /* ignore */ }
    }, 60)
    showToast('已按图谱脉络智能重排画布')
  }, [cards, links, moveCard, rf, showToast, updateCard])

  const alignSelected = useCallback(async (mode: 'left' | 'top' | 'distH' | 'distV') => {
    const sel = cards.filter((c) => selectedIds.has(c.id) && c.kind !== 'group')
    if (sel.length < 2) return
    pushUndo({ type: 'move', cards: sel.map((c) => ({ ...c })) })
    if (mode === 'left') {
      const minX = Math.min(...sel.map((c) => c.x))
      for (const c of sel) await moveCard(c.id, minX, c.y)
    } else if (mode === 'top') {
      const minY = Math.min(...sel.map((c) => c.y))
      for (const c of sel) await moveCard(c.id, c.x, minY)
    } else if (mode === 'distH' && sel.length >= 3) {
      const sorted = [...sel].sort((a, b) => a.x - b.x)
      const first = sorted[0].x
      const step = (sorted[sorted.length - 1].x - first) / (sorted.length - 1)
      for (let i = 1; i < sorted.length - 1; i++) {
        await moveCard(sorted[i].id, Math.round(first + step * i), sorted[i].y)
      }
    } else if (mode === 'distV' && sel.length >= 3) {
      const sorted = [...sel].sort((a, b) => a.y - b.y)
      const first = sorted[0].y
      const step = (sorted[sorted.length - 1].y - first) / (sorted.length - 1)
      for (let i = 1; i < sorted.length - 1; i++) {
        await moveCard(sorted[i].id, sorted[i].x, Math.round(first + step * i))
      }
    }
  }, [cards, moveCard, selectedIds])

  const undo = useCallback(async () => {
    const act = undoStack.current.pop()
    if (!act) return
    if (act.type === 'layout') {
      try {
        await applyBoardLayout(act.boardId, act.before)
        redoStack.current.push(act)
        showToast('已撤销拖放')
      } catch {
        undoStack.current.push(act)
        showToast('无法撤销拖放')
      }
    } else if (act.type === 'move') {
      const curSnapshot = act.cards.map((old) => {
        const cur = cards.find((c) => c.id === old.id)
        return cur ? { ...cur } : old
      })
      redoStack.current.push({ type: 'move', cards: curSnapshot })
      for (const c of act.cards) await moveCard(c.id, c.x, c.y)
      showToast('已撤销位置移动')
    } else if (act.type === 'delete') {
      const restored: Card[] = []
      const idMap = new Map<number, number>()
      for (const c of act.cards) {
        const nc = await addCard({
          kind: c.kind, item_id: c.item_id, x: c.x, y: c.y, w: c.w, h: c.h,
          title: c.title, body: c.body, payload: c.payload
        })
        idMap.set(c.id, nc.id)
        restored.push(nc)
      }
      const remappedLinks = (act.links || []).map((l) => ({
        ...l,
        from_id: idMap.get(l.from_id) ?? l.from_id,
        to_id: idMap.get(l.to_id) ?? l.to_id
      }))
      for (const l of remappedLinks) {
        await addLink(l.from_id, l.to_id, l.label)
      }
      redoStack.current.push({ type: 'delete', cards: restored, links: remappedLinks })
      showToast(`已恢复 ${restored.length} 个节点`)
    }
    syncUndoCounts()
  }, [addCard, addLink, applyBoardLayout, cards, moveCard, showToast])

  const redo = useCallback(async () => {
    const act = redoStack.current.pop()
    if (!act) return
    if (act.type === 'layout') {
      try {
        await applyBoardLayout(act.boardId, act.after)
        undoStack.current.push(act)
        showToast('已重做拖放')
      } catch {
        redoStack.current.push(act)
        showToast('无法重做拖放')
      }
    } else if (act.type === 'move') {
      const curSnapshot = act.cards.map((old) => {
        const cur = cards.find((c) => c.id === old.id)
        return cur ? { ...cur } : old
      })
      undoStack.current.push({ type: 'move', cards: curSnapshot })
      for (const c of act.cards) await moveCard(c.id, c.x, c.y)
      showToast('已重做位置移动')
    } else if (act.type === 'delete') {
      undoStack.current.push({ type: 'delete', cards: act.cards, links: act.links })
      for (const c of act.cards) await deleteCard(c.id)
      showToast('已重做删除')
    }
    syncUndoCounts()
  }, [applyBoardLayout, cards, deleteCard, moveCard, showToast])

  // 全局快捷键
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement
      const typing = t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable

      if (e.key === 'Escape') {
        if (lightbox) { setLightbox(null); return }
        if (connectMenu) { setConnectMenu(null); return }
        if (zoomMenuOpen) { setZoomMenuOpen(false); return }
        return
      }
      if (typing) return

      if (e.code === 'Space' && !e.repeat) { setSpacePan(true); return }
      if (!e.metaKey && !e.ctrlKey && !e.altKey) {
        if (e.key === 'v' || e.key === 'V') { setTool('select'); return }
        if (e.key === 'h' || e.key === 'H') { setTool('pan'); return }
      }

      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'g') {
        e.preventDefault()
        if (e.shiftKey) void ungroupSelected()
        else void groupSelected()
        return
      }
      if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) void redo()
        else void undo()
        return
      }
      if (mod && e.key === '0') {
        e.preventDefault()
        rf.fitView({ padding: 0.16, duration: 240, maxZoom: 1.05 })
        return
      }
      if (mod && e.key.toLowerCase() === 'c' && selectedIds.size > 0) {
        e.preventDefault()
        clipboardRef.current = cards.filter((c) => selectedIds.has(c.id) && c.kind !== 'group')
        if (clipboardRef.current.length > 0) {
          void navigator.clipboard.writeText('__capybara_board_nodes__').catch(() => {})
          showToast(`已复制 ${clipboardRef.current.length} 个节点`)
        }
        return
      }
      if ((e.key === 'Delete' || e.key === 'Backspace') && (selectedIds.size > 0 || selectedEdgeLinkIdsRef.current.length > 0)) {
        e.preventDefault()
        const toDelNodes = Array.from(selectedIds)
        const toDelEdges = [...selectedEdgeLinkIdsRef.current]
        selectedEdgeLinkIdsRef.current = []
        void (async () => {
          for (const lid of toDelEdges) await deleteLink(lid)
          if (toDelNodes.length > 0) await deleteSelectedCards(toDelNodes)
        })()
      }
    }
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpacePan(false)
    }
    window.addEventListener('keydown', onKeyDown)
    window.addEventListener('keyup', onKeyUp)
    return () => {
      window.removeEventListener('keydown', onKeyDown)
      window.removeEventListener('keyup', onKeyUp)
    }
  }, [cards, connectMenu, deleteLink, deleteSelectedCards, groupSelected, lightbox, redo, rf, selectedIds, showToast, undo, ungroupSelected, zoomMenuOpen])

  // 统一剪贴板粘贴：精准区分「白板内复制的节点」与「外部复制的 URL / 文本」
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      const t = e.target as HTMLElement
      if (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable) return
      const text = e.clipboardData?.getData('text/plain')?.trim() || ''

      // 若系统剪贴板仍是我们写入的节点标记，则粘贴白板节点副本
      if (text === '__capybara_board_nodes__' && clipboardRef.current.length > 0) {
        e.preventDefault()
        void (async () => {
          const newIds: number[] = []
          for (const c of clipboardRef.current) {
            const p = parsePayload(c.payload)
            const nc = await addCard({
              kind: c.kind, item_id: c.item_id, x: c.x + 36, y: c.y + 36, w: c.w, h: c.h,
              title: c.title, body: c.body, payload: JSON.stringify({ ...p, parentId: null })
            })
            newIds.push(nc.id)
          }
          selectOnly(newIds)
        })()
        return
      }

      if (!text) return
      // 用户在外部复制了新内容，清除过期的画布内剪贴板缓存
      clipboardRef.current = []
      if (/^https?:\/\/\S+$/i.test(text)) {
        e.preventDefault()
        const c = getViewportCenter()
        void createLinkCardAt(text, c.x - 170, c.y - 80)
        showToast('已粘贴链接并抓取预览')
      } else {
        e.preventDefault()
        const c = getViewportCenter()
        void addCard({
          kind: 'text',
          title: '',
          body: text,
          x: Math.round(c.x - 170),
          y: Math.round(c.y - 80),
          w: 340,
          h: 168
        }).then((created) => {
          selectOnly([created.id])
          showToast('已粘贴为新笔记节点')
        })
      }
    }
    window.addEventListener('paste', onPaste)
    return () => window.removeEventListener('paste', onPaste)
  }, [addCard, createLinkCardAt, getViewportCenter, selectOnly, showToast])

  // 拖拽文件到画布直接创建一等资产节点
  const onCanvasDrop = async (e: React.DragEvent) => {
    e.preventDefault()
    const files = Array.from(e.dataTransfer.files || [])
    if (files.length === 0) return
    const pt = rf.screenToFlowPosition({ x: e.clientX, y: e.clientY })
    for (let i = 0; i < files.length; i++) {
      const f = files[i]
      const localPath = window.capybara.getPathForFile(f)
      if (!localPath) continue
      const kind: CardKind = f.type.startsWith('image/') ? 'image' : f.type.startsWith('video/') ? 'video' : 'file'
      await addCard({
        kind,
        title: f.name,
        body: '',
        x: Math.round(pt.x + i * 28),
        y: Math.round(pt.y + i * 28),
        w: 340,
        h: kind === 'file' ? 112 : 240,
        _sourcePath: localPath
      })
    }
    showToast(`已导入 ${files.length} 个资产节点`)
  }

  // 推导可见图谱与悬停关联高亮
  const { visibleCards, groupMemberCounts, visibleEdges } = useMemo(
    () => deriveVisibleGraph(cards, links),
    [cards, links]
  )

  const { relatedNodeIds, activeEdgeIds } = useMemo(() => {
    const rNodes = new Set<number>()
    const aEdges = new Set<string>()
    if (hoveredNodeId != null) {
      const sid = String(hoveredNodeId)
      for (const e of visibleEdges) {
        if (e.source === sid || e.target === sid) {
          aEdges.add(e.id)
          rNodes.add(Number(e.source))
          rNodes.add(Number(e.target))
        }
      }
    }
    if (hoveredEdgeId) {
      const found = visibleEdges.find((e) => e.id === hoveredEdgeId)
      if (found) {
        aEdges.add(found.id)
        rNodes.add(Number(found.source))
        rNodes.add(Number(found.target))
      }
    }
    return { relatedNodeIds: rNodes, activeEdgeIds: aEdges }
  }, [hoveredNodeId, hoveredEdgeId, visibleEdges])

  // 同步外部数据到 XYFlow（严格不依赖 selectedIds / localPos，彻底根治闪烁循环）
  useEffect(() => {
    const pendingSel = pendingSelectIdsRef.current
    const visibleIdSet = new Set(visibleCards.map((c) => String(c.id)))
    const applyPendingSel = Boolean(pendingSel && Array.from(pendingSel).every((id) => visibleIdSet.has(id)))
    if (applyPendingSel) pendingSelectIdsRef.current = null

    setRfNodes((prev) => {
      const prevMap = new Map(prev.map((n) => [n.id, n]))
      return visibleCards.map((card) => {
        const id = String(card.id)
        const old = prevMap.get(id)
        const isDragging = draggingIdsRef.current.has(id)
        const p = parsePayload(card.payload)
        const isGroup = card.kind === 'group'
        const collapsed = isGroup && Boolean(p.collapsed)
        const nextW = isGroup ? (collapsed ? GROUP_COLLAPSED_W : Math.max(360, card.w || 460)) : (card.w >= 260 ? card.w : 340)
        const nextH = isGroup ? (collapsed ? GROUP_COLLAPSED_H : Math.max(200, card.h || 260)) : undefined
        const nextZ = isGroup ? 0 : 10

        const sameStyle = old?.style
          && old.style.width === nextW
          && old.style.height === nextH
          && old.style.zIndex === nextZ
        const style: React.CSSProperties = sameStyle
          ? old!.style!
          : (nextH !== undefined ? { width: nextW, height: nextH, zIndex: nextZ } : { width: nextW, zIndex: nextZ })

        const pos = isDragging && old ? old.position : { x: card.x, y: card.y }
        const nextSelected = applyPendingSel ? pendingSel!.has(id) : (old?.selected ?? false)
        const nextItem = card.item_id ? itemMap[card.item_id] : undefined
        const nextRelated = relatedNodeIds.has(card.id)
        const nextMembers = isGroup ? (groupMemberCounts[card.id] ?? 0) : undefined
        const nextDrop = isGroup && dropGroupId === card.id
        const nextAutoFocus = autoFocusCardId === card.id

        if (
          old
          && old.type === card.kind
          && old.position.x === pos.x
          && old.position.y === pos.y
          && old.selected === nextSelected
          && sameStyle
          && old.data.card === card
          && old.data.item === nextItem
          && old.data.related === nextRelated
          && old.data.memberCount === nextMembers
          && old.data.isDropTarget === nextDrop
          && old.data.autoFocus === nextAutoFocus
        ) {
          return old
        }

        return {
          ...old,
          id,
          type: card.kind,
          position: pos,
          selected: nextSelected,
          style,
          data: {
            card,
            item: nextItem,
            related: nextRelated,
            memberCount: nextMembers,
            isDropTarget: nextDrop,
            autoFocus: nextAutoFocus
          }
        }
      })
    })
  }, [autoFocusCardId, dropGroupId, groupMemberCounts, itemMap, relatedNodeIds, setRfNodes, visibleCards])

  const flowEdges = useMemo<Edge<BoardEdgeData>[]>(() => {
    return visibleEdges.map((e) => ({
      id: e.id,
      source: e.source,
      target: e.target,
      type: 'scatter',
      selectable: !e.aggregate,
      data: {
        linkId: e.linkId,
        label: e.label,
        active: activeEdgeIds.has(e.id),
        aggregate: e.aggregate,
        count: e.count,
        onEditLabel: (linkId, nextLabel) => { void updateLink(linkId, nextLabel) },
        onDeleteLink: (linkId) => { void deleteLink(linkId) }
      }
    }))
  }, [activeEdgeIds, deleteLink, updateLink, visibleEdges])

  const findDropGroup = (event: MouseEvent | TouchEvent, drag: NonNullable<typeof dragStartRef.current>) => {
    if (Array.from(drag.cards.values()).some((card) => card.kind === 'group')) return undefined
    if (event.type === 'touchcancel') return undefined
    const pointer = 'changedTouches' in event ? event.changedTouches[0] : event
    if (!pointer) return undefined
    const { x, y } = rf.screenToFlowPosition({ x: pointer.clientX, y: pointer.clientY })
    // 同层分组按绘制顺序查找，重叠时优先命中上方的分组。
    return [...cards].reverse().find((card) => {
      if (card.kind !== 'group' || parsePayload(card.payload).collapsed) return false
      const { w, h } = estimateCardSize(card)
      return x >= card.x && x <= card.x + w && y >= card.y && y <= card.y + h
    })
  }

  const onNodeDragStart: OnNodeDrag = (_event, _node, draggedNodes) => {
    const ids = new Set(draggedNodes.map((node) => Number(node.id)))
    const draggedCards = new Map(cards.filter((card) => ids.has(card.id)).map((card) => [card.id, card]))
    const carriedMembers = new Map<number, Card[]>()
    for (const card of cards) {
      if (card.kind === 'group' || ids.has(card.id)) continue
      const parentId = parsePayload(card.payload).parentId
      if (parentId == null || draggedCards.get(parentId)?.kind !== 'group') continue
      const members = carriedMembers.get(parentId) ?? []
      members.push(card)
      carriedMembers.set(parentId, members)
      ids.add(card.id)
    }
    draggingIdsRef.current = new Set(Array.from(ids, String))
    dragStartRef.current = { cards: draggedCards, carriedMembers }
  }

  const getDraggedPositions = (nodes: Node[], drag: NonNullable<typeof dragStartRef.current>) => {
    const positions = new Map<number, { x: number; y: number }>()
    for (const node of nodes) {
      const id = Number(node.id)
      const origin = drag.cards.get(id)
      if (!origin) continue
      const x = Math.round(node.position.x)
      const y = Math.round(node.position.y)
      positions.set(id, { x, y })
      for (const member of drag.carriedMembers.get(id) ?? []) {
        positions.set(member.id, { x: member.x + x - origin.x, y: member.y + y - origin.y })
      }
    }
    return positions
  }

  const onNodeDrag: OnNodeDrag = (event, _node, draggedNodes) => {
    const drag = dragStartRef.current
    if (!drag) return
    if (drag.carriedMembers.size > 0) {
      const positions = getDraggedPositions(draggedNodes, drag)
      setRfNodes((prev) => prev.map((node) => {
        const position = positions.get(Number(node.id))
        return position && !drag.cards.has(Number(node.id)) ? { ...node, position } : node
      }))
    }
    setDropGroupId(findDropGroup(event, drag)?.id ?? null)
  }

  const onNodeDragStop: OnNodeDrag = async (event, _node, draggedNodes) => {
    const drag = dragStartRef.current
    dragStartRef.current = null
    draggingIdsRef.current.clear()
    setDropGroupId(null)
    if (!drag || activeBoardId == null) return

    const positions = getDraggedPositions(draggedNodes, drag)
    const byId = new Map(cards.map((card) => [card.id, card]))
    const changes = new Map<number, BoardLayoutChange>()
    for (const [id, position] of positions) {
      const card = byId.get(id)
      if (card && (card.x !== position.x || card.y !== position.y)) changes.set(id, { id, ...position })
    }
    if (changes.size === 0) return

    if (!Array.from(drag.cards.values()).some((card) => card.kind === 'group') && event.type !== 'touchcancel') {
      const target = findDropGroup(event, drag)
      const targetId = target?.id ?? null
      const incoming: Card[] = []
      for (const id of drag.cards.keys()) {
        const card = byId.get(id)
        const position = positions.get(id)
        if (!card || !position || (parsePayload(card.payload).parentId ?? null) === targetId) continue
        if (target) incoming.push(card)
        else changes.set(id, { id, ...position, parentId: null })
      }

      if (target) {
        const existing = cards
          .filter((card) => card.kind !== 'group' && parsePayload(card.payload).parentId === target.id)
          .map((card) => ({ ...card, ...(positions.get(card.id) ?? {}) }))
        const measuredHeights: Record<number, number> = {}
        for (const member of [...existing, ...incoming]) {
          const height = rf.getNode(String(member.id))?.measured?.height
          if (height && height > 0) measuredHeights[member.id] = Math.ceil(height)
        }
        const placed = arrangeGroupDrop(target, existing, incoming, measuredHeights)
        for (const { id, x, y } of placed) changes.set(id, { id, x, y, parentId: target.id })

        const bounds = growGroupToFit(target, [...existing, ...placed], measuredHeights)
        if (bounds.x !== target.x || bounds.y !== target.y || bounds.w !== target.w || bounds.h !== target.h) {
          changes.set(target.id, { id: target.id, ...bounds })
        }
      }
    }

    const after = Array.from(changes.values())
    const before = after.map(({ id, w, h, parentId }): BoardLayoutChange => {
      const card = byId.get(id)!
      return {
        id, x: card.x, y: card.y,
        w: w === undefined ? undefined : card.w,
        h: h === undefined ? undefined : card.h,
        parentId: parentId === undefined ? undefined : (parsePayload(card.payload).parentId ?? null)
      }
    })
    try {
      await applyBoardLayout(activeBoardId, after)
      if (useStore.getState().activeBoardId === activeBoardId) {
        pushUndo({ type: 'layout', boardId: activeBoardId, before, after })
      }
    } catch {
      if (useStore.getState().activeBoardId !== activeBoardId) return
      setRfNodes((prev) => prev.map((node) => {
        const card = byId.get(Number(node.id))
        return card && changes.has(card.id) ? { ...node, position: { x: card.x, y: card.y } } : node
      }))
      showToast('无法保存拖放，请重试')
    }
  }

  const onConnect = useCallback((conn: Connection) => {
    const fromId = Number(conn.source)
    const toId = Number(conn.target)
    if (!Number.isFinite(fromId) || !Number.isFinite(toId) || fromId === toId) return
    // 语义分组（含折叠态）不参与直接语义连线
    const fromCard = cards.find((c) => c.id === fromId)
    const toCard = cards.find((c) => c.id === toId)
    if (!fromCard || !toCard || fromCard.kind === 'group' || toCard.kind === 'group') return
    void addLink(fromId, toId)
  }, [addLink, cards])

  const onConnectEnd: OnConnectEnd = useCallback((ev, connectionState) => {
    if (connectionState.isValid || !connectionState.fromNode) return
    const fromCardId = Number(connectionState.fromNode.id)
    if (!Number.isFinite(fromCardId)) return
    const clientX = 'clientX' in ev ? ev.clientX : ev.changedTouches?.[0]?.clientX ?? 400
    const clientY = 'clientY' in ev ? ev.clientY : ev.changedTouches?.[0]?.clientY ?? 300
    const pt = rf.screenToFlowPosition({ x: clientX, y: clientY })
    const dir = connectionState.fromHandle?.type === 'target' ? 'target' : 'source'
    setConnectMenu({
      screenX: clientX,
      screenY: clientY,
      flowX: dir === 'source' ? pt.x : pt.x - 340,
      flowY: pt.y - 60,
      fromCardId,
      direction: dir
    })
  }, [rf])

  const locateCard = useCallback((cardId: number) => {
    const c = cards.find((x) => x.id === cardId)
    if (!c) return
    const sz = estimateCardSize(c)
    rf.setCenter(c.x + sz.w / 2, c.y + sz.h / 2, { zoom: 1, duration: 300 })
    selectOnly([cardId])
  }, [cards, rf, selectOnly])

  const actions: BoardNodeActions = {
    onUpdateCard: (id, patch) => { void updateCard(id, patch) },
    onDeleteCard: (id) => { void handleDeleteCard(id) },
    onDuplicateCard: (c) => { void handleDuplicateCard(c) },
    onOpenEditor: (id) => setEditingId(id),
    onOpenItem: openItemInReader,
    onOpenExternal: (url) => openInBrowser(url),
    onOpenFile: (file) => { void window.capybara.invoke('boards:openFile', file) },
    onZoomImage: (src) => setLightbox(src),
    onQuickAddFromHandle: (cardId, side, clientX, clientY) => {
      const card = cards.find((c) => c.id === cardId)
      if (!card) return
      const sz = estimateCardSize(card)
      setConnectMenu({
        screenX: clientX,
        screenY: clientY,
        flowX: side === 'right' ? card.x + sz.w + 90 : card.x - 420,
        flowY: card.y,
        fromCardId: cardId,
        direction: side === 'right' ? 'source' : 'target'
      })
    },
    onFetchLinkPreview: fetchLinkPreview,
    onFitGroup: (gid) => { void fitGroup(gid) },
    onToggleGroupCollapse: (gid) => { void toggleGroupCollapse(gid) },
    onUngroup: (gid) => { void ungroupById(gid) },
    onResizeGroup: (gid, x, y, w, h) => {
      void moveCard(gid, x, y)
      void updateCard(gid, { w, h })
    },
    onClearAutoFocus: () => setAutoFocusCardId(null)
  }

  const isPanActive = tool === 'pan' || spacePan
  const editingCard = editingId != null ? cards.find((c) => c.id === editingId) : null
  const firstSelectedId = selectedIds.size === 1 ? Array.from(selectedIds)[0] : null
  const canUngroup = useMemo(() => {
    for (const id of selectedIds) {
      const c = cards.find((x) => x.id === id)
      if (!c) continue
      if (c.kind === 'group' || parsePayload(c.payload).parentId != null) return true
    }
    return false
  }, [cards, selectedIds])

  return (
    <BoardActionsProvider actions={actions}>
      <section className="cb-board">
        <input ref={fileRef} type="file" style={{ display: 'none' }} onChange={(e) => void onFileSelected(e)} />

        <div
          ref={canvasWrapRef}
          className={`cb-stage ${isPanActive ? 'is-pan' : ''}`}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => void onCanvasDrop(e)}
          onClick={() => {
            if (connectMenu) setConnectMenu(null)
            if (zoomMenuOpen) setZoomMenuOpen(false)
          }}
        >
          <ReactFlow
            nodes={rfNodes}
            edges={flowEdges}
            nodeTypes={NODE_TYPES}
            edgeTypes={EDGE_TYPES}
            onNodesChange={onNodesChange}
            onNodeDragStart={onNodeDragStart}
            onNodeDrag={onNodeDrag}
            onNodeDragStop={onNodeDragStop}
            onConnect={onConnect}
            onConnectEnd={onConnectEnd}
            onNodeMouseEnter={(_e, n) => setHoveredNodeId(Number(n.id))}
            onNodeMouseLeave={() => setHoveredNodeId(null)}
            onEdgeMouseEnter={(_e, edge) => setHoveredEdgeId(edge.id)}
            onEdgeMouseLeave={() => setHoveredEdgeId(null)}
            onSelectionChange={({ nodes, edges }) => {
              const next = new Set(nodes.map((n) => Number(n.id)))
              setSelectedIds((prev) => (setsEqual(prev, next) ? prev : next))
              selectedEdgeLinkIdsRef.current = edges
                .map((e) => (e.data as BoardEdgeData | undefined)?.linkId)
                .filter((id): id is number => typeof id === 'number')
            }}
            onPaneClick={() => {
              ;(document.activeElement as HTMLElement | null)?.blur?.()
              if (connectMenu) setConnectMenu(null)
              if (zoomMenuOpen) setZoomMenuOpen(false)
            }}
            onMoveEnd={(_e, vp) => setZoomPct(Math.round(vp.zoom * 100))}
            panOnDrag={isPanActive ? true : [1, 2]}
            selectionOnDrag={!isPanActive}
            selectionMode={SelectionMode.Partial}
            panOnScroll
            zoomOnPinch
            minZoom={0.25}
            maxZoom={2.4}
            proOptions={{ hideAttribution: true }}
          >
            <Background variant={BackgroundVariant.Dots} gap={22} size={1.2} color="var(--cb-grid-dot)" />
            {showMiniMap && (
              <MiniMap
                className="cb-minimap"
                pannable
                zoomable
                nodeColor={(n) => (n.type === 'group' ? 'var(--cb-group-bg)' : 'var(--ds-surface-300)')}
              />
            )}
          </ReactFlow>

          {/* 左上角：白板标题与计数胶囊 */}
          <div className="cb-float-tl" onPointerDown={(e) => e.stopPropagation()}>
            {editingBoardName ? (
              <input
                className="cb-board-name-input"
                autoFocus
                value={boardNameDraft}
                onChange={(e) => setBoardNameDraft(e.target.value)}
                onBlur={() => {
                  setEditingBoardName(false)
                  if (activeBoardId != null && boardNameDraft.trim()) {
                    void renameBoard(activeBoardId, boardNameDraft.trim())
                  }
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur()
                  if (e.key === 'Escape') setEditingBoardName(false)
                }}
              />
            ) : (
              <button
                type="button"
                className="cb-board-title-btn"
                onClick={() => {
                  setBoardNameDraft(board?.name || '未命名白板')
                  setEditingBoardName(true)
                }}
                title="点击重命名白板"
              >
                <Icon name="board" size={14} />
                <span>{board?.name || '未命名白板'}</span>
              </button>
            )}
            <span className="cb-board-stat">
              {cards.filter((c) => c.kind !== 'group').length} 节点 · {links.length} 连线
            </span>
            <button
              type="button"
              className="cb-pill-btn"
              title="新建空白白板"
              onClick={() => void createBoard()}
            >
              <Icon name="plus" size={13} />
            </button>
          </div>

          {/* 右上角：智能排版 / 大纲 / Markdown / 删除 */}
          <div className="cb-float-tr" onPointerDown={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="cb-pill-btn"
              title="按图谱连线脉络自动分层排版"
              onClick={() => void handleSmartLayout()}
            >
              <Icon name="sparkles" size={14} />
              <span>智能排版</span>
            </button>
            <span className="cb-toolbar-sep" />
            <button
              type="button"
              className={`cb-pill-btn ${drawer === 'outline' ? 'active' : ''}`}
              title="画布大纲与节点快速定位"
              onClick={() => setDrawer((d) => (d === 'outline' ? null : 'outline'))}
            >
              <Icon name="list" size={14} />
              <span>大纲</span>
            </button>
            <button
              type="button"
              className={`cb-pill-btn ${drawer === 'markdown' ? 'active' : ''}`}
              title="将白板编译为结构化 Markdown 预览与导出"
              onClick={() => setDrawer((d) => (d === 'markdown' ? null : 'markdown'))}
            >
              <Icon name="book" size={14} />
              <span>Markdown</span>
            </button>
            <span className="cb-toolbar-sep" />
            <button
              type="button"
              className="cb-pill-btn danger"
              title="删除当前白板"
              onClick={() => {
                if (activeBoardId == null) return
                if (!window.confirm(`确定要删除「${board?.name || '当前白板'}」吗？此操作不可撤销。`)) return
                void deleteBoard(activeBoardId)
              }}
            >
              <Icon name="trash" size={14} />
            </button>
          </div>

          {/* 左下角：适应画布 / 撤销 / 重做 / 小地图 */}
          <div className="cb-float-bl" onPointerDown={(e) => e.stopPropagation()}>
            <button
              type="button"
              className="cb-icon-btn"
              title="适应全部节点 (⌘0)"
              onClick={() => rf.fitView({ padding: 0.16, duration: 240, maxZoom: 1.05 })}
            >
              <Icon name="frame" size={15} />
            </button>
            <button
              type="button"
              className="cb-icon-btn"
              disabled={undoCount === 0}
              title="撤销 (⌘Z)"
              onClick={() => void undo()}
            >
              <Icon name="undo" size={15} />
            </button>
            <button
              type="button"
              className="cb-icon-btn"
              disabled={redoCount === 0}
              title="重做 (⌘⇧Z)"
              onClick={() => void redo()}
            >
              <Icon name="refresh" size={14} />
            </button>
            <button
              type="button"
              className={`cb-icon-btn ${showMiniMap ? 'active' : ''}`}
              title="切换画布小地图"
              onClick={() => setShowMiniMap((v) => !v)}
            >
              <Icon name="maximize" size={14} />
            </button>
          </div>

          {/* 底部居中：核心创作与工具 Dock */}
          <div className="cb-float-bc" onPointerDown={(e) => e.stopPropagation()}>
            <div className="cb-dock-seg">
              <button type="button" className={!isPanActive ? 'active' : ''} title="框选与移动 (V)" onClick={() => setTool('select')}>
                选择
              </button>
              <button type="button" className={isPanActive ? 'active' : ''} title="抓手平移 (H / Space)" onClick={() => setTool('pan')}>
                抓手
              </button>
            </div>

            <span className="cb-toolbar-sep" />

            <button type="button" className="cb-dock-btn" title="新建 Markdown 笔记节点" onClick={() => void spawnCard('text')}>
              <Icon name="type" size={14} /> <span>笔记</span>
            </button>
            <button type="button" className="cb-dock-btn" title="引用资料库文章 / GitHub / X" onClick={() => void spawnCard('ref')}>
              <Icon name="ref" size={14} /> <span>引用</span>
            </button>
            <button type="button" className="cb-dock-btn" title="添加网页富预览链接" onClick={() => void spawnCard('link')}>
              <Icon name="link" size={14} /> <span>链接</span>
            </button>
            <button type="button" className="cb-dock-btn" title="导入图片资产" onClick={() => void spawnCard('image')}>
              <Icon name="image" size={14} />
            </button>
            <button type="button" className="cb-dock-btn" title="导入视频资产" onClick={() => void spawnCard('video')}>
              <Icon name="video" size={14} />
            </button>
            <button type="button" className="cb-dock-btn" title="导入本地文件资产" onClick={() => void spawnCard('file')}>
              <Icon name="file" size={14} />
            </button>

            <span className="cb-toolbar-sep" />

            <button type="button" className="cb-dock-btn" title="将选中节点打包为语义分组 (⌘G)" onClick={() => void groupSelected()}>
              <Icon name="folder" size={14} /> <span>分组</span>
            </button>
            {canUngroup && (
              <button type="button" className="cb-dock-btn" title="解散分组 / 移出分组 (⌘⇧G)" onClick={() => void ungroupSelected()}>
                <span>解散</span>
              </button>
            )}

            {selectedIds.size >= 2 && (
              <>
                <span className="cb-toolbar-sep" />
                <button type="button" className="cb-dock-btn" title="左对齐" onClick={() => void alignSelected('left')}>
                  <Icon name="alignLeft" size={14} />
                </button>
                <button type="button" className="cb-dock-btn" title="上对齐" onClick={() => void alignSelected('top')}>
                  <Icon name="alignTop" size={14} />
                </button>
                {selectedIds.size >= 3 && (
                  <>
                    <button type="button" className="cb-dock-btn" title="水平等距分布" onClick={() => void alignSelected('distH')}>
                      <Icon name="distributeH" size={14} />
                    </button>
                    <button type="button" className="cb-dock-btn" title="垂直等距分布" onClick={() => void alignSelected('distV')}>
                      <Icon name="distributeV" size={14} />
                    </button>
                  </>
                )}
              </>
            )}

            <span className="cb-toolbar-sep" />

            <div className="cb-zoom-wrap">
              <button
                type="button"
                className="cb-zoom-btn"
                onClick={(e) => { e.stopPropagation(); setZoomMenuOpen((v) => !v) }}
                title="调整画布缩放比例"
              >
                {zoomPct}%
              </button>
              {zoomMenuOpen && (
                <div className="cb-zoom-menu" onClick={(e) => e.stopPropagation()}>
                  {ZOOM_PRESETS.map((z) => (
                    <button
                      key={z}
                      type="button"
                      className={Math.abs(zoomPct - z * 100) < 4 ? 'active' : ''}
                      onClick={() => {
                        rf.zoomTo(z, { duration: 180 })
                        setZoomPct(Math.round(z * 100))
                        setZoomMenuOpen(false)
                      }}
                    >
                      {Math.round(z * 100)}%
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {cards.length === 0 && (
            <div className="cb-empty-guide">
              <p className="cb-eg-title">空白知识画布</p>
              <p className="cb-eg-sub">点击下方工具栏新建笔记、直接拖入图片/文件，或在阅读页点击「知识脑图」一键生成</p>
            </div>
          )}

          {connectMenu && (
            <div
              className="cb-connect-menu"
              style={{
                left: Math.min(window.innerWidth - 220, Math.max(12, connectMenu.screenX)),
                top: Math.min(window.innerHeight - 240, Math.max(12, connectMenu.screenY))
              }}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="cb-cm-head">
                {connectMenu.direction === 'source' ? '连接新下游节点' : '连接新上游节点'}
              </div>
              {([
                ['text', 'type', '新建笔记节点'],
                ['ref', 'ref', '引用资料库条目'],
                ['link', 'link', '添加网页链接'],
                ['image', 'image', '导入图片资产'],
                ['file', 'file', '导入本地文件']
              ] as Array<[CardKind, 'type' | 'ref' | 'link' | 'image' | 'file', string]>).map(([k, ic, label]) => (
                <button
                  key={k}
                  type="button"
                  className="cb-cm-item"
                  onClick={() => {
                    const cm = connectMenu
                    setConnectMenu(null)
                    void spawnCard(k, {
                      flowX: cm.flowX,
                      flowY: cm.flowY,
                      connect: { fromCardId: cm.fromCardId, direction: cm.direction }
                    })
                  }}
                >
                  <Icon name={ic} size={13} /> <span>{label}</span>
                </button>
              ))}
            </div>
          )}
        </div>

        <BoardRightDrawer
          mode={drawer}
          boardName={board?.name || '未命名白板'}
          cards={cards}
          links={links}
          itemMap={itemMap}
          selectedCardId={firstSelectedId}
          onClose={() => setDrawer(null)}
          onChangeMode={(m) => setDrawer(m)}
          onLocateCard={locateCard}
          onToast={showToast}
        />

        {editingCard && (
          <CardEditor
            card={editingCard}
            itemMap={itemMap}
            onClose={() => setEditingId(null)}
            onSave={(patch) => { void updateCard(editingCard.id, patch) }}
            onDelete={() => { void handleDeleteCard(editingCard.id) }}
            onOpenItem={openItemInReader}
          />
        )}

        {pickerOpen && (
          <div className="modal-mask" onClick={() => setPickerOpen(false)}>
            <div className="modal" onClick={(e) => e.stopPropagation()}>
              <div className="modal-title">引用资料库条目</div>
              <input
                className="picker-search"
                autoFocus
                placeholder="搜索标题 / 摘要 / 来源…"
                value={pickerQ}
                onChange={(e) => setPickerQ(e.target.value)}
              />
              <div className="picker-list">
                {pickerItems
                  .filter((it) => !pickerQ || (it.title + it.summary + it.source_name).toLowerCase().includes(pickerQ.toLowerCase()))
                  .slice(0, 200)
                  .map((it) => (
                    <div key={it.id} className="picker-item" onClick={() => void onPickRefItem(it)}>
                      <span className="pi-title">{it.title}</span>
                      <span className="pi-src">{it.source_name}</span>
                    </div>
                  ))}
              </div>
              <div className="modal-foot">
                <button onClick={() => setPickerOpen(false)}>取消</button>
              </div>
            </div>
          </div>
        )}

        {lightbox && (
          <div className="lightbox" onClick={() => setLightbox(null)}>
            <img src={lightbox} alt="" onClick={(e) => e.stopPropagation()} />
            <span className="lightbox-hint">点击任意处或按 Esc 关闭</span>
          </div>
        )}
      </section>
    </BoardActionsProvider>
  )
}

export function BoardView() {
  return (
    <ReactFlowProvider>
      <BoardCanvasInner />
    </ReactFlowProvider>
  )
}
