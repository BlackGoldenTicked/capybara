/**
 * 阅读正文配色主题（专为长文阅读设计的 6 套纸感 / 护眼预设，替代原 30 套 IDE 代码主题）。
 * 支持与当前亮/暗模式自动适配，同时保留自定义 JSON 导入能力。
 */

export interface ReadingTheme {
  id: string
  name: string
  /** 'dark' | 'light' */
  mode: 'dark' | 'light'
  colors: Record<string, string>
}

export const READING_THEMES: ReadingTheme[] = [
  // ===== 亮色纸感主题 =====
  {
    id: 'sepia',
    name: '暖纸 Sepia',
    mode: 'light',
    colors: {
      '--rt-bg': '#f8f4ea',
      '--rt-fg': '#342c24',
      '--rt-heading': '#1f1812',
      '--rt-link': '#8a5a2b',
      '--rt-meta': '#7e7060',
      '--rt-blockquote-bg': '#efe9da',
      '--rt-blockquote-border': '#b08956',
      '--rt-blockquote-fg': '#5c4f41',
      '--rt-code-bg': '#eee7d6',
      '--rt-code-fg': '#3d3126',
      '--rt-table-border': '#ddd3be',
      '--rt-th-bg': '#efe9da',
      '--rt-hr': '#dfd5c0',
      '--rt-img-bg': '#efe9da'
    }
  },
  {
    id: 'parchment',
    name: '象牙米白',
    mode: 'light',
    colors: {
      '--rt-bg': '#f4f2ee',
      '--rt-fg': '#2a2926',
      '--rt-heading': '#181715',
      '--rt-link': '#3b649c',
      '--rt-meta': '#6e6a63',
      '--rt-blockquote-bg': '#eae7e1',
      '--rt-blockquote-border': '#9e9588',
      '--rt-blockquote-fg': '#524e47',
      '--rt-code-bg': '#ece9e3',
      '--rt-code-fg': '#2b2925',
      '--rt-table-border': '#dcd8d0',
      '--rt-th-bg': '#eae7e1',
      '--rt-hr': '#dfdacf',
      '--rt-img-bg': '#eae7e1'
    }
  },
  {
    id: 'pure-white',
    name: '素白极简',
    mode: 'light',
    colors: {
      '--rt-bg': '#ffffff',
      '--rt-fg': '#222426',
      '--rt-heading': '#111315',
      '--rt-link': '#1a62c4',
      '--rt-meta': '#6b7280',
      '--rt-blockquote-bg': '#f6f7f9',
      '--rt-blockquote-border': '#cbd5e1',
      '--rt-blockquote-fg': '#4b5563',
      '--rt-code-bg': '#f3f4f6',
      '--rt-code-fg': '#1f2937',
      '--rt-table-border': '#e5e7eb',
      '--rt-th-bg': '#f6f7f9',
      '--rt-hr': '#e5e7eb',
      '--rt-img-bg': '#f6f7f9'
    }
  },

  // ===== 暗色护眼主题 =====
  {
    id: 'soft-ink',
    name: '柔墨暗',
    mode: 'dark',
    colors: {
      '--rt-bg': '#1c1d1e',
      '--rt-fg': '#d4d4cf',
      '--rt-heading': '#ecece6',
      '--rt-link': '#7aa2f7',
      '--rt-meta': '#8a8b87',
      '--rt-blockquote-bg': '#252627',
      '--rt-blockquote-border': '#5c78b8',
      '--rt-blockquote-fg': '#a9aaa4',
      '--rt-code-bg': '#262729',
      '--rt-code-fg': '#d8d8d3',
      '--rt-table-border': '#333537',
      '--rt-th-bg': '#252627',
      '--rt-hr': '#333537',
      '--rt-img-bg': '#252627'
    }
  },
  {
    id: 'slate-night',
    name: '深岩夜读',
    mode: 'dark',
    colors: {
      '--rt-bg': '#171c24',
      '--rt-fg': '#cdd5e0',
      '--rt-heading': '#e8eef7',
      '--rt-link': '#79b2f5',
      '--rt-meta': '#7e8ca0',
      '--rt-blockquote-bg': '#1f2631',
      '--rt-blockquote-border': '#5282bd',
      '--rt-blockquote-fg': '#9facbf',
      '--rt-code-bg': '#1f2631',
      '--rt-code-fg': '#d5dde8',
      '--rt-table-border': '#2d3645',
      '--rt-th-bg': '#1f2631',
      '--rt-hr': '#2d3645',
      '--rt-img-bg': '#1f2631'
    }
  },
  {
    id: 'oled-black',
    name: '纯黑 OLED',
    mode: 'dark',
    colors: {
      '--rt-bg': '#0b0c0d',
      '--rt-fg': '#c9cbc8',
      '--rt-heading': '#e5e7e4',
      '--rt-link': '#8ab4f8',
      '--rt-meta': '#7a7e7b',
      '--rt-blockquote-bg': '#151719',
      '--rt-blockquote-border': '#5b7ab3',
      '--rt-blockquote-fg': '#9ca09d',
      '--rt-code-bg': '#16181a',
      '--rt-code-fg': '#cfd1ce',
      '--rt-table-border': '#26292c',
      '--rt-th-bg': '#151719',
      '--rt-hr': '#26292c',
      '--rt-img-bg': '#151719'
    }
  }
]

/** 特殊 ID：跟随 UI 界面配色 */
export const FOLLOW_UI_ID = '__follow_ui__'

/** 默认阅读配色 ID */
export const DEFAULT_READING_THEME_ID = FOLLOW_UI_ID

// ==================== 用户自定义配色管理（localStorage 持久化） ====================

const CUSTOM_THEMES_KEY = 'capybara:custom-reading-themes'

/** 加载全部用户自定义阅读配色 */
export function loadCustomReadingThemes(): ReadingTheme[] {
  try {
    const raw = localStorage.getItem(CUSTOM_THEMES_KEY)
    if (!raw) return []
    const arr = JSON.parse(raw)
    if (!Array.isArray(arr)) return []
    return arr.filter((t): t is ReadingTheme =>
      t && typeof t.id === 'string' && typeof t.name === 'string' &&
      (t.mode === 'dark' || t.mode === 'light') && t.colors && typeof t.colors === 'object'
    )
  } catch { return [] }
}

/** 保存自定义阅读配色列表到 localStorage */
export function saveCustomReadingThemes(themes: ReadingTheme[]): void {
  try {
    localStorage.setItem(CUSTOM_THEMES_KEY, JSON.stringify(themes))
  } catch { /* 配额忽略 */ }
}

/** 添加或更新一个自定义配色 */
export function upsertCustomReadingTheme(theme: ReadingTheme): ReadingTheme[] {
  const list = loadCustomReadingThemes()
  const idx = list.findIndex((t) => t.id === theme.id)
  if (idx >= 0) list[idx] = theme
  else list.push(theme)
  saveCustomReadingThemes(list)
  return list
}

/** 删除一个自定义配色 */
export function deleteCustomReadingTheme(id: string): ReadingTheme[] {
  const list = loadCustomReadingThemes().filter((t) => t.id !== id)
  saveCustomReadingThemes(list)
  return list
}

/** 获取所有阅读配色（内置 6 套 + 用户自定义） */
export function getAllReadingThemes(): ReadingTheme[] {
  return [...READING_THEMES, ...loadCustomReadingThemes()]
}

/** 按 ID 查找阅读配色（先查内置，再查自定义） */
export function getReadingThemeById(id: string): ReadingTheme | undefined {
  return READING_THEMES.find((t) => t.id === id) ?? loadCustomReadingThemes().find((t) => t.id === id)
}
