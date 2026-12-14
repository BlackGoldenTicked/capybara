export interface ThumbStatus {
  pending: number
  deferred: number
  current: string | null
  paused: boolean
  offline: boolean
}
