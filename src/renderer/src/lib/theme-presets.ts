/**
 * 内置图标库 / 音效库 —— 引导期集中注册
 *
 * 图标库精简为 4 套高审美互补设计语言（默认 Lucide 同步内置 + 3 套动态按需懒加载），
 * 大幅降低首屏主 bundle 体积与构建耗时。
 * 音效零素材，全部由 Web Audio 合成。
 */

import { registerLazyIconTheme } from './icon-themes'
import { registerSoundTheme } from './sound-themes'
import {
  WOODEN_SOUND_MAP,
  MECHANICAL_SOUND_MAP,
  RETRO_SOUND_MAP,
  GLASS_SOUND_MAP,
  SOFT_BREEZE_SOUND_MAP,
  RAINDROP_SOUND_MAP,
  BUBBLE_SOUND_MAP
} from './sound-presets'

/* ===================== 精选图标库（动态懒加载） ===================== */

const PREVIEW: ['rss', 'star', 'settings', 'trash', 'search'] = ['rss', 'star', 'settings', 'trash', 'search']

registerLazyIconTheme(
  'phosphor-duotone',
  () => import('./icons-map-phosphor').then((m) => m.PHOSPHOR_DUOTONE_ICON_MAP),
  {
    label: 'Phosphor 双色调',
    description: '主体实色 + 同色浅底块，层次感丰富',
    preview: PREVIEW,
    builtIn: true
  }
)

registerLazyIconTheme(
  'tabler',
  () => import('./icons-map-tabler').then((m) => m.TABLER_ICON_MAP),
  {
    label: 'Tabler 硬朗线性',
    description: '方角端点、网格更密，工程感更强',
    preview: PREVIEW,
    builtIn: true
  }
)

registerLazyIconTheme(
  'sketchy',
  () => import('./icons-map-sketchy').then((m) => m.SKETCHY_ICON_MAP),
  {
    label: 'Sketchy 手绘',
    description: '线条微抖、俏皮松弛的纸面手绘风',
    preview: PREVIEW,
    builtIn: true
  }
)

/* ===================== 音效库 ===================== */

registerSoundTheme('wooden', WOODEN_SOUND_MAP, {
  label: '木质打击',
  description: '温润柔和的木琴/竹筒质感，不刺耳',
  preview: ['tap', 'mark', 'complete'],
  builtIn: true
})

registerSoundTheme('mechanical', MECHANICAL_SOUND_MAP, {
  label: '机械轴体',
  description: '干脆清脆的微动点击感，反馈利落',
  preview: ['tap', 'mark', 'complete'],
  builtIn: true
})

registerSoundTheme('retro', RETRO_SOUND_MAP, {
  label: '8-bit 复古',
  description: '经典电子游戏方波/锯齿音，怀旧俏皮',
  preview: ['tap', 'mark', 'complete'],
  builtIn: true
})

registerSoundTheme('glass', GLASS_SOUND_MAP, {
  label: '玻璃风铃',
  description: '通透空灵的高频谐波，如轻叩水晶杯',
  preview: ['tap', 'mark', 'complete'],
  builtIn: true
})

registerSoundTheme('soft-breeze', SOFT_BREEZE_SOUND_MAP, {
  label: '微风轻拂',
  description: '极低侵入、如微风拂过纸面的克制反馈',
  preview: ['tap', 'mark', 'complete'],
  builtIn: true
})

registerSoundTheme('raindrop', RAINDROP_SOUND_MAP, {
  label: '雨滴清音',
  description: '清润水滴感，节奏舒缓自然',
  preview: ['tap', 'mark', 'complete'],
  builtIn: true
})

registerSoundTheme('bubble', BUBBLE_SOUND_MAP, {
  label: '气泡轻弹',
  description: '圆润 Q 弹的气泡声，轻松灵动',
  preview: ['tap', 'mark', 'complete'],
  builtIn: true
})
