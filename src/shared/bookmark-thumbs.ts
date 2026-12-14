export interface ThumbStatus {
  checking: boolean
  verification: string[]
  pending: number
  deferred: number
  current: string | null
  paused: boolean
  offline: boolean
}
