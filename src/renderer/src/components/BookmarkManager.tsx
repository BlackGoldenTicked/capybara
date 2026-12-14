/**
 * 浏览器收藏夹管理（设置页）
 * 包括：本机浏览器/Profile 一键导入、bookmarks.html 导入、AI 归类、数据概览
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useStore } from '../store'
import { Icon } from './icons'
import { pressBtn } from '../lib/press'
import type { BookmarkTreeNode, BrowserProfileInfo } from '../env'

/** 收集树中全部链接数与总文件夹数 */
function tally(nodes: BookmarkTreeNode[]): { links: number; folders: number } {
  let links = 0, folders = 0
  const walk = (list: BookmarkTreeNode[]) => {
    for (const n of list) {
      folders++
      links += n.links.length
      walk(n.children)
    }
  }
  walk(nodes)
  return { links, folders }
}

export function BookmarkManager() {
  const {
    bookmarkTree, importBookmarks, importBrowserBookmarks, aiClassifyBookmarks, aiClassifying, showToast,
  } = useStore()

  const [importingHtml, setImportingHtml] = useState(false)
  const [importingBrowser, setImportingBrowser] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [profiles, setProfiles] = useState<BrowserProfileInfo[]>([])
  const [selectedBrowserId, setSelectedBrowserId] = useState('')
  const [selectedProfileId, setSelectedProfileId] = useState('')
  const [groupByProfile, setGroupByProfile] = useState(false)
  const [browserMsg, setBrowserMsg] = useState('')

  const { links, folders } = tally(bookmarkTree)

  // 按检测到的浏览器去重列表
  const browsers = useMemo(() => {
    const map = new Map<string, { id: string; name: string; count: number }>()
    for (const p of profiles) {
      const cur = map.get(p.browserId)
      if (cur) cur.count++
      else map.set(p.browserId, { id: p.browserId, name: p.browserName, count: 1 })
    }
    return Array.from(map.values())
  }, [profiles])

  // 当前选定浏览器下的 Profile 列表
  const browserProfiles = useMemo(
    () => profiles.filter((p) => p.browserId === selectedBrowserId),
    [profiles, selectedBrowserId]
  )

  const activeProfile = useMemo(
    () => browserProfiles.find((p) => p.id === selectedProfileId) || browserProfiles[0] || null,
    [browserProfiles, selectedProfileId]
  )

  const scanBrowsers = useCallback(async () => {
    setScanning(true)
    setBrowserMsg('')
    try {
      const list = await window.capybara.invoke('bookmarks:detectBrowsers') as BrowserProfileInfo[]
      setProfiles(list || [])
      if (list && list.length > 0) {
        // 默认优先选中第一个有书签的 Chrome Profile，否则选第一个
        const preferred = list.find((p) => p.browserId === 'chrome' && p.bookmarkCount > 0)
          || list.find((p) => p.bookmarkCount > 0)
          || list[0]
        setSelectedBrowserId((prev) => (list.some((p) => p.browserId === prev) ? prev : preferred.browserId))
        setSelectedProfileId((prev) => (list.some((p) => p.id === prev) ? prev : preferred.id))
      } else {
        setSelectedBrowserId('')
        setSelectedProfileId('')
      }
    } catch (e) {
      setBrowserMsg('扫描浏览器失败：' + ((e as Error).message || '未知错误'))
    } finally {
      setScanning(false)
    }
  }, [])

  // 进入此 tab 时加载书签树 + 自动扫描本机浏览器
  useEffect(() => {
    if (bookmarkTree.length === 0) {
      void useStore.getState().loadBookmarkTree()
    }
    void scanBrowsers()
  }, [bookmarkTree.length, scanBrowsers])

  // 切换浏览器时自动选中该浏览器下第一个 Profile
  const onBrowserChange = (nextBrowserId: string) => {
    setSelectedBrowserId(nextBrowserId)
    const first = profiles.find((p) => p.browserId === nextBrowserId)
    setSelectedProfileId(first?.id || '')
    setBrowserMsg('')
  }

  const handleBrowserImport = async () => {
    if (!activeProfile) return
    setImportingBrowser(true)
    setBrowserMsg('')
    try {
      const r = await importBrowserBookmarks({
        profileId: activeProfile.id,
        groupByProfile
      })
      setBrowserMsg(
        r.added > 0
          ? `已从「${activeProfile.browserName} · ${activeProfile.profileName}」导入 ${r.added} 个新书签（共解析 ${r.total} 个）`
          : `「${activeProfile.browserName} · ${activeProfile.profileName}」的 ${r.total} 个书签均已在库中`
      )
    } catch (e) {
      setBrowserMsg('导入失败：' + ((e as Error).message || '未知错误'))
    } finally {
      setImportingBrowser(false)
    }
  }

  const handleImportHtml = async () => {
    setImportingHtml(true)
    try {
      await importBookmarks()
    } catch {
      // toast already shown in store
    } finally {
      setImportingHtml(false)
    }
  }

  const handleAiClassify = async () => {
    if (links === 0) {
      showToast('请先导入书签')
      return
    }
    await aiClassifyBookmarks()
  }

  return (
    <div className="set-scroll">
      {/* 1. 本机浏览器自动检测与一键导入 */}
      <div className="set-card">
        <div className="src-head-row">
          <p className="src-label">从本机浏览器直接导入（推荐）</p>
          <span className="cur-chip">
            {scanning ? '扫描中…' : browsers.length > 0 ? `检测到 ${browsers.length} 款浏览器 / ${profiles.length} 个配置` : '未检测到 Chromium 浏览器'}
          </span>
        </div>
        <p className="src-hint">
          自动读取本机 Chrome / Edge / Arc / Brave / Vivaldi / Chromium 等浏览器的收藏夹，支持多 Profile 选择与增量合并，无需手动导出 HTML。
        </p>

        {browsers.length > 0 ? (
          <>
            <div className="src-grid-2" style={{ marginTop: 10 }}>
              <div className="src-field">
                <label htmlFor="bm-browser-select">选择浏览器</label>
                <select
                  id="bm-browser-select"
                  value={selectedBrowserId}
                  onChange={(e) => onBrowserChange(e.target.value)}
                >
                  {browsers.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}（{b.count} 个配置）
                    </option>
                  ))}
                </select>
              </div>
              <div className="src-field">
                <label htmlFor="bm-profile-select">选择 Profile</label>
                <select
                  id="bm-profile-select"
                  value={activeProfile?.id || ''}
                  onChange={(e) => { setSelectedProfileId(e.target.value); setBrowserMsg('') }}
                >
                  {browserProfiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.profileName}{p.profileName !== p.profileDir && ' · ' + p.profileDir}{p.accountEmail ? ` (${p.accountEmail})` : ''} · {p.bookmarkCount} 条
                    </option>
                  ))}
                </select>
              </div>
            </div>

            {activeProfile && (
              <p className="src-hint" style={{ marginTop: 6 }}>
                当前选中：<strong>{activeProfile.browserName}</strong> / {activeProfile.profileName}
                {activeProfile.accountEmail ? `（${activeProfile.accountEmail}）` : ''} · 共 {activeProfile.bookmarkCount} 条书签、{activeProfile.folderCount} 个文件夹
              </p>
            )}

            <label className="switch-row" style={{ marginTop: 8, marginBottom: 10 }}>
              <span>放入独立顶层文件夹（如「{activeProfile ? `${activeProfile.browserName} - ${activeProfile.profileName}` : 'Chrome - Default'}」）</span>
              <button
                className={`switch ${groupByProfile ? 'on' : ''}`}
                role="switch"
                aria-checked={groupByProfile}
                {...pressBtn(() => setGroupByProfile((v) => !v))}
              >
                <span className="knob" />
              </button>
            </label>

            <div className="src-actions" style={{ flexWrap: 'wrap' }}>
              <button
                className="btn-primary"
                onClick={() => void handleBrowserImport()}
                disabled={importingBrowser || !activeProfile || activeProfile.bookmarkCount === 0}
              >
                <Icon name={importingBrowser ? 'refresh' : 'bookmark'} size={14} className={importingBrowser ? 'spin' : ''} />
                {' '}{importingBrowser ? '导入中…' : '一键导入该 Profile 收藏夹'}
              </button>
              <button onClick={() => void scanBrowsers()} disabled={scanning}>
                <Icon name="refresh" size={14} className={scanning ? 'spin' : ''} /> 重新扫描
              </button>
            </div>
          </>
        ) : (
          <div className="src-actions" style={{ marginTop: 10 }}>
            <button onClick={() => void scanBrowsers()} disabled={scanning}>
              <Icon name="refresh" size={14} className={scanning ? 'spin' : ''} /> {scanning ? '扫描中…' : '重新扫描本机浏览器'}
            </button>
          </div>
        )}

        {browserMsg && <p className="src-hint" style={{ marginTop: 8 }}>{browserMsg}</p>}
      </div>

      {/* 2. 手动导入 bookmarks.html + 当前统计 */}
      <div className="set-card">
        <div className="src-head-row">
          <p className="src-label">从 bookmarks.html 文件导入</p>
          <span className="cur-chip">{folders} 个文件夹 · {links} 条书签</span>
        </div>
        <p className="src-hint">
          适用于 Safari / Firefox 或其他设备导出的 <code>bookmarks.html</code> 文件。
          支持多浏览器书签合并：已存在的文件夹会被复用，重复 URL 会自动跳过。
        </p>
        <div className="bm-stats" style={{ margin: '12px 0' }}>
          <div className="bm-stat">
            <span className="bm-stat-num">{folders}</span>
            <span className="bm-stat-label">文件夹</span>
          </div>
          <div className="bm-stat">
            <span className="bm-stat-num">{links}</span>
            <span className="bm-stat-label">书签</span>
          </div>
        </div>
        <div className="src-actions">
          <button onClick={() => void handleImportHtml()} disabled={importingHtml}>
            <Icon name={importingHtml ? 'refresh' : 'upload'} size={14} className={importingHtml ? 'spin' : ''} />
            {' '}{importingHtml ? '导入中…' : '选择 bookmarks.html 导入'}
          </button>
        </div>
      </div>

      {/* 3. AI 自动归类 */}
      <div className="set-card">
        <p className="src-label">AI 自动归类</p>
        <p className="src-hint">
          使用配置的 AI 模型对所有未归类的书签进行智能分类，自动归入或创建子文件夹。
          需先在「AI 模型」tab 中配置 API Key。
        </p>
        <div className="src-actions">
          <button onClick={() => void handleAiClassify()} disabled={aiClassifying || links === 0}>
            {aiClassifying ? <Icon name="refresh" size={14} className="spin" /> : <Icon name="sparkles" size={14} />}
            {' '}{aiClassifying ? '归类中…' : '开始 AI 归类'}
          </button>
        </div>
      </div>

      {/* 4. 使用说明 */}
      <div className="set-card">
        <p className="src-label">使用说明</p>
        <ul style={{ paddingLeft: 16, fontSize: 12, color: 'var(--color-text-secondary)', lineHeight: 1.8 }}>
          <li>导入后可在「收藏夹」页面浏览树状结构</li>
          <li>鼠标悬浮文件夹时右侧出现 🎲 按钮，点击直接从该文件夹中随机打开一个链接</li>
          <li>支持双击文件夹名重命名、🗑 图标删除</li>
          <li>导入支持增量合并：重复导入不会创建重复文件夹或重复书签</li>
        </ul>
      </div>
    </div>
  )
}
