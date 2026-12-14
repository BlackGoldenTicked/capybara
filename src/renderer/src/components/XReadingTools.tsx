import { useDeferredValue, useEffect, useRef, useState } from 'react'
import type { XCollectionResult, XPostCapture, XReadingHistoryEntry } from '../../../shared/x-browser'
import type { Board } from '../env'
import { useStore } from '../store'

const LAST_BOARD_KEY = 'capybara_x_collection_board'

export function XCollectionDialog({ post, onClose, onFinish }: {
  post: XPostCapture
  onClose: () => void
  onFinish: (result: XCollectionResult, opened: boolean) => void
}) {
  const boards = useStore((state) => state.boards)
  const loadBoards = useStore((state) => state.loadBoards)
  const openBoard = useStore((state) => state.openBoard)
  const dialog = useRef<HTMLDialogElement>(null)
  const dismissed = useRef(false)
  const [boardId, setBoardId] = useState(() => Number(localStorage.getItem(LAST_BOARD_KEY)) || 0)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const selectedBoard = boards.find((board) => board.id === boardId) || boards[0]

  useEffect(() => {
    const element = dialog.current
    if (element && !element.open) element.showModal()
    void loadBoards().catch(() => setError('读取白板失败'))
  }, [loadBoards])

  function dismiss() {
    dismissed.current = true
    dialog.current?.close()
    onClose()
  }

  async function collect(destination: 'board' | 'local', open: boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const board = destination === 'board'
        ? selectedBoard ?? await window.capybara.invoke('boards:create', 'X 收集') as Board
        : undefined
      const result = await window.capybara.invoke('x-browser:collectPost', post, destination, board?.id) as XCollectionResult
      if (board) {
        localStorage.setItem(LAST_BOARD_KEY, String(board.id))
        void loadBoards().catch(() => {})
      }
      const shouldOpen = open && !dismissed.current
      if (board && shouldOpen) {
        try {
          await openBoard(board.id, result.cardId)
        } catch {
          onFinish(result, false)
          return
        }
      }
      onFinish(result, shouldOpen)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message.replace(/^Error invoking remote method '[^']+': Error: /, '') : '保存失败，请重试')
    } finally {
      setBusy(false)
    }
  }

  return (
    <dialog className="x-collect-dialog" ref={dialog} aria-labelledby="x-collect-title"
      onCancel={(event) => { event.preventDefault(); dismiss() }}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          dismiss()
        }
      }}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return
        const bounds = event.currentTarget.getBoundingClientRect()
        if (event.clientX < bounds.left || event.clientX > bounds.right ||
            event.clientY < bounds.top || event.clientY > bounds.bottom) dismiss()
      }}>

      <div className="x-collect-content">
        <header>
          <h2 id="x-collect-title">{post.assetOnly ? '收集所选素材' : '收集 X 帖子'}</h2>
          <button type="button" className="xhub-btn" autoFocus onClick={dismiss}>{busy ? '关闭' : '取消'}</button>
        </header>
        <p className="x-collect-preview">{post.handle ? `@${post.handle} · ` : ''}{post.text || post.url}</p>
        <label>
          <span>目标白板</span>
          <select value={selectedBoard?.id ?? ''} disabled={busy || !boards.length}
            onChange={(event) => setBoardId(Number(event.target.value))}>
            {boards.length === 0 && <option value="">保存时创建「X 收集」</option>}
            {boards.map((board) => <option key={board.id} value={board.id}>{board.name}</option>)}
          </select>
        </label>
        {error && <p role="alert">{error}</p>}
        {busy && <p role="status">正在保存… 关闭后会继续保存</p>}
        <footer>
          <button type="button" className="xhub-btn" disabled={busy} onClick={() => void collect('local', false)}>保存到本地</button>
          <button type="button" className="xhub-btn" disabled={busy} onClick={() => void collect('board', false)}>仅收集</button>
          <button type="button" className="xhub-btn primary" disabled={busy} onClick={() => void collect('board', true)}>收集并打开白板</button>
        </footer>
      </div>
    </dialog>
  )
}

export function XReadingHistoryView({ onOpen }: { onOpen: (url: string) => void }) {
  const [query, setQuery] = useState('')
  const term = useDeferredValue(query)
  const [posts, setPosts] = useState<XReadingHistoryEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  const [confirm, setConfirm] = useState(false)
  const request = useRef(0)

  useEffect(() => {
    const version = ++request.current
    setLoading(true)
    void (window.capybara.invoke('x-browser:history', term) as Promise<XReadingHistoryEntry[]>)
      .then((rows) => { if (version === request.current) setPosts(rows) })
      .catch(() => { if (version === request.current) setNotice('读取浏览记录失败') })
      .finally(() => { if (version === request.current) setLoading(false) })
    return () => { request.current++ }
  }, [term])

  async function clear() {
    if (!confirm) {
      setConfirm(true)
      return
    }
    try {
      request.current++
      await window.capybara.invoke('x-browser:clearHistory')
      setPosts([])
      setConfirm(false)
      setLoading(false)
    } catch {
      setLoading(false)
      setNotice('清空浏览记录失败')
    }
  }

  return (
    <section className="x-history">
      <div className="x-history-bar">
        <input type="search" aria-label="搜索浏览记录" placeholder="搜索作者、@账号或正文"
          value={query} onChange={(event) => setQuery(event.target.value)} />
        {posts.length > 0 && <button type="button" className="xhub-btn" onClick={() => void clear()}>
          {confirm ? '确认清空记录' : '清空记录'}
        </button>}
      </div>
      {notice && <p role="status">{notice}</p>}
      {loading && <p role="status">正在读取浏览记录…</p>}
      {!loading && posts.length === 0 && <p>{term ? '没有匹配的帖子' : '暂无浏览记录'}</p>}
      <ul>
        {posts.map((post) => (
          <li key={post.id}>
            <button type="button" className="x-history-row" onClick={() => onOpen(post.url)}>
              <span><strong>{post.handle ? `@${post.handle}` : 'X 帖子'}</strong><time>{new Date(post.seenAt).toLocaleString('zh-CN')}</time></span>
              <span>{post.text || post.url}</span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  )
}
