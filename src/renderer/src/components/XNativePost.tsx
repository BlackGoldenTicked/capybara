import { useLayoutEffect, useRef, useState } from 'react'

export function XNativePost({ url, onEscape }: { url: string; onEscape: () => void }) {
  const frame = useRef<HTMLDivElement>(null)
  const escape = useRef(onEscape)
  escape.current = onEscape
  const [failed, setFailed] = useState(false)

  useLayoutEffect(() => {
    const element = frame.current
    if (!element) return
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
        .then((shown) => setFailed(!shown)).catch(() => setFailed(true))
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
  }, [url])

  return <div className="x-native-post-frame" ref={frame}>
    <p role="status">{failed ? '无法加载 X 原帖，请返回快速预览。' : '正在打开 X 原帖…'}</p>
  </div>
}
