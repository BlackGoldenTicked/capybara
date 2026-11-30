import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { Icon } from './icons'

/** X 登录 / 书签导入：内置窗口登录（独立会话分区），登录后可在会话内抓取书签，无需官方付费 API */
export function TwitterBookmarkManager() {
  const { importTwitterBookmarks, xStatus, loginX, logoutX, importXBookmarks, showToast } = useStore()
  const [loggedIn, setLoggedIn] = useState(false)
  const [handle, setHandle] = useState('')
  const [busy, setBusy] = useState<'' | 'login' | 'import'>('')
  const [msg, setMsg] = useState('')
  const [fileMsg, setFileMsg] = useState('')

  useEffect(() => {
    void xStatus().then((r) => { setLoggedIn(Boolean(r?.loggedIn)); setHandle(r?.handle || '') })
    // 订阅主进程的登录/抓取进度
    window.capybara.onXProgress((p) => {
      if (p.phase === 'login') setMsg('请在弹出窗口完成 X 登录…')
      else if (p.phase === 'loading') setMsg('正在打开书签页…')
      else if (p.phase === 'scroll') setMsg(`正在收集书签… 已获取 ${p.count} 条`)
      else if (p.phase === 'saving') setMsg(`正在写入 ${p.count} 条书签…`)
    })
  }, [])

  const doLogin = async () => {
    setBusy('login')
    setMsg('请在弹出窗口完成 X 登录…')
    try {
      const r = await loginX()
      setLoggedIn(true)
      setHandle(r?.handle || '')
      setMsg(r?.handle ? `已登录为 @${r.handle}` : '登录成功')
      showToast('X 登录成功')
    } catch (e) {
      setMsg('登录失败：' + (e as Error).message)
    } finally {
      setBusy('')
    }
  }

  const doLogout = async () => {
    await logoutX()
    setLoggedIn(false)
    setHandle('')
    setMsg('已退出登录，本地会话已清除')
  }

  const doImport = async () => {
    setBusy('import')
    setMsg('准备中…')
    try {
      const r = await importXBookmarks()
      setMsg(`导入完成：新增 ${r.added} / 收集 ${r.total} 条书签`)
      showToast('X 书签已更新')
      const s = await xStatus()
      setLoggedIn(Boolean(s?.loggedIn))
      setHandle(s?.handle || '')
    } catch (e) {
      setMsg('导入失败：' + (e as Error).message)
    } finally {
      setBusy('')
    }
  }

  const importFile = async () => {
    setFileMsg('选择文件中…')
    try {
      const r = await importTwitterBookmarks()
      if (r.total === 0) { setFileMsg('已取消或未选择文件'); return }
      setFileMsg(`导入完成：新增 ${r.added} / 共 ${r.total} 条`)
      showToast('X 书签已更新')
    } catch (e) { setFileMsg('失败：' + (e as Error).message) }
  }

  const anyBusy = busy !== ''

  return (
    <div className="set-scroll">
      <div className="set-card">
        <p className="src-label">登录 X</p>
        <p className="src-hint">使用应用内置窗口登录 X，登录会话仅保存在本机（独立分区），用于读取你自己的书签，不经过任何第三方服务器。</p>
        <div className="src-field src-actions-field">
          <label>{loggedIn ? (handle ? `@${handle}` : '已登录') : '未登录'}</label>
          <div className="src-actions">
            <button onClick={() => void doLogin()} disabled={anyBusy}>{busy === 'login' ? '等待登录…' : loggedIn ? '重新登录' : '登录 X'}</button>
            <button onClick={() => void doLogout()} disabled={anyBusy || !loggedIn}>退出登录</button>
            <span className="src-hint src-grow">{loggedIn ? '✓ 已登录（可导入书签）' : '登录后即可导入书签'}</span>
          </div>
        </div>
      </div>

      <div className="set-card">
        <p className="src-label">导入书签</p>
        <p className="src-hint">登录后自动打开书签页并按滚动分页收集（上限 1500 条），按推文链接去重，已有的不会重复写入。X 未提供免费的书签开放接口，因此此路径依赖页面结构，改版后可能需更新。</p>
        <div className="src-field src-actions-field">
          <div aria-hidden="true" />
          <div className="src-actions">
            <button onClick={() => void doImport()} disabled={anyBusy}><Icon name="twitter" size={14} /> {busy === 'import' ? '导入中…' : '登录并导入书签'}</button>
            <span className="src-hint src-grow">{msg}</span>
          </div>
        </div>
      </div>

      <div className="set-card">
        <p className="src-label">导入书签文件（备选）</p>
        <p className="src-hint">支持 JSON 数组或 CSV（含 url / text / author / created_at 等字段）。适合已有 X 数据导出文件的场景。</p>
        <div className="src-actions">
          <button onClick={() => void importFile()} disabled={anyBusy}><Icon name="upload" size={14} /> 选择文件导入</button>
          <span className="src-hint src-grow">{fileMsg}</span>
        </div>
      </div>
    </div>
  )
}
