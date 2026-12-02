import { useMemo, useState } from 'react'
import { useStore } from '../store'
import type { Feed } from '../env'
import { Icon } from './icons'
import { DiscoverPanel } from './DiscoverPanel'
import { feedColor } from '../lib/feedColor'

function hostOf(u: string): string {
  try { return new URL(u).hostname.replace(/^www\./, '') } catch { return u }
}

export function RssManager() {
  const { feeds, addFeed, deleteFeed, refreshFeed, showToast } = useStore()
  const [subTab, setSubTab] = useState<'mine' | 'discover'>('mine')
  const [url, setUrl] = useState('')
  const [validating, setValidating] = useState(false)
  const [importingOpml, setImportingOpml] = useState(false)
  const [filterQ, setFilterQ] = useState('')
  const [onlyErr, setOnlyErr] = useState(false)
  const [errId, setErrId] = useState<number | null>(null)
  const [confirmUnsub, setConfirmUnsub] = useState<number | null>(null)
  const [refreshingId, setRefreshingId] = useState<number | null>(null)

  const rssFeeds = useMemo(() => feeds.filter((f) => f.type === 'rss'), [feeds])
  const errCount = useMemo(() => rssFeeds.filter((f) => f.error_count > 0).length, [rssFeeds])

  const filteredFeeds = useMemo(() => {
    const q = filterQ.trim().toLowerCase()
    return rssFeeds.filter((f) => {
      if (onlyErr && f.error_count === 0) return false
      if (!q) return true
      return (f.name || '').toLowerCase().includes(q) || (f.url || '').toLowerCase().includes(q)
    })
  }, [rssFeeds, filterQ, onlyErr])

  /** 一行粘贴即订阅：自动验证、自动识别标题，系统自动区分图文/播客/视频 */
  const submit = async () => {
    const raw = url.trim()
    if (!raw) { showToast('请粘贴 RSS / Atom / JSON Feed 地址'); return }
    setValidating(true)
    try {
      const v = await window.capybara.invoke('feeds:validate', raw) as { valid: boolean; title?: string; error?: string }
      if (!v.valid) { showToast('验证失败：' + (v.error || '无法解析该地址')); return }
      const finalName = (v.title || '').trim() || raw
      await addFeed('rss', finalName, raw, 120, 'article')
      showToast(`已订阅「${finalName}」`)
      setUrl('')
    } catch (e) {
      showToast('订阅失败：' + (e as Error).message)
    } finally {
      setValidating(false)
    }
  }

  const importOpml = async () => {
    setImportingOpml(true)
    try {
      const r = await window.capybara.invoke('feeds:importOpml', 'article') as { added: number; skipped: number; total: number }
      if (r.total === 0) return
      await useStore.getState().loadFeeds()
      showToast(`OPML 导入完成：新增 ${r.added} 个（跳过重复 ${r.skipped}）`)
    } catch (e) {
      showToast('OPML 导入失败：' + (e as Error).message)
    } finally {
      setImportingOpml(false)
    }
  }

  const handleRefresh = async (id: number) => {
    setRefreshingId(id)
    try { await refreshFeed(id) } finally { setRefreshingId(null) }
  }

  const handleUnsubscribe = (f: Feed) => {
    if (confirmUnsub === f.id) {
      void deleteFeed(f.id)
      setConfirmUnsub(null)
      showToast(`已取消订阅「${f.name || f.url}」`)
    } else {
      setConfirmUnsub(f.id)
    }
  }

  return (
    <div className="set-scroll">
      {/* 顶部分段切换：我的订阅 vs 发现精选源（互不挤压） */}
      <div className="rss-top-tabs">
        <div className="seg seg-2way">
          <button type="button" className={`seg-btn ${subTab === 'mine' ? 'active' : ''}`} onClick={() => setSubTab('mine')}>
            我的订阅（{rssFeeds.length}）
          </button>
          <button type="button" className={`seg-btn ${subTab === 'discover' ? 'active' : ''}`} onClick={() => setSubTab('discover')}>
            <Icon name="sparkles" size={13} /> 发现精选源
          </button>
        </div>
      </div>

      {subTab === 'mine' ? (
        <>
          {/* 极简一行粘贴即订阅 */}
          <div className="set-card">
            <div className="src-head-row">
              <p className="src-label">快速订阅</p>
              <span className="cur-chip">自动识别标题与图文/播客/视频</span>
            </div>
            <div className="rss-quick-bar">
              <input
                type="url"
                placeholder="粘贴 RSS / Atom / JSON Feed 地址，回车即可验证并订阅…"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Enter') void submit() }}
              />
              <button className="btn-primary" onClick={() => void submit()} disabled={validating || !url.trim()}>
                <Icon name={validating ? 'refresh' : 'plus'} size={13} className={validating ? 'spin' : ''} />
                {' '}{validating ? '验证中…' : '订阅'}
              </button>
              <button type="button" onClick={() => void importOpml()} disabled={importingOpml} title="从其他阅读器导入 OPML / XML 订阅列表">
                <Icon name="upload" size={13} /> {importingOpml ? '导入中…' : '导入 OPML'}
              </button>
            </div>
          </div>

          {/* 已订阅列表 */}
          <div className="set-card">
            <div className="src-head-row" style={{ marginBottom: 10 }}>
              <p className="src-label">已订阅源（{filteredFeeds.length}）</p>
              <div className="rss-list-tools">
                {errCount > 0 && (
                  <button
                    type="button"
                    className={`chip ${onlyErr ? 'active' : ''}`}
                    onClick={() => setOnlyErr((v) => !v)}
                  >
                    仅看异常（{errCount}）
                  </button>
                )}
                {rssFeeds.length > 5 && (
                  <input
                    className="rss-filter-input"
                    placeholder="过滤已订阅源…"
                    value={filterQ}
                    onChange={(e) => setFilterQ(e.target.value)}
                  />
                )}
              </div>
            </div>

            {rssFeeds.length === 0 ? (
              <div className="rss-empty-box">
                <p className="src-hint">暂无订阅源。粘贴上方链接直接订阅，或前往「发现精选源」一键添加优质信源。</p>
                <button type="button" onClick={() => setSubTab('discover')}>
                  <Icon name="sparkles" size={13} /> 去发现精选源
                </button>
              </div>
            ) : filteredFeeds.length === 0 ? (
              <p className="src-hint">没有匹配的订阅源。</p>
            ) : (
              <div className="subs-wrap">
                {filteredFeeds.map((f) => {
                  const label = (f.name || hostOf(f.url) || 'R').trim()
                  const initial = label.charAt(0).toUpperCase()
                  const color = feedColor(label)
                  return (
                  <div key={f.id} className="feed-row">
                    <span className="fr-avatar" style={{ background: `color-mix(in srgb, ${color} 16%, transparent)`, color }} aria-hidden="true">
                      {initial}
                    </span>
                    <div className="fr-info">
                      <span className="fr-name">{f.name || f.url}</span>
                      <span className="fr-url-line">
                        <span className="fr-url" title={f.url}>{hostOf(f.url)}</span>
                        <button className="fr-open" type="button" title="在浏览器中打开原地址" onClick={() => void window.capybara.invoke('shell:openExternal', f.url)}>
                          <Icon name="external" size={12} />
                        </button>
                      </span>
                    </div>
                    <span
                      className={`fr-status-pill ${f.error_count > 0 ? 'err' : (f.last_fetched_at ? 'ok' : 'idle')}`}
                      title={f.error_count > 0 ? (f.last_error || '未知错误') : ''}
                    >
                      <span className="fr-status-dot" />
                      {f.error_count > 0 ? '异常' : (f.last_fetched_at ? '正常' : '待抓取')}
                    </span>
                    {f.error_count > 0 && (
                      <span className="feed-err-wrap">
                        <button className="feed-err-info" title="查看错误详情" onClick={() => setErrId(errId === f.id ? null : f.id)}>
                          <Icon name="info" size={14} />
                        </button>
                        {errId === f.id && (
                          <div className="feed-err-pop" onClick={(e) => e.stopPropagation()}>
                            <div className="feed-err-head"><span>抓取错误详情</span><button className="feed-err-x" onClick={() => setErrId(null)}>×</button></div>
                            <div className="feed-err-row"><span className="feed-err-k">源名称</span><span className="feed-err-v">{f.name || f.url}</span></div>
                            <div className="feed-err-row"><span className="feed-err-k">URL</span><span className="feed-err-v feed-err-url">{f.url}</span></div>
                            <div className="feed-err-row"><span className="feed-err-k">失败次数</span><span className="feed-err-v">{f.error_count}</span></div>
                            <div className="feed-err-msg">{f.last_error || '（无具体错误信息）'}</div>
                          </div>
                        )}
                      </span>
                    )}
                    <button className="fr-act-btn" onClick={() => void handleRefresh(f.id)} disabled={refreshingId === f.id} title="立即刷新此源">
                      <Icon name="refresh" size={12} className={refreshingId === f.id ? 'spin' : ''} />
                      <span>{refreshingId === f.id ? '刷新中' : '刷新'}</span>
                    </button>
                    <button
                      className={confirmUnsub === f.id ? 'fr-act-btn unsub-confirm' : 'fr-act-btn unsub-btn'}
                      title={confirmUnsub === f.id ? '再次点击确认取消订阅' : '取消订阅'}
                      onClick={() => handleUnsubscribe(f)}
                      onMouseLeave={() => { if (confirmUnsub === f.id) setConfirmUnsub(null) }}
                    >
                      {confirmUnsub === f.id ? '确认？' : '退订'}
                    </button>
                  </div>
                  )
                })}
              </div>
            )}
          </div>
        </>
      ) : (
        <DiscoverPanel />
      )}
    </div>
  )
}
