import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { useStore } from '../../store'
import type { BrowserProfileInfo } from '../../env'
import type { Folder, Website } from '../../lib/bookmark-library'
import { Icon } from '../icons'

export const invoke = window.capybara.invoke
export type Action =
  | { type: 'add' | 'new' | 'rename' | 'removeFolder'; folder: Folder }
  | { type: 'move' | 'delete' | 'collect'; sites: Website[] }
  | { type: 'import' | 'clear' }
const headings = {
  add: '添加网站', new: '新建文件夹', rename: '重命名文件夹', removeFolder: '删除文件夹',
  move: '移动网站', delete: '删除网站', collect: '收集到白板', import: '导入网站', clear: '清空最近打开'
}

export function Menu({ x, y, close, children }: { x: number; y: number; close: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  useLayoutEffect(() => {
    const menu = ref.current!
    menu.showModal()
    menu.style.left = Math.max(8, Math.min(x, innerWidth - menu.offsetWidth - 10)) + 'px'
    menu.style.top = Math.max(8, Math.min(y, innerHeight - menu.offsetHeight - 10)) + 'px'
    return () => menu.close()
  }, [x, y])
  return <dialog ref={ref} className="web-menu" aria-label="更多操作" onCancel={close}
    onClick={e => { if (e.target === ref.current || (e.target as Element).closest('button')) close() }}
    onKeyDown={e => {
      if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return
      e.preventDefault()
      const buttons = [...e.currentTarget.querySelectorAll('button:not(:disabled)')] as HTMLButtonElement[]
      buttons.at((buttons.indexOf(document.activeElement as HTMLButtonElement) + (e.key === 'ArrowUp' ? -1 : 1)) % buttons.length)?.focus()
    }}>{children}</dialog>
}

export function WebsiteDialog({ action, folders, close, onSaved }: {
  action: Action; folders: Map<number, Folder>; close: () => void
  onSaved: (result: { target?: number; undo?: string; board?: number; first?: number; folder?: number }) => void
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const { boards, loadBoards, loadBookmarkTree, importBookmarks, importBrowserBookmarks, showToast } = useStore()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [profiles, setProfiles] = useState<BrowserProfileInfo[]>()
  const [browserId, setBrowserId] = useState('')
  const browsers = new Map(profiles?.map(p => [p.browserId, p.browserName]))
  const selectedBrowser = browserId || profiles?.[0]?.browserId
  const available = profiles?.filter(p => p.browserId === selectedBrowser)
  const [board, setBoard] = useState(() => {
    const last = Number(localStorage.getItem('websites:last-board'))
    return boards.find(b => b.id === last)?.id || boards[0]?.id || 0
  })
  const { type } = action
  const folder = 'folder' in action ? action.folder : undefined
  const sites = 'sites' in action ? action.sites : []
  useLayoutEffect(() => {
    const el = ref.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    if (type === 'import') void invoke('bookmarks:detectBrowsers').then(list => setProfiles(list as BrowserProfileInfo[]))
      .catch(() => { setError('无法扫描浏览器，可改用 HTML 导入'); setProfiles([]) })
  }, [type])

  async function submit(form: FormData, mode: string) {
    if (busy) return
    setBusy(true)
    setError('')
    const text = (key: string) => String(form.get(key) ?? '').trim()
    const title = text('title')
    const ids = sites.map(s => s.id)
    const result: Parameters<typeof onSaved>[0] = {}
    try {
      if (type === 'add') {
        const url = text('url')
        const saved = await invoke('bookmarks:add', Number(text('folder')), title, /^[a-z]+:\/\//i.test(url) ? url : 'https://' + url) as { id: number; added: boolean }
        result.target = saved.id
        showToast(saved.added ? '已添加网站' : '该网址已收藏，已定位到原条目')
      } else if (type === 'import') {
        const imported = mode === 'html' ? await importBookmarks() : await importBrowserBookmarks({ profileId: text('profile'), groupByProfile: form.has('group') })
        if (!imported.total) {
          if (!('canceled' in imported && imported.canceled)) setError('未找到可导入的 HTTP 或 HTTPS 网站')
          return
        }
        result.folder = 0
      } else if (type === 'new' || type === 'rename') {
        if (!title) throw new Error('请输入文件夹名称')
        if (type === 'new') {
          const created = await invoke('bookmarks:createFolder', folder!.folder.id, title) as { id: number }
          result.folder = created.id
        } else await invoke('bookmarks:renameFolder', folder!.folder.id, title)
      } else if (type === 'removeFolder') {
        await invoke('bookmarks:deleteFolder', folder!.folder.id, form.has('keep'))
        result.folder = folder!.folder.parent_id
      } else if (type === 'collect') {
        const saved = await invoke('bookmarks:collect', ids, board, title) as { boardId: number; first: number; added: number }
        localStorage.setItem('websites:last-board', String(saved.boardId))
        await loadBoards()
        showToast(saved.added ? `已收集 ${saved.added} 条` + (ids.length > saved.added ? `，已有 ${ids.length - saved.added} 条` : '') : '白板中已有这些链接')
        if (mode === 'go') { result.board = saved.boardId; result.first = saved.first }
      } else if (type === 'clear') {
        await invoke('bookmarks:clearRecent')
      } else {
        result.undo = await invoke('bookmarks:edit', ids, type, Number(text('folder'))) as string | undefined
        if (type === 'move') showToast(`已移动 ${ids.length} 个网站`)
      }
      if (type !== 'collect' && type !== 'import') await loadBookmarkTree()
      onSaved(result)
    } catch (e) {
      const message = (e as Error).message
      setError(message.includes('UNIQUE constraint') ? '该位置已有同名文件夹' : message.split('Error: ').pop() || '操作失败，请重试')
    } finally { setBusy(false) }
  }

  const destructive = ['delete', 'removeFolder', 'clear'].includes(type)
  return <dialog ref={ref} className="web-dialog" aria-label={headings[type]} onCancel={e => busy ? e.preventDefault() : close()}
    onClick={e => { if (!busy && e.target === ref.current) close() }}>
    <form onSubmit={e => {
      e.preventDefault()
      void submit(new FormData(e.currentTarget), ((e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement)?.value)
    }}>
      <header><h2>{headings[type]}</h2><button type="button" aria-label="关闭" disabled={busy} onClick={close}><Icon name="close" /></button></header>
      {sites.length > 0 && <p>{sites.length === 1 ? sites[0].title : `已选择 ${sites.length} 个网站`}</p>}
      {type === 'add' && <label>网址<input name="url" autoFocus required placeholder="https://example.com" /></label>}
      {['new', 'rename', 'add'].includes(type) && <label>{type === 'add' ? '名称（可选）' : '文件夹名称'}
        <input name="title" required={type !== 'add'} defaultValue={type === 'rename' ? folder!.folder.title : ''} /></label>}
      {type === 'new' && <p>上级目录 · {folder!.path}</p>}
      {(type === 'move' || type === 'add') && <label>目标文件夹<select name="folder" defaultValue={folder?.folder.id ?? sites[0]?.folder_id}>
        {[...folders.values()].map(f => <option value={f.folder.id} key={f.folder.id}>{f.path}</option>)}
      </select></label>}
      {type === 'collect' && <>
        <label>目标白板<select value={board} onChange={e => setBoard(Number(e.target.value))}>
          {boards.map(b => <option value={b.id} key={b.id}>{b.name}{boards.filter(o => o.name === b.name).length > 1 ? ' · #' + b.id : ''}</option>)}
          <option value={0}>新建白板…</option>
        </select></label>
        {!board && <label>白板名称<input required name="title" defaultValue="网站收藏" /></label>}
        <p>已存在的链接会沿用原卡片。</p>
      </>}
      {type === 'removeFolder' && <>
        <p>将删除「{folder!.folder.title}」及其 {[...folders.values()].filter(n => n.ancestors.includes(folder!.folder.id)).length - 1} 个子文件夹，涉及 {folder!.linkCount} 个网站。此操作无法撤销。</p>
        <label><input type="checkbox" name="keep" defaultChecked /> 保留所有网站并移到上级</label>
      </>}
      {type === 'clear' && <p>仅清空 Capybara 内的网站打开记录，收藏会保留。</p>}
      {type === 'delete' && <p>仅从 Capybara 移除，浏览器里的收藏会保留。</p>}
      {type === 'import' && <>
        <p>相同网址复用本地截图，缺少的预览会在后台生成。</p>
        {profiles?.length ? <>
          <label>浏览器<select name="browser" value={selectedBrowser} onChange={e => setBrowserId(e.target.value)}>
            {[...browsers].map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select></label>
          <label>个人资料（Profile）<select key={selectedBrowser} name="profile">
            {available?.map(p => <option key={p.id} value={p.id}>
              {p.profileName}{p.profileName !== p.profileDir && ' · ' + p.profileDir} · {p.bookmarkCount} 条
            </option>)}
          </select></label>
          <label><input type="checkbox" name="group" /> 为该浏览器和个人资料创建独立目录</label>
        </> :
          <p>{profiles ? '未发现本机浏览器收藏' : '正在查找浏览器…'}</p>}
      </>}
      {error && <p role="alert">{error}</p>}
      <footer>
        <button type="button" onClick={close} disabled={busy}>取消</button>
        {type === 'collect' && <button value="stay" disabled={busy}>仅收集</button>}
        {type === 'import' && <button value="html" disabled={busy}>导入 HTML</button>}
        <button className={destructive ? 'danger' : 'primary'} value={type === 'collect' ? 'go' : 'save'}
          disabled={busy || (type === 'import' && !profiles?.length)}>
          {busy ? '处理中…' : type === 'collect' ? '收集并前往' : type === 'import' ? '从浏览器导入' : destructive ? type === 'clear' ? '确认清空' : '确认删除' : '确定'}
        </button>
      </footer>
    </form>
  </dialog>
}
