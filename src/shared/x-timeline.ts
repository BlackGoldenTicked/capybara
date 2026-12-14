import type { ReaderTarget } from './x-reader-actions'
import type { XAttachment, XBrowserConfig, XThemeVars, XTimelineTab } from './x-browser'

export interface TimelineMedia extends XAttachment {
  key: string
  preview?: string
  alt?: string
  width?: number
  height?: number
}

export interface TimelinePost {
  id: string
  url: string
  handle: string
  name: string
  avatar?: string
  publishedAt: string
  text: string
  incomplete: boolean
  media: TimelineMedia[]
  unavailableVideos: number
  quoted?: TimelinePost
  link?: { label: string; url: string }
  poll?: string[]
  replyTo?: string
  views?: number
  likes?: number
  reposts?: number
  replies?: number
  bookmarks?: number
}

export interface TimelineEntry {
  key: string
  group: string
  post: TimelinePost
  repostedBy?: string
  promoted: boolean
}

export interface TimelinePage {
  sequence?: number
  end?: boolean
  tab: XTimelineTab
  input?: string
  older?: string
  newer?: string
  entries: TimelineEntry[]
}

export interface TimelinePosition {
  key: string
  y: number
  character?: number
}

export interface TimelineSnapshot {
  resume?: TimelinePosition
  tab: XTimelineTab
  generation: number
  revision: number
  entries: TimelineEntry[]
  pending: number
  hint: string
  status: 'idle' | 'loading' | 'error' | 'end'
  message: string
  refreshing: boolean
  refreshMessage: string
  retryAt?: number
  jump?: string
  jumpIfAtTop?: boolean
  gap?: string
}

export type TimelinePublication = Omit<TimelineSnapshot, 'entries'> & (
  | { kind: 'snapshot'; entries: TimelineEntry[] }
  | { kind: 'patch'; base: number; prepend: TimelineEntry[]; append: TimelineEntry[]; update: TimelineEntry[] }
)

export interface TimelinePreferences {
  config: XBrowserConfig
  theme: XThemeVars | null
}

export type TimelineReaderAction =
  | { kind: 'older' | 'snapshot' | 'native' | 'resumed' }
  | { kind: 'refresh'; automatic?: boolean; checkLatest?: boolean; position?: TimelinePosition }
  | { kind: 'hint'; available: boolean; count?: number }
  | { kind: 'columns'; columns: 1 | 2 }
  | { kind: 'history'; keys: string[] }
  | ({ kind: 'open' | 'hide' | 'mute' | 'block' | 'collect' | 'download' | 'image' } & ReaderTarget)
