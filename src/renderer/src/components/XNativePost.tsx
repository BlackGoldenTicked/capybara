import { useLayoutEffect, useRef, useState } from 'react'

export function XNativePost({ url, onEscape }: { url: string; onEscape: () => void }) {
  const frame = useRef<HTMLDivElement>(null)
  const escape = useRef(onEscape)
  escape.current = onEscape
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => {
    const element = frame.current
    if (!element) return
    if (failed) return
    const token = crypto.randomUUID()
    const off = window.capybara.onXOriginalEvent((id, didFail) => {
      if (id !== token) return
      if (didFail) setFailed(true)
      else escape.current()
    })
    const sync = () => {
      const rect = element.getBoundingClientRect()
      const bounds = {
        x: Math.round(rect.left), y: Math.round(rect.top),
        width: Math.round(rect.width), height: Math.round(rect.height)
      }
      if (bounds.width <= 0 || bounds.height <= 0) return
      void window.capybara.invoke('x-browser:showOriginal', url, token, bounds)
        .then((shown) => { if (!shown) setFailed(true) }).catch(() => setFailed(true))
    }
    const observer = new ResizeObserver(sync)
    observer.observe(element)
    window.addEventListener('resize', sync)
    sync()
    return () => {
      off()
      observer.disconnect()
      window.removeEventListener('resize', sync)
      void window.capybara.invoke('x-browser:closeOriginal', token).catch(() => {})
    }
  }, [url, failed])

  return <div className="x-native-post-frame" ref={frame}>
    <p role="status">{failed ? '原帖暂时无法加载，可以重试或切换到快速预览。' : '正在打开 X 原帖…'}</p>
    {failed && <button type="button" className="xhub-btn" onClick={() => setFailed(false)}>重新加载</button>}
  </div>
}
