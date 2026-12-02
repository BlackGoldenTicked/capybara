/**
 * Capybara 外观 / 配色 / 主题与阅读排版系统
 *
 * - 主题模式：跟随系统 / 亮色 / 暗色（通过 html.dark 切换）
 * - UI 配色：6 套精选预设（默认松石纸白 + 5 套高审美色板）
 * - 字体分离：界面字体（--font-ui）保持原生清晰；阅读正文字体（--font-reading）独立支持无衬线 / 优雅衬线 / 极客等宽 / 自定义系统字体
 * - 阅读排版：支持实时调节字号缩放、行距（1.55 / 1.75 / 1.95）、正文栏宽（620 / 720 / 840px）与 6 套纸感阅读配色
 */

import { getReadingThemeById, FOLLOW_UI_ID } from './reading-themes'

export type ThemeMode = 'system' | 'light' | 'dark'
export type ColorThemeKey =
  | 'azure' | 'claude' | 'ocean' | 'snow-cinnabar' | 'vibrant'
  | 'sunset-rose' | 'forest-pine' | 'lavender-dusk' | 'honey-amber' | 'mist-slate'
  | 'coral-warm'
export type FontWeight = 'thin' | 'normal' | 'bold'
export type ReadingFontPreset = 'system' | 'serif' | 'mono' | 'custom'
export type ReadingLineHeight = 'compact' | 'normal' | 'relaxed'
export type ReadingWidth = 'narrow' | 'medium' | 'wide'

/** 系统默认 UI 字体栈 */
export const DEFAULT_UI_STACK = "-apple-system, BlinkMacSystemFont, 'SF Pro Text', 'PingFang SC', 'Hiragino Sans GB', 'Microsoft YaHei', sans-serif"

/** 优雅衬线阅读字体栈 */
export const SERIF_READING_STACK = "'Songti SC', 'Noto Serif SC', 'Source Han Serif SC', 'STSong', Georgia, 'Times New Roman', serif"

/** 等宽字体栈 */
export const DEFAULT_MONO_STACK = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, 'Liberation Mono', monospace"

export interface Appearance {
  theme: ThemeMode
  colorTheme: ColorThemeKey | 'none'
  /** 自定义字体族名（用于阅读自定义字体或兼容旧设置） */
  fontFamily: string
  /** 字号缩放 0.7–2.0 */
  fontScale: number
  /** 字重：细(350) / 常规(400) */
  fontWeight: FontWeight
  /** 阅读正文配色主题 ID；`__follow_ui__` 表示跟随 UI 界面配色 */
  readingTheme: string
  /** 阅读正文字体预设（与 UI 字体分离） */
  readingFont: ReadingFontPreset
  /** 阅读正文行距 */
  readingLineHeight: ReadingLineHeight
  /** 阅读正文栏宽 */
  readingWidth: ReadingWidth
}

export const SETTING_KEYS = {
  theme: 'theme',
  colorTheme: 'color_theme',
  fontFamily: 'font_family',
  fontScale: 'font_scale',
  fontWeight: 'font_weight',
  readingTheme: 'reading_theme',
  readingFont: 'reading_font',
  readingLineHeight: 'reading_line_height',
  readingWidth: 'reading_width'
} as const

export const DEFAULT_APPEARANCE: Appearance = {
  theme: 'system',
  colorTheme: 'none',
  fontFamily: '',
  fontScale: 1,
  fontWeight: 'normal',
  readingTheme: FOLLOW_UI_ID,
  readingFont: 'system',
  readingLineHeight: 'normal',
  readingWidth: 'medium'
}

export const THEME_OPTIONS: Array<{ key: ThemeMode; label: string }> = [
  { key: 'system', label: '跟随系统' },
  { key: 'light', label: '亮色' },
  { key: 'dark', label: '暗色' }
]

/** 精选 UI 颜色主题（5 套 + 默认松石纸白 = 6 套），保留所有历史 key 兼容 themes.css */
export const COLOR_THEMES: Array<{ key: ColorThemeKey; label: string; preview: string }> = [
  { key: 'claude', label: '陶土暖', preview: 'linear-gradient(135deg,#d97757,#faf9f5)' },
  { key: 'azure', label: '晴空蓝', preview: 'linear-gradient(135deg,#0a64d6,#7fc3ff)' },
  { key: 'ocean', label: '碧海青', preview: 'linear-gradient(135deg,#0b6a9e,#7dd3fc)' },
  { key: 'forest-pine', label: '松林翠', preview: 'linear-gradient(135deg,#15803d,#86efac)' },
  { key: 'mist-slate', label: '雾灰岩', preview: 'linear-gradient(135deg,#475569,#cbd5e1)' }
]

/** 兼容历史已选主题 key */
export const KNOWN_COLOR_THEME_KEYS = new Set<string>([
  'azure', 'claude', 'ocean', 'snow-cinnabar', 'vibrant',
  'sunset-rose', 'forest-pine', 'lavender-dusk', 'honey-amber', 'mist-slate', 'coral-warm'
])

export const READING_FONT_OPTIONS: Array<{ key: ReadingFontPreset; label: string }> = [
  { key: 'system', label: '无衬线' },
  { key: 'serif', label: '衬线体' },
  { key: 'mono', label: '等宽' },
  { key: 'custom', label: '自定义' }
]

export const READING_LINE_HEIGHT_MAP: Record<ReadingLineHeight, number> = {
  compact: 1.55,
  normal: 1.75,
  relaxed: 1.95
}

export const READING_WIDTH_MAP: Record<ReadingWidth, string> = {
  narrow: '620px',
  medium: '720px',
  wide: '860px'
}

const FONT_WEIGHTS: Record<FontWeight, number> = { thin: 350, normal: 400, bold: 400 }
export const FONT_WEIGHT_VALUE = (w: FontWeight): number => FONT_WEIGHTS[w] ?? 400

/** 界面字体栈：始终保持原生清晰 */
export function uiFontStack(family?: string): string {
  const f = (family || '').trim()
  if (!f) return DEFAULT_UI_STACK
  return `"${f}", ${DEFAULT_UI_STACK}`
}

/** 阅读正文字体栈：独立于界面字体 */
export function readingFontStack(preset: ReadingFontPreset, customFamily: string): string {
  if (preset === 'serif') return SERIF_READING_STACK
  if (preset === 'mono') return DEFAULT_MONO_STACK
  if (preset === 'custom' && customFamily.trim()) return `"${customFamily.trim()}", ${DEFAULT_UI_STACK}`
  return DEFAULT_UI_STACK
}

const asString = (v: unknown, fallback: string): string => (typeof v === 'string' && v ? v : fallback)

export async function loadAppearance(): Promise<Appearance> {
  const get = (k: string) => window.capybara.invoke('settings:get', k) as Promise<string | null | undefined>
  const [theme, colorTheme, ff, fs, fw, rt, rf, rlh, rw] = await Promise.all([
    get(SETTING_KEYS.theme), get(SETTING_KEYS.colorTheme),
    get(SETTING_KEYS.fontFamily), get(SETTING_KEYS.fontScale), get(SETTING_KEYS.fontWeight),
    get(SETTING_KEYS.readingTheme), get(SETTING_KEYS.readingFont),
    get(SETTING_KEYS.readingLineHeight), get(SETTING_KEYS.readingWidth)
  ])
  const validTheme = (asString(colorTheme, DEFAULT_APPEARANCE.colorTheme) as ColorThemeKey | 'none')
  const scale = Number(asString(fs, String(DEFAULT_APPEARANCE.fontScale)))
  const weightRaw = asString(fw, DEFAULT_APPEARANCE.fontWeight)
  const weight: FontWeight = weightRaw === 'thin' ? 'thin' : 'normal'
  const rtStr = asString(rt, FOLLOW_UI_ID)
  const validRt = rtStr === FOLLOW_UI_ID || Boolean(getReadingThemeById(rtStr)) ? rtStr : FOLLOW_UI_ID
  const rfStr = asString(rf, DEFAULT_APPEARANCE.readingFont)
  const validRf: ReadingFontPreset = (['system', 'serif', 'mono', 'custom'].includes(rfStr) ? rfStr : 'system') as ReadingFontPreset
  const rlhStr = asString(rlh, DEFAULT_APPEARANCE.readingLineHeight)
  const validRlh: ReadingLineHeight = (['compact', 'normal', 'relaxed'].includes(rlhStr) ? rlhStr : 'normal') as ReadingLineHeight
  const rwStr = asString(rw, DEFAULT_APPEARANCE.readingWidth)
  const validRw: ReadingWidth = (['narrow', 'medium', 'wide'].includes(rwStr) ? rwStr : 'medium') as ReadingWidth

  return {
    theme: (['system', 'light', 'dark'].includes(asString(theme, DEFAULT_APPEARANCE.theme)) ? asString(theme, DEFAULT_APPEARANCE.theme) : DEFAULT_APPEARANCE.theme) as ThemeMode,
    colorTheme: validTheme === 'none' || KNOWN_COLOR_THEME_KEYS.has(validTheme) ? validTheme : DEFAULT_APPEARANCE.colorTheme,
    fontFamily: asString(ff, DEFAULT_APPEARANCE.fontFamily),
    fontScale: Number.isFinite(scale) ? Math.min(2, Math.max(0.7, scale)) : DEFAULT_APPEARANCE.fontScale,
    fontWeight: weight,
    readingTheme: validRt,
    readingFont: validRf,
    readingLineHeight: validRlh,
    readingWidth: validRw
  }
}

export function persistAppearance(patch: Partial<Appearance>): void {
  for (const [key, value] of Object.entries(patch)) {
    const settingKey = (SETTING_KEYS as Record<string, string>)[key]
    if (settingKey && value !== undefined) {
      void window.capybara.invoke('settings:set', settingKey, String(value))
    }
  }
}

const APPEARANCE_CACHE_KEY = 'capybara:appearance'

export function cacheAppearance(a: Appearance): void {
  try { localStorage.setItem(APPEARANCE_CACHE_KEY, JSON.stringify(a)) } catch { /* ignore */ }
}

export function resolveDark(theme: ThemeMode): boolean {
  if (theme === 'dark') return true
  if (theme === 'light') return false
  return window.matchMedia('(prefers-color-scheme: dark)').matches
}

/** 将外观配置应用到 document，立即生效。 */
export function applyAppearance(a: Appearance): void {
  const root = document.documentElement
  const isDark = resolveDark(a.theme)

  root.classList.toggle('dark', isDark)
  root.style.colorScheme = isDark ? 'dark' : 'light'

  if (a.colorTheme === 'none') {
    root.removeAttribute('data-theme')
  } else {
    root.setAttribute('data-theme', a.colorTheme)
  }

  // 分离 UI 字体与阅读正文字体，避免选衬线阅读字体污染按钮与侧栏
  const readStack = readingFontStack(a.readingFont || 'system', a.fontFamily || '')
  root.style.setProperty('--font-scale', String(a.fontScale))
  root.style.setProperty('--font-ui', DEFAULT_UI_STACK)
  root.style.setProperty('--font-reading', readStack)
  root.style.setProperty('--font-weight', String(FONT_WEIGHT_VALUE(a.fontWeight)))
  root.style.setProperty('--reader-line-height', String(READING_LINE_HEIGHT_MAP[a.readingLineHeight || 'normal'] ?? 1.75))
  root.style.setProperty('--reader-max-width', READING_WIDTH_MAP[a.readingWidth || 'medium'] ?? '720px')

  // 清除旧版遗留的全局 !important 字体覆盖节点
  document.getElementById('font-override')?.remove()

  cacheAppearance(a)
  applyReadingTheme(a.readingTheme, isDark)
}

/** 注入阅读配色 CSS 变量到 :root；若与当前亮/暗模式冲突则保留用户显式选择 */
function applyReadingTheme(themeId: string, _isDark: boolean): void {
  const root = document.documentElement
  if (themeId === FOLLOW_UI_ID || !themeId) {
    root.removeAttribute('data-reading-theme')
    root.removeAttribute('data-reading-mode')
    return
  }
  const theme = getReadingThemeById(themeId)
  if (!theme) {
    root.removeAttribute('data-reading-theme')
    root.removeAttribute('data-reading-mode')
    return
  }
  root.setAttribute('data-reading-theme', themeId)
  root.setAttribute('data-reading-mode', theme.mode)
  for (const [key, value] of Object.entries(theme.colors)) {
    root.style.setProperty(key, value)
  }
}

/** 启动早期同步应用缓存的外观，消除首屏闪烁 */
export function bootAppearance(): void {
  let a: Appearance | null = null
  try {
    const raw = localStorage.getItem(APPEARANCE_CACHE_KEY)
    if (raw) a = JSON.parse(raw) as Appearance
    if (a) {
      if (!a.readingTheme || (a.readingTheme !== FOLLOW_UI_ID && !getReadingThemeById(a.readingTheme))) {
        a.readingTheme = FOLLOW_UI_ID
      }
      if (!a.colorTheme || (a.colorTheme !== 'none' && !KNOWN_COLOR_THEME_KEYS.has(a.colorTheme))) {
        a.colorTheme = DEFAULT_APPEARANCE.colorTheme
      }
      if (!a.readingFont) a.readingFont = 'system'
      if (!a.readingLineHeight) a.readingLineHeight = 'normal'
      if (!a.readingWidth) a.readingWidth = 'medium'
      if (a.fontWeight === 'bold') a.fontWeight = 'normal'
    }
  } catch { /* ignore */ }
  applyAppearance({ ...DEFAULT_APPEARANCE, ...(a || {}) })
}

/** 监听系统浅色/深色偏好变化，供 theme === 'system' 时实时响应 */
export function watchSystemTheme(cb: () => void): () => void {
  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  const handler = () => cb()
  mq.addEventListener('change', handler)
  return () => mq.removeEventListener('change', handler)
}
