import { useState, useRef, useEffect, type CSSProperties, type ReactNode } from 'react'
import { useStore } from '../store'
import type { View } from '../env'
import { Icon, type IconName } from './icons'
import { press, pressBtn } from '../lib/press'
import { getMenuPaletteColors } from '../lib/menu-palettes'

// 1. 阅读流（展开态与 56px 图标轨保持 100% 一致）
const READING_NAV: Array<{ key: View; label: string; icon: IconName }> = [
  { key: 'rss', label: '未读订阅', icon: 'rss' },
  { key: 'all', label: '全部订阅', icon: 'all' },
  { key: 'later', label: '稍后读', icon: 'later' },
  { key: 'favorite', label: '标星收藏', icon: 'favorite' }
]

/** 可折叠分组（仅白板使用） */
function Section({ id, title, collapsedSec, onToggle, action, children }: {
  id: string
  title: string
  collapsedSec: Record<string, boolean>
  onToggle: (id: string) => void
  action?: ReactNode
  children: ReactNode
}) {
  const open = !collapsedSec[id]
  return (
    <div className="sec">
      <div className="sec-head" {...press(() => onToggle(id))}>
        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={13} />
        <span className="sec-title">{title}</span>
        {action}
      </div>
      {open && <div className="sec-body">{children}</div>}
    </div>
  )
}

export function Sidebar({ collapsed = false, style, dragging = false }: {
  collapsed?: boolean
  style?: CSSProperties
  dragging?: boolean
}) {
  const {
    screen, setScreen, setView, view, activeSourceType, setSourceType,
    activeFeed, counts, sourceCounts, boards, createBoard, openSettings, settingsOpen,
    ghSyncing, ghSyncError, retryGithubStars, menuPaletteId
  } = useStore()
  const [editingBoard, setEditingBoard] = useState<number | null>(null)
  const [boardName, setBoardName] = useState('')
  const renameInputRef = useRef<HTMLInputElement>(null)
  const [collapsedSec, setCollapsedSec] = useState<Record<string, boolean>>({})

  const menuColors = getMenuPaletteColors(menuPaletteId)
  const icoStyle = (name: IconName): CSSProperties | undefined =>
    menuColors[name] ? { color: menuColors[name] } : undefined

  useEffect(() => {
    if (editingBoard != null && renameInputRef.current) {
      renameInputRef.current.focus()
      renameInputRef.current.select()
    }
  }, [editingBoard])

  useEffect(() => {
    void (window.capybara.invoke('settings:get', 'sidebar_collapsed') as Promise<string>).then((r) => {
      if (r) { try { setCollapsedSec(JSON.parse(r)) } catch { /* 忽略损坏数据 */ } }
    })
  }, [])

  const toggleSec = (id: string) => {
    const next = { ...collapsedSec, [id]: !collapsedSec[id] }
    setCollapsedSec(next)
    void window.capybara.invoke('settings:set', 'sidebar_collapsed', JSON.stringify(next))
  }

  const commitRename = (id: number) => {
    void useStore.getState().renameBoard(id, boardName.trim() || '未命名白板')
    setEditingBoard(null)
  }
  const removeBoard = async (id: number) => {
    await useStore.getState().deleteBoard(id)
    useStore.getState().showToast('已删除白板')
  }

  if (collapsed) {
    return (
      <aside className={`sidebar collapsed ${dragging ? 'dragging' : ''}`} style={style} title="展开侧栏请点击顶栏按钮或向右拖动分隔条">
        {/* 1. 阅读流 */}
        {READING_NAV.map((n) => (
          <button key={n.key} className={`rail-btn ${screen === 'library' && view === n.key && !activeSourceType && !activeFeed ? 'active' : ''}`}
            title={`${n.label}（${counts[n.key] || 0}）`} {...pressBtn(() => setView(n.key))}>
            <span className="rail-icon"><Icon name={n.icon} size={19} style={icoStyle(n.icon)} /></span>
          </button>
        ))}
        <div className="rail-sep" />
        {/* 2. 外部收藏区：GitHub / X 书签 / 浏览器收藏夹 */}
        <button className={`rail-btn ${screen === 'library' && activeSourceType === 'github' ? 'active' : ''}`} title={`GitHub（${sourceCounts['github'] || 0}）${ghSyncing ? ' · 同步中…' : ghSyncError ? ` · 同步失败：${ghSyncError}` : ''}`} {...pressBtn(() => setSourceType('github'))}>
          <span className="rail-icon" style={icoStyle('github')}>
            {ghSyncing ? <Icon name="refresh" size={19} className="spin" style={icoStyle('github')} /> : <Icon name="github" size={19} style={icoStyle('github')} />}
          </span>
        </button>
        <button className={`rail-btn ${screen === 'library' && activeSourceType === 'x_bookmark' ? 'active' : ''}`} title={`X 书签（${sourceCounts['x_bookmark'] || 0}）`} {...pressBtn(() => setSourceType('x_bookmark'))}>
          <span className="rail-icon"><Icon name="twitter" size={19} style={icoStyle('twitter')} /></span>
        </button>
        <button className={`rail-btn ${screen === 'bookmarks' ? 'active' : ''}`} title="浏览器收藏夹" {...pressBtn(() => setScreen('bookmarks'))}>
          <span className="rail-icon"><Icon name="bookmark" size={19} style={icoStyle('bookmark')} /></span>
        </button>
        <div className="rail-sep" />
        {/* 3. 白板 */}
        <button className={`rail-btn ${screen === 'board' ? 'active' : ''}`} title="白板" {...pressBtn(() => setScreen('board'))}>
          <span className="rail-icon"><Icon name="board" size={19} style={icoStyle('board')} /></span>
        </button>
        <button className="rail-btn" title="新建白板" {...pressBtn(() => void createBoard())}>
          <span className="rail-icon"><Icon name="plus" size={19} /></span>
        </button>
        <div className="rail-sep" />
        {/* 4. 系统设置 */}
        <button className={`rail-btn ${settingsOpen ? 'active' : ''}`} title="系统设置" {...pressBtn(() => openSettings())}>
          <span className="rail-icon"><Icon name="settings" size={19} style={icoStyle('settings')} /></span>
        </button>
      </aside>
    )
  }

  return (
    <aside className={`sidebar ${dragging ? 'dragging' : ''}`} style={style}>
      {/* 1. 阅读流 */}
      <nav className="nav-group">
        {READING_NAV.map((n) => (
          <div key={n.key} role="button" tabIndex={0}
            className={`side-item ${screen === 'library' && view === n.key && !activeSourceType && !activeFeed ? 'active' : ''}`}
            {...press(() => setView(n.key))}
            onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setView(n.key) } }}>
            <span className="side-ico"><Icon name={n.icon} size={16} style={icoStyle(n.icon)} /></span>
            <span>{n.label}</span>
            <span className="count">{counts[n.key] || ''}</span>
          </div>
        ))}
      </nav>

      <div className="nav-sep" />

      {/* 2. 外部收藏区：GitHub / X 书签 / 浏览器收藏夹 统一归组 */}
      <nav className="nav-group">
        <div className={`side-item ${screen === 'library' && activeSourceType === 'github' ? 'active' : ''}`} role="button" tabIndex={0}
          {...press(() => setSourceType('github'))}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSourceType('github') } }}>
          <span className="side-ico">
            {ghSyncing ? <Icon name="refresh" size={16} className="spin" style={icoStyle('github')} /> : <Icon name="github" size={16} style={icoStyle('github')} />}
          </span>
          <span>GitHub</span>
          {ghSyncing ? (
            <span className="gh-sync-status">同步中…</span>
          ) : ghSyncError ? (
            <span className="gh-sync-retry" title={`同步失败：${ghSyncError}，点击重试`} onClick={(e) => { e.stopPropagation(); void retryGithubStars() }}>
              失败·重试
            </span>
          ) : (
            <span className="count">{sourceCounts['github'] || ''}</span>
          )}
        </div>

        <div className={`side-item ${screen === 'library' && activeSourceType === 'x_bookmark' ? 'active' : ''}`} role="button" tabIndex={0}
          {...press(() => setSourceType('x_bookmark'))}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSourceType('x_bookmark') } }}>
          <span className="side-ico"><Icon name="twitter" size={16} style={icoStyle('twitter')} /></span>
          <span>X 书签</span>
          <span className="count">{sourceCounts['x_bookmark'] || ''}</span>
        </div>

        <div className={`side-item ${screen === 'bookmarks' ? 'active' : ''}`} role="button" tabIndex={0}
          {...press(() => setScreen('bookmarks'))}
          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setScreen('bookmarks') } }}>
          <span className="side-ico"><Icon name="bookmark" size={16} style={icoStyle('bookmark')} /></span>
          <span>浏览器收藏夹</span>
        </div>
      </nav>

      <div className="nav-sep" />

      {/* 3. 白板（可折叠） */}
      <Section
        id="board"
        title="白板"
        collapsedSec={collapsedSec}
        onToggle={toggleSec}
        action={<span className="sec-add" title="新建白板" onClick={(e) => { e.stopPropagation(); void createBoard() }}><Icon name="plus" size={13} /></span>}
      >
        {boards.length === 0 && <div className="side-item disabled"><span>暂无白板</span></div>}
        {boards.map((b) => {
          const isActive = screen === 'board' && useStore.getState().activeBoardId === b.id
          const isEditing = editingBoard === b.id
          return (
            <div key={b.id} className={`side-item ${isActive ? 'active' : ''}`}
              onClick={() => { if (!isEditing) void useStore.getState().openBoard(b.id) }}>
              <span className="side-ico"><Icon name="board" size={16} style={icoStyle('board')} /></span>
              {isEditing ? (
                <input ref={renameInputRef} className="side-rename" value={boardName}
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) => setBoardName(e.target.value)}
                  onBlur={() => commitRename(b.id)}
                  onKeyDown={(e) => { if (e.key === 'Enter') commitRename(b.id); if (e.key === 'Escape') setEditingBoard(null) }} />
              ) : (
                <span className="side-label">{(b.name || '未命名白板').slice(0, 14)}</span>
              )}
              <span className="side-actions">
                <button className="side-act" title="重命名" onClick={(e) => { e.stopPropagation(); setEditingBoard(b.id); setBoardName(b.name || '未命名白板') }}><Icon name="edit" size={13} /></button>
                <button className="side-act danger" title="删除白板" onClick={(e) => { e.stopPropagation(); void removeBoard(b.id) }}><Icon name="trash" size={13} /></button>
              </span>
            </div>
          )
        })}
      </Section>

      {/* 4. 系统设置（底部常驻） */}
      <div className={`side-item sys-item ${settingsOpen ? 'active' : ''}`} role="button" tabIndex={0}
        {...press(() => openSettings())}
        onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSettings() } }}>
        <span className="side-ico"><Icon name="settings" size={16} style={icoStyle('settings')} /></span>
        <span>系统设置</span>
      </div>
    </aside>
  )
}
