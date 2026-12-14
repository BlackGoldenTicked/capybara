/**
 * X（Twitter）原生社交卡片组件（类似 react-tweet / Mymind）
 *
 * - 100% 跟随 Capybara 明暗主题与中性表面 token，彻底告别 iframe 白色边框；
 * - 优先使用本地磁盘缓存的 XCardMeta（头像、昵称、高清多图、互动数、引用推文），
 *   未命中缓存时平滑降级展示 SQLite 中已保存的推文正文与本地封面，0 白屏瞬间渲染。
 */

import { useState, type ReactNode } from 'react'
import type { Item, ItemRow, XCardMeta } from '../env'
import { Icon } from './icons'

export interface XCardProps {
  item: ItemRow | Item
  meta?: XCardMeta | null
  variant?: 'canvas' | 'reader' | 'modal'
  refreshing?: boolean
  onOpenDetail?: () => void
  onOpenExternal: (url: string, origin?: { x: number; y: number }) => void
  onZoomImage?: (src: string) => void
  onToggleStatus?: (status: 'later' | 'favorite') => void
  onSaveToBoard?: () => void
  onDelete?: () => void
  onRefreshMeta?: () => void
}

/** 从推文 URL 提取 @handle 作为兜底用户名 */
export function extractHandleFromUrl(url?: string): string {
  if (!url) return ''
  const m = url.match(/(?:twitter\.com|x\.com)\/([A-Za-z0-9_]{1,30})\/status/i)
  if (!m) return ''
  const h = m[1]
  if (h.toLowerCase() === 'i' || h.toLowerCase() === 'web') return ''
  return h
}

/** 稳定的头像兜底配色（克制低饱和色板） */
const AVATAR_PALETTE = [
  '#4f6d7a', '#6b705c', '#7f5539', '#5c677d',
  '#6d597a', '#3d5a80', '#588157', '#8d6a5a'
]

function avatarColor(seed: string): string {
  let h = 0
  for (let i = 0; i < seed.length; i++) h = (h * 31 + seed.charCodeAt(i)) >>> 0
  return AVATAR_PALETTE[h % AVATAR_PALETTE.length]
}

const TWEET_DATE_THIS_YEAR = new Intl.DateTimeFormat('zh-CN', { month: 'short', day: 'numeric' })
const TWEET_DATE_OTHER_YEAR = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'short', day: 'numeric' })

/** 格式化相对时间或简洁日期 */
function formatTweetTime(iso?: string): string {
  if (!iso) return ''
  try {
    const normalized = iso.includes('T') || iso.includes('GMT') ? iso : iso.replace(' ', 'T') + 'Z'
    const d = new Date(normalized)
    if (Number.isNaN(d.getTime())) return ''
    const diffMs = Date.now() - d.getTime()
    const mins = Math.floor(diffMs / 60000)
    if (mins >= 0 && mins < 60) return `${Math.max(1, mins)}分钟前`
    const hrs = Math.floor(mins / 60)
    if (hrs >= 0 && hrs < 24) return `${hrs}小时前`
    const days = Math.floor(hrs / 24)
    if (days >= 0 && days < 7) return `${days}天前`
    const sameYear = d.getFullYear() === new Date().getFullYear()
    return (sameYear ? TWEET_DATE_THIS_YEAR : TWEET_DATE_OTHER_YEAR).format(d)
  } catch {
    return ''
  }
}

/** 格式化数字（1.2K / 3.4万） */
function formatCount(n?: number): string {
  if (typeof n !== 'number' || n <= 0) return ''
  if (n >= 10000) return `${(n / 10000).toFixed(1).replace(/\.0$/, '')}万`
  if (n >= 1000) return `${(n / 1000).toFixed(1).replace(/\.0$/, '')}K`
  return String(n)
}

/** 高亮渲染推文中的 @mention、#hashtag 和链接 */
function renderTweetText(
  text: string,
  onOpenExternal: (url: string, origin?: { x: number; y: number }) => void
): ReactNode[] {
  const tokenRe = /(https?:\/\/[^\s]+|@[A-Za-z0-9_]{1,30}|#[^\s#@.,!?;:()[\]{}]+)/g
  const parts: ReactNode[] = []
  let last = 0
  let m: RegExpExecArray | null
  let key = 0

  while ((m = tokenRe.exec(text)) !== null) {
    if (m.index > last) {
      parts.push(text.slice(last, m.index))
    }
    const token = m[0]
    if (token.startsWith('http://') || token.startsWith('https://')) {
      const display = token.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '')
      const shortDisplay = display.length > 36 ? display.slice(0, 34) + '…' : display
      parts.push(
        <a
          key={key++}
          className="xc-link"
          href={token}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onOpenExternal(token, { x: e.clientX, y: e.clientY })
          }}
        >
          {shortDisplay}
        </a>
      )
    } else if (token.startsWith('@')) {
      const handle = token.slice(1)
      parts.push(
        <a
          key={key++}
          className="xc-mention"
          href={`https://x.com/${handle}`}
          onClick={(e) => {
            e.preventDefault()
            e.stopPropagation()
            onOpenExternal(`https://x.com/${handle}`, { x: e.clientX, y: e.clientY })
          }}
        >
          {token}
        </a>
      )
    } else {
      parts.push(<span key={key++} className="xc-hashtag">{token}</span>)
    }
    last = m.index + token.length
  }

  if (last < text.length) {
    parts.push(text.slice(last))
  }
  return parts
}

/** 合并缓存多图与本地封面图，自动去重 */
export function resolveCardPhotos(item: ItemRow | Item, meta?: XCardMeta | null): string[] {
  if (meta?.photos && meta.photos.length > 0) return meta.photos
  const out: string[] = []
  if (item.cover_path) out.push(`cover://${item.cover_path}`)
  else if ('cover_url' in item && item.cover_url) out.push(item.cover_url)
  return out
}

export function XCard({
  item,
  meta,
  variant = 'canvas',
  refreshing = false,
  onOpenDetail,
  onOpenExternal,
  onZoomImage,
  onToggleStatus,
  onSaveToBoard,
  onDelete,
  onRefreshMeta
}: XCardProps) {
  const [avatarFailed, setAvatarFailed] = useState(false)
  const [brokenImgs, setBrokenImgs] = useState<Record<string, boolean>>({})

  const handle = meta?.screenName || extractHandleFromUrl(item.url) || item.author?.replace(/^@/, '') || ''
  const displayName = meta?.name || item.author || (handle ? `@${handle}` : 'X 用户')
  const rawText = (
    meta?.text
    || ('content_text' in item && item.content_text ? item.content_text : '')
    || item.summary
    || item.title
    || ''
  ).trim()

  // 去掉末尾指向推文自身或 t.co 图片短链的多余噪声（当有图时）
  const photos = resolveCardPhotos(item, meta).filter((src) => !brokenImgs[src])
  const cleanedText = photos.length > 0
    ? rawText.replace(/\s*https:\/\/t\.co\/[A-Za-z0-9]+$/g, '').trim()
    : rawText

  const timeLabel = formatTweetTime(item.published_at || meta?.createdAt)
  const saved = item.x_bookmarked_at
  const [videoFailed, setVideoFailed] = useState('')
  const video = item.media_type === 'video' && item.media_url?.startsWith('https://video.twimg.com/') &&
    /\.mp4(?:[?#]|$)/i.test(item.media_url) && videoFailed !== item.media_url
  const initial = (displayName.replace(/^@/, '')[0] || 'X').toUpperCase()
  const showAvatarImg = Boolean(meta?.avatar && !avatarFailed)
  const likeStr = formatCount(meta?.likeCount)
  const replyStr = formatCount(meta?.replyCount)

  return (
    <article
      className={`x-card x-card--${variant} ${onOpenDetail ? 'is-clickable' : ''}`}
      onClick={onOpenDetail}
    >
      {/* 顶部作者信息栏 */}
      <header className="xc-head">
        <div className="xc-author">
          {showAvatarImg ? (
            <img
              className="xc-avatar"
              src={meta!.avatar}
              alt={displayName}
              loading="lazy"
              referrerPolicy="no-referrer"
              onError={() => setAvatarFailed(true)}
            />
          ) : (
            <span
              className="xc-avatar xc-avatar-fallback"
              style={{ background: avatarColor(handle || displayName) }}
            >
              {initial}
            </span>
          )}
          <div className="xc-author-meta">
            <div className="xc-name-row">
              <span className="xc-name" title={displayName}>{displayName}</span>
              {meta?.verified && (
                <svg className="xc-verified" viewBox="0 0 22 22" aria-label="已认证">
                  <path fill="currentColor" d="M20.396 11c-.018-.646-.215-1.275-.57-1.816-.354-.54-.852-.972-1.438-1.246.223-.607.27-1.264.14-1.897-.131-.634-.437-1.218-.882-1.687-.47-.445-1.053-.75-1.687-.882-.633-.13-1.29-.083-1.897.14-.273-.587-.704-1.086-1.245-1.44S11.647 1.62 11 1.604c-.646.017-1.273.213-1.813.568s-.969.854-1.24 1.44c-.608-.223-1.267-.272-1.902-.14-.635.13-1.22.436-1.69.882-.445.47-.749 1.055-.878 1.688-.13.633-.08 1.29.144 1.896-.587.274-1.087.705-1.443 1.245-.356.54-.555 1.17-.574 1.817.02.647.218 1.276.574 1.817.356.54.856.972 1.443 1.245-.224.606-.274 1.263-.144 1.896.13.634.433 1.218.877 1.688.47.443 1.054.747 1.687.878.633.132 1.29.084 1.897-.136.274.586.705 1.084 1.246 1.439.54.354 1.17.551 1.816.569.647-.016 1.276-.213 1.817-.567s.972-.854 1.245-1.44c.604.239 1.266.296 1.903.164.636-.132 1.22-.447 1.68-.907.46-.46.776-1.044.908-1.681s.075-1.299-.165-1.903c.586-.274 1.084-.705 1.439-1.246.354-.54.551-1.17.569-1.816zM9.662 14.85l-3.429-3.428 1.293-1.302 2.072 2.072 4.4-4.794 1.347 1.246z" />
                </svg>
              )}
            </div>
            <div className="xc-sub-row">
              {handle && <span className="xc-handle">@{handle}</span>}
              {handle && timeLabel && <span className="xc-sep">·</span>}
              <span className="xc-time" title={saved ? `按 X 书签顺序估算，约 ${new Date(saved).toLocaleString()} 收藏 · 发布于 ${timeLabel}` : '发帖时间'}>
                {saved ? '约 ' + formatTweetTime(saved) + ' 收藏' : timeLabel}
              </span>
            </div>
          </div>
        </div>

        <button
          className="xc-x-btn"
          title="在浏览器中打开原推文"
          onClick={(e) => {
            e.stopPropagation()
            onOpenExternal(item.url, { x: e.clientX, y: e.clientY })
          }}
        >
          <Icon name="external" size={13} />
        </button>
      </header>

      {/* 推文正文 */}
      {cleanedText && (
        <div className="xc-text">
          {renderTweetText(cleanedText, onOpenExternal)}
        </div>
      )}

      {/* 媒体画廊（1~4 张高清图） */}
      {video ? (
        <video controls playsInline preload="none" poster={item.cover_url || photos[0]}
          src={item.media_url} onError={() => setVideoFailed(item.media_url)}
          onClick={event => event.stopPropagation()} style={{ width: '100%', maxHeight: 360, borderRadius: 12 }} />
      ) : item.media_type === 'video' ? (
        <button className="xc-media-item" onClick={e => {
          e.stopPropagation()
          onOpenExternal(item.url, { x: e.clientX, y: e.clientY })
        }}>在 X 查看视频</button>
      ) : photos.length > 0 && (
        <div className={`xc-media xc-media-${Math.min(4, photos.length)}`}>
          {photos.slice(0, 4).map((src, idx) => (
            <button
              key={src + idx}
              type="button"
              className="xc-media-item"
              onClick={(e) => {
                e.stopPropagation()
                onZoomImage?.(src)
              }}
              title="点击查看大图"
            >
              <img
                src={src}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
                onError={() => setBrokenImgs((prev) => ({ ...prev, [src]: true }))}
              />
            </button>
          ))}
        </div>
      )}

      {/* 引用推文卡片 */}
      {meta?.quote && (
        <div
          className="xc-quote"
          onClick={(e) => {
            if (meta.quote?.url) {
              e.stopPropagation()
              onOpenExternal(meta.quote.url, { x: e.clientX, y: e.clientY })
            }
          }}
        >
          <div className="xc-quote-head">
            <span className="xc-quote-name">{meta.quote.name}</span>
            {meta.quote.screenName && <span className="xc-quote-handle">@{meta.quote.screenName}</span>}
          </div>
          <div className="xc-quote-text">{meta.quote.text}</div>
        </div>
      )}

      {/* 底部指标与快捷操作 */}
      <footer className="xc-foot" onClick={(e) => e.stopPropagation()}>
        <div className="xc-stats">
          {replyStr && (
            <span className="xc-stat" title="回复数">
              <Icon name="send" size={12} /> {replyStr}
            </span>
          )}
          {likeStr && (
            <span className="xc-stat" title="点赞数">
              <Icon name="heart" size={12} /> {likeStr}
            </span>
          )}
          {meta && (
            <span className="xc-cached-dot" title="已持久化缓存到本地磁盘，离线秒开" />
          )}
        </div>

        <div className="xc-actions">
          {onToggleStatus && (
            <>
              <button
                className={`xc-act ${item.status === 'later' ? 'on' : ''}`}
                title={item.status === 'later' ? '取消稍后读' : '加入稍后读'}
                onClick={() => onToggleStatus('later')}
              >
                <Icon name="later" size={13} />
              </button>
              <button
                className={`xc-act ${item.status === 'favorite' ? 'on' : ''}`}
                title={item.status === 'favorite' ? '取消标星收藏' : '标星收藏'}
                onClick={() => onToggleStatus('favorite')}
              >
                <Icon name="favorite" size={13} fill={item.status === 'favorite' ? 'currentColor' : 'none'} />
              </button>
            </>
          )}
          {onSaveToBoard && (
            <button
              className="xc-act"
              title="收藏到知识白板"
              onClick={onSaveToBoard}
            >
              <Icon name="board" size={13} />
            </button>
          )}
          {onRefreshMeta && (
            <button
              className="xc-act"
              title={meta ? '刷新此卡本地缓存' : '拉取完整推文头像与配图并缓存'}
              disabled={refreshing}
              onClick={onRefreshMeta}
            >
              <Icon name="refresh" size={13} className={refreshing ? 'spin' : ''} />
            </button>
          )}
          {onDelete && (
            <button
              className="xc-act danger"
              title="删除这条 X 书签（支持撤销）"
              onClick={onDelete}
            >
              <Icon name="trash" size={13} />
            </button>
          )}
        </div>
      </footer>
    </article>
  )
}
