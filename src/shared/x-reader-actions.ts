import type { TimelineEntry, TimelineMedia, TimelinePost } from './x-timeline'
import type { XAttachment } from './x-browser'

export type ReaderTarget = { key: string; postId: string; media?: string }

// Never fall back from a removed quote or stale thumbnail to its containing tweet.
export function resolveTarget(entry: TimelineEntry, target: ReaderTarget) {
  if (target.key !== entry.key) return
  const post = [entry.post, entry.post.quoted].find(p => p && p.id === target.postId)
  if (!post) return
  if (target.media === undefined) return { post, media: undefined }
  if (!target.media) return
  const matches = post.media.filter(asset => asset.key === target.media)
  if (matches.length === 1) return { post, media: matches[0] }
}

export function attachmentSelection(post: TimelinePost, media: TimelineMedia | undefined, action: string) {
  if (action === 'image' && media?.kind !== 'image') return
  const single = !!media && (action === 'collect' || action === 'download')
  return {
    attachments: single ? [media] : post.media,
    assetOnly: single,
    unavailableVideos: single ? 0 : post.unavailableVideos
  }
}

export type PreviewCommand = 'collect' | 'download' | 'Escape' | 'ArrowLeft' | 'ArrowRight' | 'PageUp' | 'PageDown' | 'Home' | 'End'
export function previewKey(event: Pick<KeyboardEvent, 'code' | 'key' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing' | 'repeat'>,
  topmost: boolean, gallery: boolean): PreviewCommand | undefined {
  if (!topmost || event.isComposing || event.metaKey || event.ctrlKey) return
  if (gallery && event.altKey && event.shiftKey && !event.repeat) {
    if (event.code === 'KeyB') return 'collect'
    if (event.code === 'KeyD') return 'download'
  }
  if (event.altKey || event.shiftKey) return
  if (event.key === 'Escape') return event.repeat ? undefined : 'Escape'
  if (!gallery) return
  switch (event.key) {
    case 'ArrowLeft': case 'ArrowRight': case 'PageUp': case 'PageDown': case 'Home': case 'End': return event.key
  }
}

export function nextImage(index: number, length: number, command: PreviewCommand) {
  if (index < 0 || index >= length) return -1
  switch (command) {
    case 'Home': return 0
    case 'End': return length - 1
    case 'PageUp': case 'ArrowLeft': return Math.max(0, index - 1)
    case 'PageDown': case 'ArrowRight': return Math.min(length - 1, index + 1)
    default: return index
  }
}

export function assetDisposition(asset: XAttachment, destination: 'local' | 'board', exists: boolean, downloaded: boolean) {
  if (destination === 'board' && exists) return 'reuse'
  if (destination === 'board' && asset.kind === 'audioLink') return 'link'
  return downloaded ? 'file' : 'failed'
}
