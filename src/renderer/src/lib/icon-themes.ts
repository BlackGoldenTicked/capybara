/**
 * 图标主题抽象层（支持动态懒加载）
 *
 * - 内置默认主题（Lucide 线性集）随首屏同步可用；
 * - 其他精选图标库通过 registerLazyIconTheme 注册，按需动态 import()，
 *   避免首屏打包全部图标库导致主 bundle 体积膨胀。
 */

import { LUCIDE_ICON_MAP } from './icons-map-lucide'

/** 图标语义名：所有 UI 中用到的图标名 */
export type IconName =
  | 'rss' | 'read' | 'inbox' | 'later' | 'favorite' | 'archived' | 'all'
  | 'podcast' | 'video'
  | 'settings' | 'search' | 'gallery' | 'board' | 'writer' | 'plus' | 'refresh'
  | 'type' | 'link' | 'image' | 'file' | 'ref'
  | 'minus' | 'close' | 'edit' | 'eyeOff' | 'eye' | 'bookmark' | 'send'
  | 'tag' | 'trash' | 'check' | 'external' | 'chevronDown' | 'chevronRight'
  | 'upload' | 'book' | 'github' | 'twitter' | 'palette' | 'music' | 'keyboard' | 'undo' | 'info' | 'activity'
  | 'list' | 'rows' | 'panelLeftClose' | 'panelLeftOpen' | 'heart' | 'sparkles'
  | 'alignLeft' | 'alignRight' | 'alignTop' | 'alignBottom' | 'distributeH' | 'distributeV'
  | 'star' | 'maximize' | 'frame'
  | 'folder' | 'shuffle' | 'arrowLeft'

export type IconThemeId = string

export type IconComponent = React.ComponentType<{
  size?: number
  strokeWidth?: number
  className?: string
  style?: React.CSSProperties
  fill?: string
}>

export type IconThemeMap = Record<IconName, IconComponent>

export interface IconThemeMeta {
  id: IconThemeId
  label: string
  description?: string
  preview: IconName[]
  builtIn: boolean
}

interface RegistryEntry {
  map?: IconThemeMap
  loader?: () => Promise<IconThemeMap>
  loading?: Promise<IconThemeMap>
  meta: IconThemeMeta
}

const registry = new Map<IconThemeId, RegistryEntry>()

let activeId: IconThemeId = 'default'
let activeMap: IconThemeMap = LUCIDE_ICON_MAP
const listeners = new Set<() => void>()

const BUILTIN_META: IconThemeMeta = {
  id: 'default',
  label: 'Lucide 线性',
  description: '圆润中性、清晰克制，通用度最高（默认）',
  preview: ['rss', 'star', 'settings', 'trash', 'search'],
  builtIn: true
}

registry.set('default', { map: LUCIDE_ICON_MAP, meta: BUILTIN_META })

function notify(): void {
  listeners.forEach((fn) => fn())
}

/** 注册同步图标主题 */
export function registerIconTheme(id: IconThemeId, map: IconThemeMap, meta?: Partial<IconThemeMeta>): void {
  const fullMeta: IconThemeMeta = {
    id,
    label: meta?.label ?? id,
    description: meta?.description,
    preview: meta?.preview ?? ['rss', 'star', 'settings', 'trash', 'search'],
    builtIn: meta?.builtIn ?? false
  }
  registry.set(id, { map, meta: fullMeta })
}

/** 注册按需懒加载图标主题（只在切换或预览时才动态加载对应 chunk） */
export function registerLazyIconTheme(
  id: IconThemeId,
  loader: () => Promise<IconThemeMap>,
  meta?: Partial<IconThemeMeta>
): void {
  const fullMeta: IconThemeMeta = {
    id,
    label: meta?.label ?? id,
    description: meta?.description,
    preview: meta?.preview ?? ['rss', 'star', 'settings', 'trash', 'search'],
    builtIn: meta?.builtIn ?? false
  }
  registry.set(id, { loader, meta: fullMeta })
}

/** 确保指定主题已加载（供设置页预览或切换前调用） */
export async function ensureIconThemeLoaded(id: IconThemeId): Promise<IconThemeMap | undefined> {
  const entry = registry.get(id)
  if (!entry) return undefined
  if (entry.map) return entry.map
  if (!entry.loader) return undefined
  if (!entry.loading) {
    entry.loading = entry.loader().then((m) => {
      entry.map = m
      entry.loading = undefined
      if (activeId === id) {
        activeMap = m
        notify()
      }
      return m
    }).catch(() => {
      entry.loading = undefined
      return LUCIDE_ICON_MAP
    })
  }
  return entry.loading
}

/** 切换图标主题：若为懒加载主题则异步加载完成后自动刷新全站图标 */
export function setIconTheme(id: IconThemeId): void {
  const entry = registry.get(id)
  if (!entry) {
    // 兼容历史已移除的旧图标库 ID，平滑回退到默认 Lucide
    activeId = 'default'
    activeMap = LUCIDE_ICON_MAP
    notify()
    return
  }
  activeId = id
  if (entry.map) {
    activeMap = entry.map
    notify()
    return
  }
  void ensureIconThemeLoaded(id)
}

export function getIconThemeId(): IconThemeId {
  return activeId
}

export function getIconThemeMap(): IconThemeMap {
  return activeMap
}

export function listIconThemes(): IconThemeMeta[] {
  return [...registry.values()].map((e) => e.meta)
}

export function getIconThemeMapById(id: IconThemeId): IconThemeMap | undefined {
  return registry.get(id)?.map
}

export function resolveIcon(name: IconName): IconComponent {
  return activeMap[name] ?? LUCIDE_ICON_MAP[name] ?? LUCIDE_ICON_MAP['info']
}

export function resolveIconFrom(themeId: IconThemeId, name: IconName): IconComponent {
  const map = registry.get(themeId)?.map
  return map?.[name] ?? LUCIDE_ICON_MAP[name] ?? LUCIDE_ICON_MAP['info']
}

export function withLucideFallback(partial: Partial<IconThemeMap>): IconThemeMap {
  const out = { ...LUCIDE_ICON_MAP }
  for (const key of Object.keys(partial) as IconName[]) {
    const C = partial[key]
    if (C) out[key] = C
  }
  return out
}

export function onIconThemeChange(fn: () => void): () => void {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}
