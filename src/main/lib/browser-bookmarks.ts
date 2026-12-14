/**
 * 本机浏览器与 Profile 收藏夹自动扫描 & 解析模块
 * 支持自动发现系统已安装的 Chromium 系浏览器（Chrome / Chrome Beta / Chrome Canary /
 * Edge / Brave / Arc / Vivaldi / Chromium / Opera / Dia / Comet 等）及其全部 Profile，
 * 直接读取明文 Bookmarks JSON 文件，无需手动导出 bookmarks.html。
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { ParsedBookmark } from './bookmark-parser'

export interface BrowserProfileInfo {
  id: string
  browserId: string
  browserName: string
  profileDir: string
  profileName: string
  accountEmail: string
  bookmarksPath: string
  bookmarkCount: number
  folderCount: number
  updatedAt: string
}

interface BrowserSpec {
  id: string
  name: string
  /** 相对于各平台用户数据根路径的相对路径 */
  darwin?: string[]
  win32?: string[]
  linux?: string[]
}

const BROWSER_SPECS: BrowserSpec[] = [
  {
    id: 'chrome',
    name: 'Google Chrome',
    darwin: ['Google', 'Chrome'],
    win32: ['Google', 'Chrome', 'User Data'],
    linux: ['google-chrome']
  },
  {
    id: 'chrome-beta',
    name: 'Google Chrome Beta',
    darwin: ['Google', 'Chrome Beta'],
    win32: ['Google', 'Chrome Beta', 'User Data'],
    linux: ['google-chrome-beta']
  },
  {
    id: 'chrome-canary',
    name: 'Google Chrome Canary',
    darwin: ['Google', 'Chrome Canary'],
    win32: ['Google', 'Chrome SxS', 'User Data']
  },
  {
    id: 'edge',
    name: 'Microsoft Edge',
    darwin: ['Microsoft Edge'],
    win32: ['Microsoft', 'Edge', 'User Data'],
    linux: ['microsoft-edge']
  },
  {
    id: 'arc',
    name: 'Arc',
    darwin: ['Arc', 'User Data'],
    win32: ['Packages', 'TheBrowserCompany.Arc_ttt1ap7aakyb4', 'LocalCache', 'Local', 'Arc', 'User Data']
  },
  {
    id: 'brave',
    name: 'Brave',
    darwin: ['BraveSoftware', 'Brave-Browser'],
    win32: ['BraveSoftware', 'Brave-Browser', 'User Data'],
    linux: ['BraveSoftware', 'Brave-Browser']
  },
  {
    id: 'vivaldi',
    name: 'Vivaldi',
    darwin: ['Vivaldi'],
    win32: ['Vivaldi', 'User Data'],
    linux: ['vivaldi']
  },
  {
    id: 'chromium',
    name: 'Chromium',
    darwin: ['Chromium'],
    win32: ['Chromium', 'User Data'],
    linux: ['chromium']
  },
  {
    id: 'dia',
    name: 'Dia',
    darwin: ['Dia', 'User Data']
  },
  {
    id: 'comet',
    name: 'Comet',
    darwin: ['Comet']
  },
  {
    id: 'opera',
    name: 'Opera',
    darwin: ['com.operasoftware.Opera'],
    win32: ['Opera Software', 'Opera Stable'],
    linux: ['opera']
  }
]

interface ChromiumBookmarkNode {
  type?: 'folder' | 'url' | string
  name?: string
  url?: string
  date_added?: string | number
  children?: ChromiumBookmarkNode[]
}

interface ChromiumBookmarksFile {
  roots?: Record<string, ChromiumBookmarkNode | undefined>
}

interface LocalStateInfo {
  profile?: {
    info_cache?: Record<string, { name?: string; user_name?: string; gaia_name?: string }>
  }
}

/** 获取当前平台下指定浏览器的用户数据目录 */
function getBrowserDataDir(spec: BrowserSpec): string | null {
  const home = os.homedir()
  if (process.platform === 'darwin' && spec.darwin) {
    return path.join(home, 'Library', 'Application Support', ...spec.darwin)
  }
  if (process.platform === 'win32' && spec.win32) {
    const localAppData = process.env.LOCALAPPDATA || path.join(home, 'AppData', 'Local')
    return path.join(localAppData, ...spec.win32)
  }
  if (process.platform === 'linux' && spec.linux) {
    const configHome = process.env.XDG_CONFIG_HOME || path.join(home, '.config')
    return path.join(configHome, ...spec.linux)
  }
  return null
}

/** Chromium WebKit 时间戳（1601-01-01 起的微秒数）→ Unix 秒 */
function webkitTimeToUnixSec(raw: string | number | undefined): number {
  if (raw === undefined || raw === null || raw === '') return 0
  const n = Number(raw)
  if (!Number.isFinite(n) || n <= 0) return 0
  // 11644473600 = 1601-01-01 到 1970-01-01 的秒数差
  const sec = Math.floor(n / 1_000_000 - 11_644_473_600)
  return sec > 0 ? sec : 0
}

const ROOT_LABELS: Record<string, string> = {
  bookmark_bar: '书签栏',
  other: '其他书签',
  synced: '移动设备书签'
}

/**
 * 解析 Chromium Bookmarks JSON 文件为统一的 ParsedBookmark[]。
 * prefixFolder 可选：传入后所有书签将归入该顶层文件夹下（便于区分多浏览器/多 Profile）。
 */
export function parseChromiumBookmarks(filePath: string, prefixFolder?: string): {
  bookmarks: ParsedBookmark[]
  failed: number
  folderCount: number
} {
  const raw = fs.readFileSync(filePath, 'utf-8')
  const json = JSON.parse(raw) as ChromiumBookmarksFile
  const roots = json?.roots
  if (!roots || typeof roots !== 'object') return { bookmarks: [], folderCount: 0, failed: 0 }

  const bookmarks: ParsedBookmark[] = []
  let failed = 0
  let folderCount = 0
  const basePath = prefixFolder?.trim() ? [prefixFolder.trim()] : []

  const walk = (node: ChromiumBookmarkNode, currentPath: string[]) => {
    if (!node || typeof node !== 'object') return
    if (node.type === 'url') {
      const url = (node.url || '').trim()
      if (!url || !/^https?:\/\//i.test(url)) { failed++; return }
      bookmarks.push({
        title: (node.name || '').trim() || url,
        url,
        icon: '',
        addDate: webkitTimeToUnixSec(node.date_added),
        folderPath: currentPath
      })
      return
    }
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (child?.type === 'folder') {
          const folderTitle = (child.name || '').trim()
          const nextPath = folderTitle ? [...currentPath, folderTitle] : currentPath
          if (folderTitle) folderCount++
          walk(child, nextPath)
        } else {
          walk(child, currentPath)
        }
      }
    }
  }

  // 按固定顺序处理三个主要根节点，兼容其他自定义根节点
  const orderedKeys = ['bookmark_bar', 'other', 'synced']
  const allKeys = [...orderedKeys, ...Object.keys(roots).filter((k) => !orderedKeys.includes(k))]

  for (const key of allKeys) {
    const rootNode = roots[key]
    if (!rootNode || !Array.isArray(rootNode.children) || rootNode.children.length === 0) continue
    const rootName = (rootNode.name || '').trim() || ROOT_LABELS[key] || key
    folderCount++
    walk(rootNode, [...basePath, rootName])
  }

  return { bookmarks, folderCount, failed }
}

/** 扫描当前系统已安装的浏览器及各 Profile 的收藏夹信息 */
export function detectSystemBrowserProfiles(): BrowserProfileInfo[] {
  const results: BrowserProfileInfo[] = []

  for (const spec of BROWSER_SPECS) {
    const dataDir = getBrowserDataDir(spec)
    if (!dataDir || !fs.existsSync(dataDir)) continue

    // 读取 Local State 中的 profile.info_cache，拿到人类可读的 Profile 名称与关联账号
    let infoCache: Record<string, { name?: string; user_name?: string; gaia_name?: string }> = {}
    try {
      const lsPath = path.join(dataDir, 'Local State')
      if (fs.existsSync(lsPath)) {
        const ls = JSON.parse(fs.readFileSync(lsPath, 'utf-8')) as LocalStateInfo
        infoCache = ls?.profile?.info_cache || {}
      }
    } catch { /* Local State 不可读或不存在时降级用目录名 */ }

    // 收集候选 Profile 目录：info_cache 中的 key + 目录扫描（覆盖 Default / Profile N / Opera 根路径）
    const candidateDirs = new Set<string>(Object.keys(infoCache))
    try {
      for (const ent of fs.readdirSync(dataDir, { withFileTypes: true })) {
        if (ent.isDirectory()) {
          if (ent.name === 'Default' || /^Profile \d+$/i.test(ent.name) || fs.existsSync(path.join(dataDir, ent.name, 'Bookmarks'))) {
            candidateDirs.add(ent.name)
          }
        }
      }
    } catch { /* ignore */ }

    // Opera 等浏览器有时直接把 Bookmarks 放在 dataDir 根目录
    if (fs.existsSync(path.join(dataDir, 'Bookmarks'))) {
      candidateDirs.add('.')
    }

    for (const dirName of candidateDirs) {
      const bmPath = dirName === '.' ? path.join(dataDir, 'Bookmarks') : path.join(dataDir, dirName, 'Bookmarks')
      if (!fs.existsSync(bmPath)) continue
      try {
        const stat = fs.statSync(bmPath)
        if (!stat.isFile()) continue
        const { bookmarks, folderCount } = parseChromiumBookmarks(bmPath)
        const meta = infoCache[dirName]
        const displayName = (meta?.name || '').trim() || (dirName === '.' ? '默认配置' : dirName)
        const accountEmail = (meta?.user_name || meta?.gaia_name || '').trim()
        results.push({
          id: `${spec.id}:${dirName}`,
          browserId: spec.id,
          browserName: spec.name,
          profileDir: dirName,
          profileName: displayName,
          accountEmail,
          bookmarksPath: bmPath,
          bookmarkCount: bookmarks.length,
          folderCount,
          updatedAt: stat.mtime.toISOString()
        })
      } catch { /* 跳过损坏或无权读取的 Bookmarks 文件 */ }
    }
  }

  // 按浏览器顺序 + 书签数量降序排列（有书签的排前面）
  return results.sort((a, b) => {
    const ai = BROWSER_SPECS.findIndex((s) => s.id === a.browserId)
    const bi = BROWSER_SPECS.findIndex((s) => s.id === b.browserId)
    if (ai !== bi) return ai - bi
    return b.bookmarkCount - a.bookmarkCount
  })
}
