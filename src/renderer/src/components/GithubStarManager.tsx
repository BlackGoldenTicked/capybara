import { useCallback, useEffect, useRef, useState } from 'react'
import { useStore } from '../store'
import type { GithubConfig, GithubRateLimit, GithubSyncProgress } from '../env'
import { Icon } from './icons'
import { pressBtn } from '../lib/press'

function formatSyncTime(iso: string): string {
  if (!iso) return '从未同步'
  try {
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return '从未同步'
    return d.toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
  } catch { return '从未同步' }
}

export function GithubStarManager() {
  const { fetchGithubStars, ghSyncing, sourceCounts, load, showToast } = useStore()
  const [config, setConfig] = useState<GithubConfig | null>(null)
  const [autoSync, setAutoSync] = useState(true)
  const [tokenInput, setTokenInput] = useState('')
  const [savingToken, setSavingToken] = useState(false)
  const [verifying, setVerifying] = useState(false)
  const [rateLimit, setRateLimit] = useState<GithubRateLimit | null>(null)
  const [ghMsg, setGhMsg] = useState('')
  const [ghErr, setGhErr] = useState('')
  const [progress, setProgress] = useState<GithubSyncProgress | null>(null)
  const [confirmClear, setConfirmClear] = useState(false)

  const progressCb = useRef<(p: GithubSyncProgress) => void>(() => {})
  progressCb.current = (p) => setProgress(p)

  const reloadConfig = useCallback(async () => {
    const cfg = await window.capybara.invoke('github:config') as GithubConfig
    setConfig(cfg)
    setAutoSync(cfg.autoSync)
    if (cfg.lastSyncError) setGhErr(cfg.lastSyncError)
  }, [])

  useEffect(() => {
    void reloadConfig()
    const off = window.capybara.onGithubProgress((p) => progressCb.current(p))
    return () => off()
  }, [reloadConfig])

  const toggleAutoSync = async () => {
    const next = !autoSync
    setAutoSync(next)
    const cfg = await window.capybara.invoke('github:saveConfig', { autoSync: next }) as GithubConfig
    setConfig(cfg)
    showToast(next ? '已开启启动自动同步 GitHub ★' : '已关闭启动自动同步 GitHub ★')
  }

  const runSync = async (mode: 'incremental' | 'full') => {
    if (!config?.hasToken) {
      setGhErr('请先配置 GitHub 访问凭证（Token）')
      return
    }
    setGhErr('')
    setGhMsg(mode === 'full' ? '正在全量同步 Star…' : '正在增量同步 Star…')
    setProgress(null)
    try {
      const r = await fetchGithubStars(mode)
      if (r.rateLimit) setRateLimit(r.rateLimit)
      setGhMsg(
        r.added > 0
          ? `同步完成（${r.mode === 'full' ? '全量' : '增量'}）：扫描 ${r.total} 条，新增 ${r.added} 条${r.updated > 0 ? `，更新 ${r.updated} 条` : ''}`
          : r.updated > 0
            ? `同步完成：扫描 ${r.total} 条，更新 ${r.updated} 条仓库信息`
            : `已是最新（扫描 ${r.total} 条，无新增）`
      )
      await reloadConfig()
    } catch (e) {
      setGhErr((e as Error).message || '同步失败')
      setGhMsg('')
      await reloadConfig()
    } finally {
      setProgress(null)
    }
  }

  const saveToken = async () => {
    const trimmed = tokenInput.trim()
    setSavingToken(true)
    setGhErr('')
    setGhMsg(trimmed ? '正在校验并加密保存访问凭证…' : '正在清除访问凭证…')
    try {
      const r = await window.capybara.invoke('github:setToken', trimmed) as {
        has: boolean; valid: boolean; cleared?: boolean; login?: string; error?: string; rateLimit?: GithubRateLimit
      }
      if (r.rateLimit) setRateLimit(r.rateLimit)
      if (!r.valid) {
        setGhErr(r.error || 'Token 校验失败')
        setGhMsg('')
        return
      }
      setTokenInput('')
      await reloadConfig()
      if (r.cleared) {
        setRateLimit(null)
        setGhMsg('已清除访问凭证')
        showToast('已清除 GitHub 访问凭证')
      } else {
        setGhMsg(`凭证有效并已加密保存${r.login ? `（@${r.login}）` : ''}`)
        showToast(`GitHub 凭证已保存${r.login ? `（@${r.login}）` : ''}`)
      }
    } catch (e) {
      setGhErr((e as Error).message || '保存访问凭证失败')
      setGhMsg('')
    } finally {
      setSavingToken(false)
    }
  }

  const checkTokenQuota = async () => {
    setVerifying(true)
    setGhErr('')
    try {
      const r = await window.capybara.invoke('github:verifyToken') as {
        valid: boolean; login?: string; rateLimit?: GithubRateLimit; error?: string
      }
      if (r.rateLimit) setRateLimit(r.rateLimit)
      if (!r.valid) {
        setGhErr(r.error || '访问凭证无效或已过期')
      } else {
        setGhMsg(`凭证有效（@${r.login}）${r.rateLimit ? ` · 剩余额度 ${r.rateLimit.remaining} / ${r.rateLimit.limit}` : ''}`)
        await reloadConfig()
      }
    } catch (e) {
      setGhErr((e as Error).message || '校验失败')
    } finally {
      setVerifying(false)
    }
  }

  const clearStars = async () => {
    const r = await window.capybara.invoke('github:clearStars') as { removed: number }
    setConfirmClear(false)
    await load()
    await reloadConfig()
    setGhErr('')
    setGhMsg(`已清空本地 ${r.removed} 条 GitHub ★ 数据`)
    showToast(`已清空 ${r.removed} 条 GitHub ★`)
  }

  const hasToken = Boolean(config?.hasToken)
  const localCount = sourceCounts['github'] || 0

  return (
    <div className="set-scroll">
      {/* 1. 访问凭证（Token） */}
      <div className="set-card">
        <div className="src-head-row">
          <p className="src-label">访问凭证（Personal Access Token）</p>
          <span className="cur-chip">
            {hasToken
              ? `已授权${config?.authLogin ? ` @${config.authLogin}` : ''}${rateLimit ? ` · ${rateLimit.remaining}/${rateLimit.limit}` : ''}`
              : '未配置'}
          </span>
        </div>
        <p className="src-hint">
          通过 Personal Access Token 同步当前 GitHub 账号的 Star（含私有仓库，5000 次/小时）。可在{' '}
          <a href="https://github.com/settings/tokens?type=beta" target="_blank" rel="noreferrer">GitHub Token 设置</a>{' '}
          创建（Fine-grained Token 默认公开只读或 Classic Token 勾选只读即可）。保存前会自动校验有效性并通过系统钥匙串加密存储。
        </p>

        <div className="src-field">
          <label htmlFor="github-token">访问凭证</label>
          <input
            id="github-token"
            type="password"
            placeholder={hasToken ? '已加密保存（输入新 Token 替换，留空点击清除）' : 'ghp_... 或 github_pat_...'}
            value={tokenInput}
            onChange={(e) => setTokenInput(e.target.value)}
          />
        </div>
        <div className="src-field src-actions-field">
          <div aria-hidden="true" />
          <div className="src-actions" style={{ flexWrap: 'wrap' }}>
            <button onClick={() => void saveToken()} disabled={savingToken || (!hasToken && !tokenInput.trim())}>
              {savingToken ? '校验中…' : (tokenInput.trim() ? '校验并保存凭证' : (hasToken ? '清除凭证' : '校验并保存凭证'))}
            </button>
            {hasToken && (
              <button onClick={() => void checkTokenQuota()} disabled={verifying}>
                {verifying ? '检测中…' : '检测凭证与额度'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* 2. GitHub Star 同步 */}
      <div className="set-card">
        <div className="src-head-row">
          <p className="src-label">GitHub Star 同步</p>
          <span className="cur-chip">
            本地 {localCount} 条 · {formatSyncTime(config?.lastSyncAt || '')}
          </span>
        </div>
        <p className="src-hint">
          按 Star 时间倒序拉取仓库元数据与 README。增量同步仅拉取最新新增的 Star（已缓存的 README 不会被覆盖）；首次拉取或中途中断时会自动补齐全部历史 Star。
        </p>

        <label className="switch-row" style={{ marginTop: 6, marginBottom: 10 }}>
          <span>启动应用与「全部刷新」时自动增量同步</span>
          <button
            className={`switch ${autoSync ? 'on' : ''}`}
            role="switch"
            aria-checked={autoSync}
            {...pressBtn(() => void toggleAutoSync())}
          >
            <span className="knob" />
          </button>
        </label>

        <div className="src-field src-actions-field">
          <div aria-hidden="true" />
          <div className="src-actions" style={{ flexWrap: 'wrap' }}>
            <button onClick={() => void runSync('incremental')} disabled={ghSyncing || !hasToken}>
              <Icon name={ghSyncing ? 'refresh' : 'github'} size={14} className={ghSyncing ? 'spin' : ''} />
              {' '}{ghSyncing ? '同步中…' : '增量同步'}
            </button>
            <button onClick={() => void runSync('full')} disabled={ghSyncing || !hasToken} title="从第 1 页重新扫描全部 Star，刷新仓库 star 数/描述并补全漏拉项">
              全量重新同步
            </button>
            {localCount > 0 && (
              confirmClear ? (
                <>
                  <button onClick={() => void clearStars()} disabled={ghSyncing} style={{ color: 'var(--color-text-warning, #d9534f)' }}>
                    确认清空 ({localCount})
                  </button>
                  <button onClick={() => setConfirmClear(false)}>取消</button>
                </>
              ) : (
                <button onClick={() => setConfirmClear(true)} disabled={ghSyncing} title="清空本地已同步的 GitHub ★（切换账号或重建数据时可用）">
                  清空本地数据
                </button>
              )
            )}
          </div>
        </div>

        {!hasToken && !ghErr && (
          <p className="src-hint" style={{ marginTop: 8 }}>请先在上方配置并保存访问凭证后再执行同步。</p>
        )}
        {ghSyncing && progress && (
          <p className="src-hint" style={{ marginTop: 8 }}>
            {progress.mode === 'full' ? '全量同步中' : '增量同步中'}… 第 {progress.page} 页，已扫描 {progress.fetched} 条，新增 {progress.added} 条
          </p>
        )}
        {!ghSyncing && ghMsg && <p className="src-hint" style={{ marginTop: 8 }}>{ghMsg}</p>}
        {ghErr && <p className="src-warn" style={{ marginTop: 8 }}>{ghErr}</p>}
      </div>
    </div>
  )
}
