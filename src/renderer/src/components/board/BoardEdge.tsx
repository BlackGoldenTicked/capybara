/**
 * Canvasight 风格语义连线（ScatterEdge）：
 * - 平滑贝塞尔曲线 + 两端圆角端帽（EdgeCap）
 * - 悬停/选中时高亮整条关联路径
 * - 双击连线或点击标签可直接编辑语义说明（如「支持」「依赖」「延伸」）
 * - 折叠分组产生的跨边界聚合边渲染为带 ×N 徽章的虚线
 */

import { useState } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps } from '@xyflow/react'

function EdgeCap({ className, side, x, y }: { className: string; side: 'left' | 'right'; x: number; y: number }) {
  const top = y - 9
  if (side === 'left') {
    const left = x - 4
    return (
      <path
        className={className}
        d={`M ${left + 4} ${top} L ${left + 4} ${top + 18} L ${left + 2} ${top + 18} Q ${left} ${top + 18} ${left} ${top + 16} L ${left} ${top + 2} Q ${left} ${top} ${left + 2} ${top} Z`}
      />
    )
  }
  const left = x
  return (
    <path
      className={className}
      d={`M ${left} ${top} L ${left + 2} ${top} Q ${left + 4} ${top} ${left + 4} ${top + 2} L ${left + 4} ${top + 16} Q ${left + 4} ${top + 18} ${left + 2} ${top + 18} L ${left} ${top + 18} Z`}
    />
  )
}

export interface BoardEdgeData extends Record<string, unknown> {
  linkId?: number
  label?: string
  active?: boolean
  aggregate?: boolean
  count?: number
  onEditLabel?: (linkId: number, nextLabel: string) => void
  onDeleteLink?: (linkId: number) => void
}

export function BoardEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  selected,
  data
}: EdgeProps) {
  const edgeData = (data || {}) as BoardEdgeData
  const isAggregate = Boolean(edgeData.aggregate)
  const isActive = Boolean(edgeData.active)
  const count = Math.max(1, edgeData.count ?? 1)
  const label = (edgeData.label || '').trim()

  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(label)

  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    curvature: 0.42
  })

  const stateClass = selected ? 'is-selected' : isActive ? 'is-active' : ''

  const commit = () => {
    setEditing(false)
    if (edgeData.linkId != null) {
      edgeData.onEditLabel?.(edgeData.linkId, draft.trim())
    }
  }

  return (
    <>
      <BaseEdge
        id={id}
        path={edgePath}
        className={`cb-edge-path ${isAggregate ? 'is-aggregate' : ''} ${stateClass}`}
        interactionWidth={22}
      />
      <EdgeCap className={`cb-edge-cap ${stateClass}`} side={String(sourcePosition).toLowerCase() === 'left' ? 'left' : 'right'} x={sourceX} y={sourceY} />
      <EdgeCap className={`cb-edge-cap ${stateClass}`} side={String(targetPosition).toLowerCase() === 'left' ? 'left' : 'right'} x={targetX} y={targetY} />

      <EdgeLabelRenderer>
        {isAggregate ? (
          count > 1 && (
            <span
              className="cb-edge-agg nodrag nopan"
              title={`包含 ${count} 条折叠组跨边界连线`}
              style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            >
              ×{count}
            </span>
          )
        ) : editing ? (
          <input
            className="cb-edge-input nodrag nopan"
            autoFocus
            value={draft}
            placeholder="关系说明…"
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commit()
              if (e.key === 'Escape') setEditing(false)
            }}
          />
        ) : (label || selected) ? (
          <div
            className={`cb-edge-label-wrap nodrag nopan ${stateClass}`}
            style={{ transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)` }}
          >
            <button
              type="button"
              className="cb-edge-label"
              title="点击编辑连线关系说明"
              onClick={(e) => {
                e.stopPropagation()
                setDraft(label)
                setEditing(true)
              }}
            >
              {label || '+ 关系'}
            </button>
            {selected && edgeData.linkId != null && (
              <button
                type="button"
                className="cb-edge-del"
                title="删除连线"
                onClick={(e) => {
                  e.stopPropagation()
                  edgeData.onDeleteLink?.(edgeData.linkId!)
                }}
              >
                ×
              </button>
            )}
          </div>
        ) : null}
      </EdgeLabelRenderer>
    </>
  )
}
