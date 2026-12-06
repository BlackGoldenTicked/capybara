export interface BoardLayoutChange {
  id: number
  x: number
  y: number
  w?: number
  h?: number
  parentId?: number | null
}
