import { memo, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react'
import type { ItemRow } from '../env'

const GAP = 16
const ESTIMATED_HEIGHT = 260
const SCROLL_STEP = 128
const OVERSCAN = 400

type Density = 'auto' | '3' | '4'
type Cell = { item: ItemRow; index: number; top: number; height: number }

function columnCount(density: Density, width: number, windowWidth: number) {
  if (density === 'auto') return Math.max(1, Math.floor((width + GAP) / (310 + GAP)))
  if (windowWidth <= 560) return 1
  if (windowWidth <= 820) return 2
  if (windowWidth <= 1120) return 3
  return Number(density)
}

function firstVisible(column: Cell[], top: number) {
  let lo = 0
  let hi = column.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    const cell = column[mid]
    if (cell.top + cell.height < top) lo = mid + 1
    else hi = mid
  }
  return lo
}

const CardContent = memo(function CardContent({ item, renderCard }: {
  item: ItemRow
  renderCard: (item: ItemRow) => ReactNode
}) {
  return renderCard(item)
})

export function XCanvasMasonry({ items, density, scrollRef, renderCard }: {
  items: ItemRow[]
  density: Density
  scrollRef: RefObject<HTMLDivElement>
  renderCard: (item: ItemRow) => ReactNode
}) {
  const gridRef = useRef<HTMLDivElement>(null)
  const heightObserver = useRef<ResizeObserver | null>(null)
  const observedCells = useRef(new Set<Element>())
  const [viewport, setViewport] = useState({ width: 0, height: 0, windowWidth: 0, top: 0 })
  const [heights, setHeights] = useState<{ width: number; values: Map<number, number> }>({
    width: 0,
    values: new Map()
  })

  useLayoutEffect(() => {
    const body = scrollRef.current!
    const grid = gridRef.current!
    let gridTop = 0
    function scrollTop() {
      return Math.floor(Math.max(0, body.scrollTop - gridTop) / SCROLL_STEP) * SCROLL_STEP
    }
    const onScroll = () => {
      const top = scrollTop()
      setViewport((prev) => prev.top === top ? prev : { ...prev, top })
    }
    const measure = () => {
      gridTop = grid.offsetTop
      const width = grid.clientWidth
      const height = body.clientHeight
      const windowWidth = window.innerWidth
      const top = scrollTop()
      setViewport((prev) => prev.width === width && prev.height === height
        && prev.windowWidth === windowWidth && prev.top === top ? prev : { width, height, windowWidth, top })
    }
    const observer = new ResizeObserver(measure)
    observer.observe(body)
    measure()
    body.addEventListener('scroll', onScroll, { passive: true })
    window.addEventListener('resize', measure)
    return () => {
      observer.disconnect()
      body.removeEventListener('scroll', onScroll)
      window.removeEventListener('resize', measure)
    }
  }, [scrollRef])

  const count = columnCount(density, viewport.width, viewport.windowWidth)
  const width = Math.max(0, (viewport.width - GAP * (count - 1)) / count)
  const { columns, height } = useMemo(() => {
    const columns: Cell[][] = Array.from({ length: count }, () => [])
    const bottoms = Array<number>(count).fill(0)
    items.forEach((item, index) => {
      // Keep column assignment fixed when late-loading media changes a card's height.
      const column = index % count
      const height = (heights.width === width ? heights.values.get(item.id) : undefined) ?? ESTIMATED_HEIGHT
      columns[column].push({ item, index, top: bottoms[column], height })
      bottoms[column] += height + GAP
    })
    return { columns, height: Math.max(0, ...bottoms) - GAP }
  }, [items, count, width, heights])

  const top = viewport.top - OVERSCAN
  const bottom = viewport.top + viewport.height + SCROLL_STEP + OVERSCAN
  const visible = columns.flatMap((column, index) => {
    const cells: Array<Cell & { left: number }> = []
    for (let i = firstVisible(column, top); i < column.length && column[i].top <= bottom; i++) {
      cells.push({ ...column[i], left: index * (width + GAP) })
    }
    return cells
  }).sort((a, b) => a.index - b.index)

  useLayoutEffect(() => {
    const observer = new ResizeObserver((entries) => {
      setHeights((prev) => {
        const values = prev.width === width ? prev.values : new Map<number, number>()
        let next: Map<number, number> | undefined
        for (const entry of entries) {
          const id = Number((entry.target as HTMLElement).dataset.itemId)
          const height = entry.contentRect.height
          if (height && values.get(id) !== height) {
            next ??= new Map(values)
            next.set(id, height)
          }
        }
        return next ? { width, values: next } : prev
      })
    })
    heightObserver.current = observer
    return () => {
      observer.disconnect()
      observedCells.current.clear()
    }
  }, [width])

  useLayoutEffect(() => {
    const observer = heightObserver.current!
    const previous = observedCells.current
    const next = new Set(gridRef.current!.children)
    for (const cell of previous) {
      if (!next.has(cell)) observer.unobserve(cell)
    }
    for (const cell of next) {
      if (!previous.has(cell)) observer.observe(cell)
    }
    observedCells.current = next
  })

  return (
    <div className="x-masonry" ref={gridRef} style={{ height }}>
      {width > 0 && visible.map(({ item, top, left }) => (
        <div className="x-masonry-cell" key={item.id} data-item-id={item.id}
          style={{ width, top, left }}>
          <CardContent item={item} renderCard={renderCard} />
        </div>
      ))}
    </div>
  )
}
