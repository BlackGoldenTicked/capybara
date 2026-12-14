import { useState } from 'react'
import { DotsThree, PushPin } from '@phosphor-icons/react'
import { Icon } from '../icons'
import { type Scope, type Folder } from '../../lib/bookmark-library'

export const titles = { all: '全部网站', pins: '已置顶', recent: '最近打开' }

export function Directory({ scope, folders, change, menu, create, expanded, expand, resize, width }: {
  scope: Scope; folders: Map<number, Folder>; change: (id: Scope) => void
  menu: (e: React.MouseEvent, node: Folder) => void; create: () => void
  expanded: number[]; expand: (ids: number[]) => void; resize: (n: number) => void; width: number
}) {
  const [drag, setDrag] = useState<number>()
  const root = folders.get(1)
  function row(node: Folder, depth: number, prefix = ''): React.ReactNode {
    const { folder, children, links } = node
    if (!links.length && children.length === 1) {
      return row(folders.get(children[0].folder.id)!, depth, prefix + folder.title + ' / ')
    }
    const open = expanded.includes(folder.id)
    return <div key={folder.id}>
      <div className={'web-branch' + (scope === folder.id ? ' current' : '')}
        style={{ paddingLeft: Math.min(4, depth) * 13 }} onContextMenu={e => menu(e, node)}>
        <button aria-label={open ? '收起' : '展开'} aria-expanded={open} disabled={!children.length}
          onClick={() => expand(open ? expanded.filter(n => n !== folder.id) : [...expanded, folder.id])}>
          {!!children.length && <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} />}</button>
        <button title={node.path} onClick={() => change(folder.id)} aria-current={scope === folder.id}>
          <Icon name="folder" size={15} /><span>{prefix}{folder.title}</span></button>
        <small>{node.linkCount}</small>
        <button aria-label={folder.title + ' 操作'} onClick={e => menu(e, node)}><DotsThree size={19} weight="bold" /></button>
      </div>
      {open && children.map(n => row(folders.get(n.folder.id)!, depth + 1))}
    </div>
  }
  return <nav className="web-nav" style={{ width }} aria-label="收藏目录">
    {(Object.keys(titles) as (keyof typeof titles)[]).map(id =>
      <button key={id} className={scope === id ? 'current' : ''} aria-current={scope === id} onClick={() => change(id)}>
        {id === 'pins' ? <PushPin size={17} /> : <Icon name={id === 'all' ? 'bookmark' : 'later'} />}{titles[id]}
      </button>)}
    <header>文件夹<button title="全部展开或收起" onClick={() => expand(expanded.length ? [] : [...folders.keys()])}><Icon name="rows" size={14} /></button>
      <button title="新建文件夹" onClick={create}><Icon name="plus" size={15} /></button></header>
    <div className="web-branches">
      {root?.children.map(n => row(folders.get(n.folder.id)!, 0))}
      {root && root.links.length > 0 && <button onClick={() => change(1)} className={scope === 1 ? 'current' : ''}><Icon name="folder" />收藏夹本层</button>}
    </div>
    <div className="web-drag" onPointerDown={e => { setDrag(e.clientX - width); e.currentTarget.setPointerCapture(e.pointerId) }}
      onLostPointerCapture={() => setDrag(undefined)}
      onPointerMove={e => { if (drag != null) resize(Math.min(360, Math.max(170, e.clientX - drag))) }} />
  </nav>
}
