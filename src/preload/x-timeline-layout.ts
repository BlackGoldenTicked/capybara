export interface Placement {
  index: number
  column: number
  top: number
  bottom: number
}

export const cardGap = 12

// Fill each lane from the newest card. Appending history leaves existing positions unchanged.
export function placeCards(heights: number[], columns: number) {
  const positions: Placement[] = []
  const lanes: Placement[][] = Array.from({ length: columns }, () => [])
  const nextTop = lanes.map(() => 0)
  for (const [index, height] of heights.entries()) {
    const column = columns === 2 && nextTop[1] < nextTop[0] ? 1 : 0
    const top = nextTop[column]
    const card = { index, column, top, bottom: top + height }
    positions.push(card)
    lanes[column].push(card)
    nextTop[column] = card.bottom + cardGap
  }
  return { positions, lanes, height: Math.max(0, Math.max(...nextTop) - cardGap) }
}

export function visibleCards(lanes: Placement[][], start: number, end: number) {
  const indices: number[] = []
  for (const lane of lanes) {
    let low = 0
    let high = lane.length
    while (low < high) {
      const mid = (low + high) >>> 1
      if (lane[mid].bottom < start) low = mid + 1
      else high = mid
    }
    for (let i = low; i < lane.length && lane[i].top <= end; i++) indices.push(lane[i].index)
  }
  return indices.sort((a, b) => a - b)
}
