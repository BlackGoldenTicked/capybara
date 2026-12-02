import { useState } from 'react'
import { useStore } from '../store'
import { Icon } from './icons'

/** X（Twitter）书签导入：仅支持本地导出文件上传（JSON / CSV / TXT） */
export function TwitterBookmarkManager() {
  const { importTwitterBookmarks, sourceCounts, showToast } = useStore()
  const [importing, setImporting] = useState(false)
  const [fileMsg, setFileMsg] = useState('')
  const localCount = sourceCounts['x_bookmark'] || 0

  const importFile = async () => {
    setImporting(true)
    setFileMsg('选择文件中…')
    try {
      const r = await importTwitterBookmarks()
      if (r.total === 0) {
        setFileMsg('已取消或未解析到有效书签')
        return
      }
      setFileMsg(`导入完成：新增 ${r.added} 条 / 共解析 ${r.total} 条`)
      showToast(`X 书签已更新（新增 ${r.added} 条）`)
    } catch (e) {
      setFileMsg('导入失败：' + (e as Error).message)
    } finally {
      setImporting(false)
    }
  }

  return (
    <div className="set-scroll">
      <div className="set-card">
        <div className="src-head-row">
          <p className="src-label">导入 X 书签文件</p>
          <span className="cur-chip">本地 {localCount} 条</span>
        </div>
        <p className="src-hint">
          上传从 X（Twitter）或第三方插件导出的书签文件，支持 JSON 数组、CSV 或 TXT（包含 <code>url</code> / <code>text</code> / <code>author</code> / <code>created_at</code> 等字段）。导入按推文链接自动去重，已存在的书签不会重复写入。
        </p>
        <div className="src-actions">
          <button className="btn-primary" onClick={() => void importFile()} disabled={importing}>
            <Icon name={importing ? 'refresh' : 'upload'} size={14} className={importing ? 'spin' : ''} />
            {' '}{importing ? '导入中…' : '选择文件导入'}
          </button>
          {fileMsg && <span className="src-hint src-grow">{fileMsg}</span>}
        </div>
      </div>
    </div>
  )
}
