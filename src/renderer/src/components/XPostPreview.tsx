import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { xImageKey, type XPostCapture, type XPreviewRequest } from '../../../shared/x-browser'

import { nextImage, previewKey, type PreviewCommand } from '../../../shared/x-reader-actions'
import { XNativePost } from './XNativePost'

interface Props {
  request: XPreviewRequest
  mutedAccounts: string[]
  onClose: () => void
  onMute: (handle: string, muted: boolean) => Promise<void>
  onCollect: (post: XPostCapture) => void
  onDownload: (post: XPostCapture) => Promise<void>
}

function displayImage(url: string, size: string): string {
  const address = new URL(url)
  address.searchParams.set('name', size)
  return address.href
}

export function XPostPreview({ request, mutedAccounts, onClose, onMute, onCollect, onDownload }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const closeButton = useRef<HTMLButtonElement>(null)
  const [detail, setDetail] = useState<XPostCapture>()
  const [native, setNative] = useState(request.kind === 'post')
  const [loading, setLoading] = useState(true)
  const [imageKey, setImageKey] = useState(request.kind === 'image' ? request.imageKey : '')
  const [mediaState, setMediaState] = useState<'display' | 'original' | 'failed'>('display')
  const [action, setAction] = useState<'mute' | 'block' | 'download'>()
  const [notice, setNotice] = useState('')
  const url = request.kind === 'image' ? request.post.url : request.url
  const post = detail ?? request.post
  // Keep images captured from the clicked card even if X returned a partial detail snapshot.
  const assets = new Map<string, XPostCapture['attachments'][number]>()
  for (const asset of [...(request.post?.attachments ?? []), ...(detail?.attachments ?? [])]) {
    const key = asset.kind === 'image' ? xImageKey(asset.url) : asset.url
    if (!assets.has(key)) assets.set(key, asset)
  }
  const images = [...assets.values()].filter((asset) => asset.kind === 'image')
  const videos = [...assets.values()].filter((asset) =>
    asset.kind === 'video' && URL.parse(asset.url)?.pathname.endsWith('.mp4'))
  const index = images.findIndex((asset) => xImageKey(asset.url) === imageKey)
  const selected = images[index]
  const galleryOpen = !!selected
  const imageUrl = selected ? displayImage(selected.url, mediaState === 'original' ? 'orig' : 'large') : ''
  const previous = images[index - 1]?.url
  const next = images[index + 1]?.url
  const muted = !!post?.handle && mutedAccounts.includes(post.handle)

  useLayoutEffect(() => {
    const element = dialog.current
    element?.showModal()
    return () => { element?.close() }
  }, [])

  useLayoutEffect(() => {
    closeButton.current?.focus({ preventScroll: true })
  }, [galleryOpen, native])

  function navigate(command: PreviewCommand) {
    // Functional updates preserve fast consecutive inputs between React commits.
    setImageKey(current => {
      const from = images.findIndex(asset => xImageKey(asset.url) === current)
      const to = nextImage(from, images.length, command)
      return to < 0 ? current : xImageKey(images[to].url)
    })
    setMediaState('display')
    setNotice('')
  }

  useLayoutEffect(() => {
    const move = (event: KeyboardEvent) => {
      const topmost = [...document.querySelectorAll('dialog:modal')].at(-1) === dialog.current
      const command = previewKey(event, topmost, galleryOpen)
      if (!command) {
        if (topmost && event.key === 'Escape') event.preventDefault()
        return
      }
      event.preventDefault()
      event.stopPropagation()
      if (command === 'Escape') onClose()
      else if (command === 'collect' || command === 'download') {
        if (!singleAsset || action) return
        if (command === 'collect') onCollect(singleAsset)
        else void perform('download', () => onDownload(singleAsset))
      } else navigate(command)
    }
    window.addEventListener('keydown', move, true)
    return () => window.removeEventListener('keydown', move, true)
  })

  const directGallery = request.kind === 'image' && galleryOpen
  useEffect(() => {
    // The image request already contains the gallery. Only quick preview needs a detail page.
    if (native || directGallery) return
    setLoading(true)
    const token = crypto.randomUUID()
    let mounted = true
    void window.capybara.invoke('x-browser:previewPost', url, token)
      .then((fullPost) => { if (mounted && fullPost && (!request.post || (fullPost as XPostCapture).id === request.post.id)) setDetail(fullPost as XPostCapture) })
      .catch(() => {})
      .finally(() => { if (mounted) setLoading(false) })
    return () => {
      mounted = false
      void window.capybara.invoke('x-browser:closePreview', token).catch(() => {})
    }
  }, [native, url, directGallery])

  useEffect(() => {
    if (!imageUrl) return
    const adjacent = [previous, next].flatMap((url) => {
      if (!url) return []
      const image = new Image()
      image.decoding = 'async'
      image.fetchPriority = 'low'
      image.src = displayImage(url, 'large')
      return [image]
    })
    return () => {
      for (const image of adjacent) image.removeAttribute('src')
    }
  }, [imageUrl, next, previous])

  function select(url: string) {
    setMediaState('display')
    setImageKey(xImageKey(url))
    setNotice('')
  }

  async function perform(kind: NonNullable<typeof action>, operation: () => Promise<void>) {
    if (action) return
    setAction(kind)
    setNotice('')
    try {
      await operation()
      if (kind === 'download') setNotice('第 ' + (index + 1) + ' 张图片已下载')
    } catch (error) {
      setNotice(error instanceof Error
        ? error.message.replace(/^Error invoking remote method '[^']+': Error: /, '')
        : '操作失败，请重试')
    } finally {
      setAction(undefined)
    }
  }

  const singleAsset = selected && post ? { ...post, attachments: [selected], unavailableVideos: 0, assetOnly: true } : null

  return (
    <dialog
      ref={dialog}
      className={selected ? 'x-post-preview x-photo-preview' : native ? 'x-post-preview x-native-post' : 'x-post-preview'}
      aria-label={selected ? 'X 图片预览' : 'X 原帖预览'}
      onCancel={(event) => { event.preventDefault(); onClose() }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const rect = event.currentTarget.getBoundingClientRect()
        if (event.clientX < rect.left || event.clientX >= rect.right || event.clientY < rect.top || event.clientY >= rect.bottom ||
            selected) onClose()
      }}

    >
      {native ? (
        <div className="x-native-post-layout">
          <header>
            <h2>原帖与回复</h2>
            <button type="button" className="xhub-btn" onClick={() => setNative(false)}>快速预览</button>
            <button type="button" className="xhub-btn" autoFocus ref={closeButton} onClick={onClose}>关闭</button>
          </header>
          <XNativePost url={url} onEscape={onClose} />
        </div>
      ) : selected && singleAsset ? (
        <div className="x-photo-layout">
          <header>
            <button type="button" className="xhub-btn" onClick={() => { setImageKey(''); setNotice(''); setNative(true) }}>查看原帖</button>
            <span className="x-photo-count" aria-live="polite">{index + 1} / {images.length}</span>
            <button type="button" className="xhub-btn" autoFocus ref={closeButton} onClick={onClose}>关闭</button>
          </header>
          <div className="x-photo-stage" onClick={(event) => { if (event.target === event.currentTarget || event.target instanceof HTMLImageElement) onClose() }}>
            {mediaState === 'failed'
              ? <p role="status">这张图片暂时无法加载</p>
              : <img key={imageUrl} src={imageUrl} draggable={false} alt={`帖子图片 ${index + 1}`} decoding="async"
                  onError={() => setMediaState((state) => state === 'display' ? 'original' : 'failed')} />}
            {images.length > 1 && <>
              <button type="button" className="x-photo-prev" aria-label="上一张" disabled={!previous}
                onClick={() => { if (previous) navigate('ArrowLeft') }}>‹</button>
              <button type="button" className="x-photo-next" aria-label="下一张" disabled={!next}
                onClick={() => { if (next) navigate('ArrowRight') }}>›</button>
            </>}
          </div>
          <footer>
            {notice && <span role="status">{notice}</span>}
            <button type="button" className="xhub-btn" title="下载当前图片 (⌥⇧D)" disabled={!!action} onClick={() => void perform('download', () => onDownload(singleAsset))}>
              {action === 'download' ? '正在下载…' : '下载图片'}
            </button>
            <button type="button" className="xhub-btn primary" title="收集当前图片 (⌥⇧B)" onClick={() => onCollect(singleAsset)}>添加到白板</button>
          </footer>
        </div>
      ) : (
        <div className="x-post-preview-body">
          <header>
            <h2>{post?.handle ? `@${post.handle}` : 'X 原帖'}</h2>
            <button type="button" className="xhub-btn" autoFocus ref={closeButton} onClick={onClose}>关闭</button>
          </header>
          {loading && <p className="x-post-preview-status" role="status">正在读取原帖…</p>}
          {!loading && !detail && <p className="x-post-preview-status" role="status">
            {post ? '未能加载完整原帖，正在显示时间线中的内容。' : '未能加载原帖，帖子可能已删除或当前账号无法访问。'}
          </p>}
          {post?.publishedAt && <time dateTime={post.publishedAt}>{new Date(post.publishedAt).toLocaleString('zh-CN')}</time>}
          {post?.text && <p className="x-post-preview-text">{post.text}</p>}
          {images.length > 0 && <div className="x-post-preview-images">
            {images.map((asset, position) => (
              <button key={asset.url} type="button" aria-label={`预览第 ${position + 1} 张图片`} onClick={() => select(asset.url)}>
                <img src={displayImage(asset.url, 'small')} alt="" decoding="async" loading="lazy" />
              </button>
            ))}
          </div>}
          {videos.map(({ url }) => <video key={url} className="x-post-preview-video" src={url} controls preload="none" playsInline />)}
          {notice && <p className="x-post-preview-status" role="status">{notice}</p>}
          <footer>
            <button type="button" className="xhub-btn" disabled={!!action}
              onClick={() => setNative(true)}>查看原帖</button>
            {post?.handle && <>
              <button type="button" className="xhub-btn" disabled={!!action}
                onClick={() => void perform('mute', () => onMute(post.handle, !muted))}>{muted ? '取消本地屏蔽' : '在 Capybara 屏蔽'}</button>
              <button type="button" className="xhub-btn" disabled={!!action}
                onClick={() => void perform('block', async () => { await window.capybara.invoke('x-browser:blockPostAuthor', post.url) })}>
                {action === 'block' ? '正在打开 X 确认…' : '在 X 上拉黑'}
              </button>
            </>}
            {post && <button type="button" className="xhub-btn primary" onClick={() => onCollect(post)}>收集帖子</button>}
          </footer>
        </div>
      )}
    </dialog>
  )
}
