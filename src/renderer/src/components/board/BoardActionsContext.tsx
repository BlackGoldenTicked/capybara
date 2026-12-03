/**
 * 稳定的白板节点动作上下文（Ref-backed，参考 Canvasight CanvasActionsContext）：
 * - 避免在每个 Node 的 data 中塞入不稳定的回调对象导致每次状态变化都触发全画布重渲染与闪烁；
 * - 所有节点组件只需调用 useBoardActions() 即可获得引用永远稳定的回调方法。
 */

import { createContext, useContext, useMemo, useRef, type ReactNode } from 'react'
import type { Card } from '../../env'

export interface BoardNodeActions {
  onUpdateCard: (id: number, patch: Partial<Card>) => void
  onDeleteCard: (id: number) => void
  onDuplicateCard: (card: Card) => void
  onOpenEditor: (id: number) => void
  onOpenItem: (itemId: number) => void
  onOpenExternal: (url: string) => void
  onOpenFile: (file: string) => void
  onZoomImage: (src: string) => void
  onQuickAddFromHandle: (cardId: number, side: 'left' | 'right', clientX: number, clientY: number) => void
  onFetchLinkPreview: (cardId: number, url: string) => Promise<void>
  onFitGroup: (groupId: number) => void
  onToggleGroupCollapse: (groupId: number) => void
  onUngroup: (groupId: number) => void
  onResizeGroup: (groupId: number, x: number, y: number, w: number, h: number) => void
  onClearAutoFocus: () => void
}

const BoardActionsContext = createContext<BoardNodeActions | null>(null)

export function BoardActionsProvider({ actions, children }: { actions: BoardNodeActions; children: ReactNode }) {
  const ref = useRef<BoardNodeActions>(actions)
  ref.current = actions

  // 稳定代理对象：引用在整个白板生命周期内永不改变
  const stable = useMemo<BoardNodeActions>(() => ({
    onUpdateCard: (id, patch) => ref.current.onUpdateCard(id, patch),
    onDeleteCard: (id) => ref.current.onDeleteCard(id),
    onDuplicateCard: (card) => ref.current.onDuplicateCard(card),
    onOpenEditor: (id) => ref.current.onOpenEditor(id),
    onOpenItem: (itemId) => ref.current.onOpenItem(itemId),
    onOpenExternal: (url) => ref.current.onOpenExternal(url),
    onOpenFile: (file) => ref.current.onOpenFile(file),
    onZoomImage: (src) => ref.current.onZoomImage(src),
    onQuickAddFromHandle: (cardId, side, x, y) => ref.current.onQuickAddFromHandle(cardId, side, x, y),
    onFetchLinkPreview: (cardId, url) => ref.current.onFetchLinkPreview(cardId, url),
    onFitGroup: (gid) => ref.current.onFitGroup(gid),
    onToggleGroupCollapse: (gid) => ref.current.onToggleGroupCollapse(gid),
    onUngroup: (gid) => ref.current.onUngroup(gid),
    onResizeGroup: (gid, x, y, w, h) => ref.current.onResizeGroup(gid, x, y, w, h),
    onClearAutoFocus: () => ref.current.onClearAutoFocus()
  }), [])

  return <BoardActionsContext.Provider value={stable}>{children}</BoardActionsContext.Provider>
}

export function useBoardActions(): BoardNodeActions {
  const ctx = useContext(BoardActionsContext)
  if (!ctx) throw new Error('useBoardActions must be used inside BoardActionsProvider')
  return ctx
}
