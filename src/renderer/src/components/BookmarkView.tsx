import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { DotsThree, PushPin, Copy, Pause, Play } from '@phosphor-icons/react'
import { useStore } from '../store'
import { Icon } from './icons'
import { indexWebsites, websiteResults, type Folder, type Scope, type Sort, type Website } from '../lib/bookmark-library'
import { Directory, titles } from './bookmarks/Directory'
import { SiteEntry, QuickLook, useCovers } from './bookmarks/Views'
import { WebsiteDialog, Menu, invoke, type Action } from './bookmarks/Actions'
import '../styles/websites.css'

type Preferences = {
  scope: Scope; expanded: number[]; width: number; collapsed: boolean; recursive: boolean
  cardSize?: number; sort: Sort; galleries: Record<string, boolean>
}
type Popup = { x: number; y: number; folder?: Folder; site?: Website; more?: boolean; challenges?: boolean }
const storage = 'capybara:website-library:v1'
function initial(): Preferences {
  const defaults: Preferences = { scope: 'all', expanded: [], width: 196, collapsed: false, recursive: true, sort: 'new', galleries: {} }
  try { return { ...defaults, ...JSON.parse(localStorage.getItem(storage) || '{}') } }
  catch { return defaults }
}

// Keep temporary navigation state only for this renderer's lifetime.
let resume = { id: 0, top: 0, query: '', preview: false }
const sorts = { new: '按收藏时间', old: '最早收藏', name: '按名称', domain: '按域名' }
const first = (site?: Website) => site?.id ?? 0

export function BookmarkView() {
  const { bookmarkTree, bookmarkTarget, bookmarkLoading, loadBookmarkTree, openBoard, showToast, openSettings } = useStore()
  const { sites, folders } = useMemo(() => indexWebsites(bookmarkTree), [bookmarkTree])
  const [pref, setPref] = useState(initial)
  const update = (patch: Partial<Preferences>) => setPref(old => ({ ...old, ...patch }))
  const { scope, sort, recursive, galleries } = pref
  const folder = typeof scope === 'number' ? folders.get(scope) : undefined
  const root = folders.get(1)
  const initialized = useRef(false)
  useEffect(() => {
    if (!root?.linkCount || initialized.current) return
    initialized.current = true
    if (!localStorage.getItem(storage + ':opened')) {
      const only = root.children.length === 1 && root.children[0]
      if (only && !root.links.length) update({ expanded: [only.folder.id] })
      localStorage.setItem(storage + ':opened', '1')
    }
  }, [root])
  const [query, setQuery] = useState(resume.query)
  const [active, setActive] = useState(resume.id)
  const [picked, setPicked] = useState<number[]>([])
  const [look, setLook] = useState(resume.preview)
  const [popup, setPopup] = useState<Popup>()
  const [action, setAction] = useState<Action>()
  const [drawer, setDrawer] = useState(false)
  const [top, setTop] = useState(resume.top)
  const [size, setSize] = useState({ w: 0, h: 0, area: 0 })
  const area = useRef<HTMLDivElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const reveal = useRef(resume.preview)
  const beforeSearch = useRef({ id: 0, top: 0 })
  const anchor = useRef(0)
  const matches = useMemo(() => websiteResults(sites, scope, query, sort, recursive), [sites, scope, query, sort, recursive])
  const [onlyShots, setOnlyShots] = useState(false)
  const urls = useMemo(() => {
    if (galleries[scope]) return matches.map(s => s.url)
    const current = look && matches.find(s => s.id === active)
    return current ? [current.url] : []
  }, [galleries, scope, matches, look, active])
  const media = useCovers(urls)
  const withShots = useMemo(() => matches.filter(s => media.covers[s.url]), [matches, media.covers])
  const rows = onlyShots ? withShots : matches
  const index = useMemo(() => rows.findIndex(s => s.id === active), [rows, active])
  const selected = rows[index]
  const preview = look && !!selected
  const gallery = !!galleries[scope] && !preview
  const sidebar = !preview && ((!pref.collapsed && !gallery && size.area >= 1040) || drawer)
  const overlay = sidebar && (gallery || pref.collapsed || size.area < 1040)
  const groups = scope === 'all' && gallery
    ? root?.children.length === 1 && !root.links.length ? root.children[0].children : root?.children
    : folder?.children
  const cardSize = pref.cardSize ?? 380
  const columns = gallery ? Math.max(1, Math.round((size.w + 16) / (cardSize + 16))) : 1
  const step = gallery ? Math.ceil((size.w - (columns - 1) * 16) / columns * 9 / 16) + 90 : 56
  const start = Math.max(0, Math.floor(top / step) - 3) * columns
  const end = (Math.ceil((top + size.h) / step) + 3) * columns
  const visible = rows.slice(start, end)
  const selection = useMemo(() => {
    const ids = new Set(picked)
    return rows.filter(s => ids.has(s.id))
  }, [rows, picked])
  const multi = selection.length > 1
  const title = typeof scope === 'number' ? scope === 1 ? '收藏夹本层' : folder?.folder.title : titles[scope]

  useLayoutEffect(() => {
    const observer = new ResizeObserver(() => {
      const el = list.current!
      setSize({ w: el.clientWidth, h: el.clientHeight, area: area.current!.clientWidth })
    })
    observer.observe(list.current!)
    observer.observe(area.current!)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    localStorage.setItem(storage, JSON.stringify(pref))
  }, [pref])
  useEffect(() => {
    if (typeof scope === 'number' && root && !folder) update({ scope: 'all' })
  }, [scope, root, folder])
  useEffect(() => {
    if (!bookmarkTree.length && !bookmarkLoading) void loadBookmarkTree().catch(report)
  }, [])
  useLayoutEffect(() => {
    resume = { id: active, query, top, preview: look }
  }, [active, query, top, look])

  function scroll(y: number) {
    if (list.current) list.current.scrollTop = y
    setTop(list.current?.scrollTop ?? 0)
  }
  function focus() { list.current?.focus({ preventScroll: true }) }
  function highlight(id: number, ensure = true) {
    anchor.current = id
    setActive(id)
    setPicked(id ? [id] : [])
    reveal.current = ensure
  }
  function navigate(to: Scope, keepQuery = false) {
    const path = typeof to === 'number' ? folders.get(to)?.ancestors.slice(0, -1) : []
    setOnlyShots(false)
    update({ scope: to, recursive: to !== 1, expanded: [...new Set([...pref.expanded, ...(path ?? [])])] })
    if (!keepQuery) setQuery('')
    beforeSearch.current = { id: 0, top: 0 }
    setDrawer(false)
    setLook(false)
    highlight(0, false)
    scroll(0)
    focus()
  }
  useLayoutEffect(() => {
    if (!bookmarkTarget || !root) return
    navigate('all')
    highlight(bookmarkTarget)
    useStore.setState({ bookmarkTarget: null })
  }, [bookmarkTarget, root])

  const previous = useRef<{ rows: Website[]; cols: number; step: number; top: number }>()
  useLayoutEffect(() => {
    if (!size.w || !size.h || !root) return
    const old = previous.current
    const el = list.current!
    const offset = Math.floor(index / columns) * step
    let y = el.scrollTop
    if (!old) y = top
    if (old && old.rows === rows && (old.step !== step || old.cols !== columns)) {
      // Use a visible selection, otherwise the first visible record, as the scroll anchor.
      const oldIndex = old.rows.findIndex(s => s.id === active)
      const oldY = Math.floor(oldIndex / old.cols) * old.step
      const useSelection = oldIndex >= 0 && oldY >= old.top && oldY < old.top + size.h
      const from = useSelection ? oldIndex : Math.floor(old.top / old.step) * old.cols
      const to = rows.findIndex(s => s.id === old.rows[from]?.id)
      if (to >= 0) y = Math.floor(to / columns) * step - (Math.floor(from / old.cols) * old.step - old.top)
    }
    if (reveal.current && index >= 0) {
      if (offset < y) y = offset
      else if (offset + step > y + size.h) y = offset + step - size.h
      reveal.current = false
    }
    if (old && old.rows !== rows && active && index < 0 && !query) {
      const former = old.rows.findIndex(s => s.id === active)
      highlight(first(rows[Math.min(former, rows.length - 1)]), false)
      if (!rows.length) setLook(false)
    }
    el.scrollTop = Math.max(0, y)
    if (top !== el.scrollTop) setTop(el.scrollTop)
    previous.current = { rows, cols: columns, step, top: el.scrollTop }
  }, [rows, size, columns, step, index, top, active, root, preview, query])
  const firstVisible = Math.floor(top / step) * columns
  const lastVisible = Math.ceil((top + size.h) / step) * columns
  const previewUrl = preview ? selected.url : null
  useEffect(() => {
    const timer = setTimeout(() => {
      const urls = previewUrl ? [previewUrl] : gallery ? rows.slice(firstVisible, lastVisible).map(site => site.url) : []
      void invoke('bookmarks:prioritize', urls)
    }, 180)
    return () => clearTimeout(timer)
  }, [previewUrl, gallery, rows, firstVisible, lastVisible])
  useEffect(() => () => { void invoke('bookmarks:prioritize', []) }, [])

  function search(value: string) {
    if (!query && value) beforeSearch.current = { id: active, top }
    setOnlyShots(false)
    setQuery(value)
    highlight(value ? 0 : beforeSearch.current.id, false)
    if (!value) {
      const saved = beforeSearch.current
      requestAnimationFrame(() => scroll(saved.top))
    } else scroll(0)
    setLook(false)
  }

  function report(e: unknown) {
    showToast((e as Error).message?.split('Error: ').pop() || '操作失败，请重试')
  }
  async function edit(items: Website[], op: 'pin' | 'unpin') {
    try {
      await invoke('bookmarks:edit', items.map(s => s.id), op)
      await loadBookmarkTree()
      setPicked([])
    } catch (e) { report(e) }
  }
  function open(site: Website) {
    void invoke('bookmarks:open', site.id).then(loadBookmarkTree).catch(report)
  }
  function copy(site: Website) {
    void navigator.clipboard.writeText(site.url).then(() => showToast('网址已复制')).catch(report)
  }
  function saved(result: Parameters<React.ComponentProps<typeof WebsiteDialog>['onSaved']>[0]) {
    setAction(undefined)
    if (result.target) useStore.setState({ bookmarkTarget: result.target })
    if (result.folder != null) navigate(result.folder > 1 ? result.folder : 'all')
    if (result.board) void openBoard(result.board, result.first).catch(report)
    if (result.undo) {
      const toastAction = { label: '撤销', onClick: () => {
        void invoke('bookmarks:undo', result.undo).then(loadBookmarkTree).then(() => showToast('已恢复收藏')).catch(report)
      } }
      useStore.setState({ toast: '已从网站收藏夹移除', toastAction })
      setTimeout(() => {
        if (useStore.getState().toastAction === toastAction) useStore.setState({ toast: '', toastAction: null })
      }, 9000)
    }
    setPicked([])
    focus()
  }
  function go(i: number, extend = false) {
    const item = rows[i]
    if (!item) return
    if (extend) {
      const origin = Math.max(0, rows.findIndex(s => s.id === (anchor.current || active)))
      if (!anchor.current) anchor.current = rows[origin].id
      setPicked(rows.slice(Math.min(i, origin), Math.max(i, origin) + 1).map(s => s.id))
      setActive(item.id)
      reveal.current = true
    } else highlight(item.id)
    focus()
  }
  function toggleLook(site: Website) {
    highlight(site.id)
    setLook(true)
    setDrawer(false)
    focus()
  }
  function closeLook() { setLook(false); reveal.current = true; focus() }
  function point(e: React.MouseEvent): Popup {
    e.preventDefault()
    e.stopPropagation()
    const rect = e.currentTarget.getBoundingClientRect()
    return e.type === 'contextmenu' ? { x: e.clientX, y: e.clientY } : { x: rect.right - 176, y: rect.bottom + 4 }
  }
  function siteMenu(site: Website, at: Popup) {
    if (!picked.includes(site.id)) highlight(site.id, false)
    setPopup({ ...at, site })
  }

  useEffect(() => {
    const keys = (e: KeyboardEvent) => {
      const state = useStore.getState()
      if (e.isComposing || e.defaultPrevented || state.settingsOpen || state.quickAddOpen || state.cmdkOpen || document.querySelector('dialog:modal')) return
      const mod = e.metaKey || e.ctrlKey
      if (mod && e.key.toLowerCase() === 'f') {
        e.preventDefault(); input.current?.select(); return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        if (drawer) setDrawer(false)
        else if (preview) closeLook()
        else if (multi) setPicked([])
        else if (query) search('')
        else highlight(0, false)
        focus()
        return
      }
      if ((e.target as HTMLElement).closest('input,select,textarea,[contenteditable]')) return
      if ((e.target as HTMLElement).closest('button') && !(preview && ['ArrowUp', 'ArrowDown'].includes(e.key))) return
      if (mod && e.key === 'c' && window.getSelection()?.toString()) return
      const delta: Record<string, number> = { ArrowDown: columns, ArrowUp: -columns, ArrowRight: 1, ArrowLeft: -1 }
      if (mod && e.key.toLowerCase() === 'a') {
        setPicked(rows.map(s => s.id))
        if (!selected) setActive(first(rows[0]))
      } else if (mod && e.key === 'c' && selected) copy(selected)
      else if (mod) return
      else if (e.key in delta) {
        go(Math.max(0, Math.min(rows.length - 1, index < 0 ? 0 : index + delta[e.key])), e.shiftKey)
      } else if (e.key === 'Enter' && selected) open(selected)
      else if (e.key === ' ' && (selected || rows[0])) {
        if (!e.repeat) preview ? closeLook() : toggleLook(selected || rows[0])
      } else if (e.key === 'Backspace' && selected) setAction({ type: 'delete', sites: multi ? selection : [selected] })
      else if ((e.key === 'ContextMenu' || (e.shiftKey && e.key === 'F10')) && selected) {
        const rect = document.getElementById('website-' + active)?.getBoundingClientRect()
        siteMenu(selected, { x: rect?.left ?? 100, y: rect?.bottom ?? 100 })
      } else return
      e.preventDefault()
    }
    window.addEventListener('keydown', keys, true)
    return () => window.removeEventListener('keydown', keys, true)
  })

  const context = popup?.site
  const batch = context && multi && picked.includes(context.id) ? selection : context ? [context] : []
  const dir = popup?.folder
  const allPinned = batch.every(l => l.pinned)
  const expanded = !gallery && !preview && !pref.collapsed && size.area >= 1040
  const emptySearch = query.trim() && !rows.length && scope !== 'all' ? websiteResults(sites, 'all', query, sort).length : 0
  const { paused, pending, deferred, offline, verification, checking } = media.status
  const verify = (url: string) => void invoke('bookmarks:verifyThumb', url).catch(report)
  const hasActivity = checking || paused || pending > 0 || deferred > 0 || verification.length > 0
  const progress = checking ? '正在检查预览' : paused ? '继续生成预览' : offline ? '离线等待' :
    pending ? '生成预览 · 剩余 ' + pending : '稍后重试 · ' + deferred
  const toggleLabel = paused ? '继续自动生成预览' : '暂停自动生成预览'
  const add = () => { if (root) setAction({ type: 'add', folder: folder ?? root }) }
  const newFolder = () => { if (root) setAction({ type: 'new', folder: folder ?? root }) }

  return <div className={'web-library' + (preview ? ' looking' : '')} ref={area}>
    {overlay && <div className="web-shade" onClick={() => setDrawer(false)} />}
    {sidebar && <Directory scope={scope} folders={folders} change={navigate} width={pref.width}
      resize={width => update({ width })} create={newFolder} expanded={pref.expanded} expand={ids => update({ expanded: ids })}
      menu={(e, node) => setPopup({ ...point(e), folder: node })} />}
    <main className="web-main">
      <header className="web-toolbar">
        <button aria-label="切换目录" title="切换目录" onClick={() => {
          if (preview) {
            closeLook()
            if (galleries[scope] || size.area < 1040) setDrawer(true)
            else update({ collapsed: false })
            return
          }
          if (expanded) update({ collapsed: true })
          else if (!gallery && size.area >= 1040) update({ collapsed: false })
          else setDrawer(!drawer)
        }}><Icon name={sidebar ? 'panelLeftClose' : 'panelLeftOpen'} /></button>
        <h2 title={folder?.path}>{title}</h2><small>{rows.length}</small>
        <div className="web-search">
          <Icon name="search" size={15} />
          <input ref={input} aria-label="搜索网站或域名" placeholder="搜索网站或域名" value={query} onChange={e => search(e.target.value)}
            onKeyDown={e => {
              if (e.nativeEvent.isComposing) return
              if (e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); go(0) }
            }} />
          {query && <button title="清空搜索" onClick={() => search('')}><Icon name="close" size={13} /></button>}
        </div>
        {!preview && <>
          {scope !== 'recent' && <select aria-label="排序" value={sort} onChange={e => { update({ sort: e.target.value as Sort }); scroll(0); focus() }}>
            {Object.entries(sorts).map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select>}
          <div className="web-mode">{[false, true].map(grid => <button key={String(grid)} aria-pressed={gallery === grid}
            title={grid ? '图库' : '列表'} onClick={() => { update({ galleries: { ...galleries, [scope]: grid } }); setOnlyShots(false); setDrawer(false); reveal.current = true; focus() }}>
            <Icon name={grid ? 'board' : 'list'} /></button>)}</div>
        </>}
        <button title="添加网站" onClick={add}><Icon name="plus" size={18} /></button>
        <button title="收藏夹操作" onClick={e => setPopup(point(e))}><DotsThree size={21} weight="bold" /></button>
      </header>
      {multi ? <div className="web-strip">
        <span>已选择 {selection.length} 项</span>
        <button onClick={() => setAction({ type: 'move', sites: selection })}>移动</button>
        <button onClick={() => setAction({ type: 'collect', sites: selection })}>收集到白板</button>
        <button onClick={() => setAction({ type: 'delete', sites: selection })}>删除</button>
        <button title="取消选择" onClick={() => setPicked([])}><Icon name="close" /></button>
      </div> : !preview && (folder || gallery || hasActivity) && <div className="web-strip">
        {folder && <button title="返回上级" onClick={() => navigate(folder.folder.parent_id > 1 ? folder.folder.parent_id : 'all')}><Icon name="arrowLeft" /></button>}
        {!!folder?.children.length && scope !== 1 && <button className="web-scope" onClick={() => { update({ recursive: !recursive }); scroll(0); highlight(0) }}>
          {recursive ? '含子目录' : '仅本层'}</button>}
        {gallery && <div className="web-folders">
          {groups?.slice(0, 5).map(n => <button key={n.folder.id} onClick={() => navigate(n.folder.id)}><Icon name="folder" size={14} />{n.folder.title}</button>)}
          {!!groups?.length && <button onClick={e => setPopup({ ...point(e), more: true })}>更多<Icon name="chevronDown" size={13} /></button>}
        </div>}
        {!gallery && <div className="web-folders">
          {folder && <button onClick={() => navigate('all')}>全部网站</button>}
          {folder?.ancestors.filter(id => id !== 1).map(id => <button key={id} onClick={() => navigate(id)}>
            <Icon name="chevronRight" size={13} />{folders.get(id)?.folder.title}</button>)}
        </div>}
        {gallery && <label className="web-size" title="调整预览卡片大小">
          <Icon name="gallery" size={15} /><input aria-label="预览卡片大小" type="range" min={260} max={600} step={20}
            value={cardSize} onChange={e => update({ cardSize: e.target.valueAsNumber })} /></label>}
        {gallery && (onlyShots || withShots.length > 0) && <button aria-pressed={onlyShots} className="web-scope"
          onClick={() => { setOnlyShots(!onlyShots); scroll(0); highlight(0); focus() }}>
          {onlyShots ? '查看全部' : '仅看截图 · ' + withShots.length}</button>}
        {!!verification.length && <button className="web-scope" title="在窗口中完成网站验证" onClick={e => setPopup({ ...point(e), challenges: true })}>
          待验证 · {verification.length}</button>}
        {(checking || paused || pending > 0 || deferred > 0) && <button onClick={media.togglePause}
          aria-label={toggleLabel} title={toggleLabel + '（全部网站） · 等待 ' + pending + ' · 稍后重试 ' + deferred}>
          {paused ? <Play size={14} /> : <Pause size={14} />}{progress}</button>}
      </div>}
      {!gallery && !preview && <div className="web-head"><span>网站</span><span>所在文件夹</span><span>{scope === 'recent' ? '打开时间' : '收藏时间'}</span></div>}
      <div className={'web-results' + (gallery ? ' grid' : '')} ref={list} tabIndex={0} role="listbox" aria-label="网站列表"
        aria-multiselectable aria-activedescendant={selected && index >= start && index < end ? 'website-' + active : undefined}
        onScroll={e => setTop(e.currentTarget.scrollTop)}>
        {rows.length ? <div style={{ height: Math.ceil(rows.length / columns) * step, position: 'relative' }}>
          <div className="web-window" style={{ top: Math.floor(start / columns) * step, gridTemplateColumns: `repeat(${columns},minmax(0,1fr))`, gridAutoRows: step }}>
            {visible.map((s, i) => <SiteEntry key={s.id} site={s} selected={multi ? picked.includes(s.id) : active === s.id}
              multi={multi} gallery={gallery} recent={scope === 'recent'} shot={media.covers[s.url]}
              generating={media.status.current === s.url} verify={verification.includes(s.url) ? () => verify(s.url) : undefined}
              menu={e => siteMenu(s, point(e))} open={() => open(s)} preview={() => toggleLook(s)}
              folder={() => { navigate(s.folder_id); highlight(s.id) }}
              pick={e => {
                if (e.metaKey || e.ctrlKey) {
                  const ids = picked.length ? picked : active ? [active] : []
                  const next = ids.includes(s.id) ? ids.filter(n => n !== s.id) : [...ids, s.id]
                  setPicked(next)
                  setActive(next.at(-1) ?? 0)
                  anchor.current = next.at(-1) ?? 0
                  focus()
                } else go(start + i, e.shiftKey)
              }} />)}
          </div>
        </div> : <div className="web-empty">
          <Icon name={query ? 'search' : 'bookmark'} size={32} />
          <h2>{bookmarkLoading ? '正在读取收藏…' : !sites.length ? '开始收藏网站' : query ? '没有匹配的网站' :
            scope === 'pins' ? '还没有置顶网站' : scope === 'recent' ? '还没有打开记录' : '此处暂无网站'}</h2>
          {!bookmarkLoading && <div>
            {emptySearch > 0 && <button onClick={() => navigate('all', true)}>在全部网站查看 {emptySearch} 条结果</button>}
            {query ? <button onClick={() => search('')}>清空搜索</button> : <>
              {!sites.length && <button className="primary" onClick={() => setAction({ type: 'import' })}>从浏览器或 HTML 导入</button>}
              {(scope === 'pins' || scope === 'recent') && <button onClick={() => navigate('all')}>查看全部网站</button>}
              <button onClick={add}>添加网站</button>
            </>}
          </div>}
        </div>}
      </div>
    </main>
    {preview && <QuickLook verify={() => verify(selected.url)} site={selected} media={media} index={index} count={rows.length} close={closeLook}
      go={go} open={() => open(selected)} copy={() => copy(selected)} collect={() => setAction({ type: 'collect', sites: [selected] })} />}
    {popup && <Menu x={popup.x} y={popup.y} close={() => setPopup(undefined)}>
      {context ? <>
        <button onClick={() => toggleLook(context)}><Icon name="eye" />快速预览</button>
        <button onClick={() => open(context)}><Icon name="external" />打开网站</button>
        <button onClick={() => verify(context.url)}><Icon name="gallery" />在窗口中验证并截图</button>
        <button onClick={() => copy(context)}><Copy size={16} />复制网址</button>
        <button onClick={() => void edit(batch, allPinned ? 'unpin' : 'pin')}><PushPin size={16} />{allPinned ? '取消置顶' : '置顶'}</button>
        <button onClick={() => setAction({ type: 'collect', sites: batch })}><Icon name="board" />收集到白板</button>
        <button onClick={() => setAction({ type: 'move', sites: batch })}><Icon name="folder" />移动到…</button>
        <button className="danger" onClick={() => setAction({ type: 'delete', sites: batch })}><Icon name="trash" />删除</button>
      </> : dir ? <>
        <button onClick={() => setAction({ type: 'add', folder: dir })}><Icon name="plus" />添加网站</button>
        <button onClick={() => setAction({ type: 'new', folder: dir })}><Icon name="folder" />新建子文件夹</button>
        <button onClick={() => setAction({ type: 'rename', folder: dir })}><Icon name="edit" />重命名</button>
        <button disabled={!dir.linkCount} onClick={() => {
          const items = websiteResults(sites, dir.folder.id, '', 'new')
          if (items.length) open(items[Math.floor(Math.random() * items.length)])
        }}><Icon name="shuffle" />随机打开</button>
        <button className="danger" onClick={() => setAction({ type: 'removeFolder', folder: dir })}><Icon name="trash" />删除文件夹</button>
      </> : popup.challenges ? verification.map(url => <button key={url} title={url} onClick={() => verify(url)}>
        <Icon name="external" /><span className="web-challenge-url">{url.replace(/^https?:\/\//, '')}</span></button>) : popup.more ? groups?.map(n => <button key={n.folder.id} onClick={() => navigate(n.folder.id)}><Icon name="folder" />{n.folder.title}</button>) : <>
        <button onClick={add}><Icon name="plus" />添加网站</button>
        <button onClick={newFolder}><Icon name="folder" />新建文件夹</button>
        <button onClick={() => setAction({ type: 'import' })}><Icon name="upload" />导入网站…</button>
        <button onClick={media.togglePause}>{paused ? <Play /> : <Pause />}{toggleLabel}</button>
        {scope === 'recent' && <button onClick={() => setAction({ type: 'clear' })}><Icon name="trash" />清空最近打开</button>}
        <button onClick={() => openSettings('bookmarks')}><Icon name="settings" />导入与 AI 分类</button>
      </>}
    </Menu>}
    {action && <WebsiteDialog folders={folders} action={action} close={() => setAction(undefined)} onSaved={saved} />}
  </div>
}
