import { useEffect, useState } from 'react'
import { Copy, DotsThree, PushPin } from '@phosphor-icons/react'
import {
  IconBrandAdobe,
  IconBrandAppleFilled,
  IconBrandBehance,
  IconBrandBilibili,
  IconBrandDiscordFilled,
  IconBrandDocker,
  IconBrandDouban,
  IconBrandDribbbleFilled,
  IconBrandFacebookFilled,
  IconBrandFigma,
  IconBrandFramer,
  IconBrandGithubFilled,
  IconBrandGitlab,
  IconBrandGoogleFilled,
  IconBrandInstagram,
  IconBrandLinkedinFilled,
  IconBrandMedium,
  IconBrandNotion,
  IconBrandOpenai,
  IconBrandPinterestFilled,
  IconBrandProducthunt,
  IconBrandReact,
  IconBrandReddit,
  IconBrandSlack,
  IconBrandSpotifyFilled,
  IconBrandStackoverflow,
  IconBrandStripe,
  IconBrandTailwind,
  IconBrandTelegram,
  IconBrandTwitterFilled,
  IconBrandVercelFilled,
  IconBrandVue,
  IconBrandWeiboFilled,
  IconBrandWikipedia,
  IconBrandX,
  IconBrandYoutubeFilled,
  IconBrandZhihu
} from '@tabler/icons-react'
import { Icon } from '../icons'
import { dateText, type Website } from '../../lib/bookmark-library'
import { feedColor } from '../../lib/feedColor'
import { invoke } from './Actions'
import type { ThumbStatus } from '../../../../shared/bookmark-thumbs'

export function useCovers(urls: string[]) {
  const [covers, set] = useState<Record<string, string | null>>({})
  const [pending, setPending] = useState(new Set<string>())
  const [failed, setFailed] = useState(new Set<string>())
  useEffect(() => window.capybara.onBookmarkThumb(({ url, rel }) => {
    if (rel) set(old => ({ ...old, [url]: rel + '?ts=' + Date.now() }))
    setFailed(old => {
      const next = new Set(old)
      if (!rel) next.add(url)
      else next.delete(url)
      return next
    })
    setPending(old => { const next = new Set(old); next.delete(url); return next })
  }), [])
  useEffect(() => {
    const missing = urls.filter(u => !(u in covers))
    if (!missing.length) return
    let alive = true
    void invoke('bookmarks:thumbs', missing).then(map => {
      if (alive) set(old => ({ ...(map as Record<string, string | null>), ...old }))
    }).catch(() => {})
    return () => { alive = false }
  }, [urls])
  const [status, setStatus] = useState<ThumbStatus>({ checking: false, verification: [], pending: 0, deferred: 0, current: null, paused: false, offline: false })
  useEffect(() => {
    let initial = true
    const off = window.capybara.onBookmarkThumbStatus(state => {
      initial = false
      setStatus(state)
    })
    void invoke('bookmarks:thumbStatus').then(state => {
      if (initial) setStatus(state as ThumbStatus)
    })
    return () => { initial = false; off() }
  }, [])
  function togglePause() {
    void invoke('bookmarks:pauseThumbs', !status.paused)
  }
  function generate(items: string[]) {
    setPending(old => new Set([...old, ...items]))
    for (const url of items) void invoke('bookmarks:thumbRefresh', url).catch(() => {
      setFailed(old => new Set(old).add(url))
      setPending(old => { const next = new Set(old); next.delete(url); return next })
    })
  }
  return { covers, pending, failed, generate, status, togglePause }
}

// Use the bundled marks offline for common domains without contacting a favicon service.
const marks: Record<string, typeof IconBrandFigma> = {
  'github.com': IconBrandGithubFilled,
  'gitlab.com': IconBrandGitlab,
  'figma.com': IconBrandFigma,
  'apple.com': IconBrandAppleFilled,
  'react.dev': IconBrandReact,
  'vercel.com': IconBrandVercelFilled,
  'dribbble.com': IconBrandDribbbleFilled,
  'stripe.com': IconBrandStripe,
  'notion.so': IconBrandNotion,
  'notion.com': IconBrandNotion,
  'youtube.com': IconBrandYoutubeFilled,
  'x.com': IconBrandX,
  'twitter.com': IconBrandTwitterFilled,
  'stackoverflow.com': IconBrandStackoverflow,
  'weibo.com': IconBrandWeiboFilled,
  'zhihu.com': IconBrandZhihu,
  'bilibili.com': IconBrandBilibili,
  'douban.com': IconBrandDouban,
  'openai.com': IconBrandOpenai,
  'chatgpt.com': IconBrandOpenai,
  'medium.com': IconBrandMedium,
  'wikipedia.org': IconBrandWikipedia,
  'reddit.com': IconBrandReddit,
  'pinterest.com': IconBrandPinterestFilled,
  'google.com': IconBrandGoogleFilled,
  'behance.net': IconBrandBehance,
  'slack.com': IconBrandSlack,
  'vuejs.org': IconBrandVue,
  'telegram.org': IconBrandTelegram,
  'docker.com': IconBrandDocker,
  'framer.com': IconBrandFramer,
  'adobe.com': IconBrandAdobe,
  'discord.com': IconBrandDiscordFilled,
  'spotify.com': IconBrandSpotifyFilled,
  'linkedin.com': IconBrandLinkedinFilled,
  'producthunt.com': IconBrandProducthunt,
  'facebook.com': IconBrandFacebookFilled,
  'instagram.com': IconBrandInstagram,
  'tailwindcss.com': IconBrandTailwind
}

function SiteIcon({ site }: { site: Website }) {
  const [bad, setBad] = useState('')
  if (site.icon && bad !== site.icon && /^data:image\//i.test(site.icon)) {
    return <img className="web-favicon" src={site.icon} alt="" onError={() => setBad(site.icon)} />
  }
  const base = site.host.split('.').slice(-2).join('.')
  const Mark = marks[base]
  if (Mark) return <span aria-hidden className="web-favicon" style={{ backgroundColor: ['github.com','apple.com','x.com','vercel.com','notion.so'].includes(base) ? '#17181b' : feedColor(base) }}>
    <Mark size={19} />
  </span>
  return <span aria-hidden className="web-favicon"  style={{ backgroundColor: feedColor(site.host) }}>{site.host.charAt(0).toUpperCase()}</span>
}

export function SiteEntry({ site, selected, multi, gallery, recent, shot, verify, generating, pick, menu, open, preview, folder }: {
  site: Website; selected: boolean; multi: boolean; gallery: boolean; recent: boolean; shot?: string | null
  verify?: () => void; generating: boolean
  pick: (e: React.MouseEvent) => void; menu: (e: React.MouseEvent) => void
  open: () => void; preview: () => void; folder: () => void
}) {
  const date = recent ? site.opened_at / 1000 : site.add_date
  const [broken, setBroken] = useState('')
  return <div id={'website-' + site.id} className={'web-entry' + (selected ? ' selected' : '')}
    role="option" aria-selected={selected} aria-label={site.title + ' ' + site.address}
    onClick={pick} onDoubleClick={open} onContextMenu={menu}>
    {gallery && <div className="web-cover">{shot && broken !== shot ?
      <img src={'cover://' + shot} alt="" loading="lazy" onError={() => setBroken(shot)} /> :
      <div><SiteIcon site={site} /><strong>{site.host}</strong>
        {generating && <span><Icon name="refresh" size={14} className="spin" /> 正在生成预览</span>}</div>}
      {verify && <button className="web-verify" onClick={e => { e.stopPropagation(); verify() }}>验证后生成预览</button>}
    </div>}
    <div className="web-identity" title={site.title + '\n' + site.url}>
      {multi && selected ? <span className="web-check"><Icon name="check" /></span> : <SiteIcon site={site} />}
      <div><strong>{site.pinned > 0 && <PushPin size={13} weight="fill" />} {site.title}</strong><span>{site.address}</span></div>
    </div>
    {!gallery && <>
      <button className="web-path" title={site.path} tabIndex={-1} onDoubleClick={e => e.stopPropagation()}
        onClick={e => { e.stopPropagation(); folder() }}><Icon name="folder" size={15} /><span>{site.path.split(' / ').at(-1)}</span></button>
      <span className="web-time" title={dateText(date, true)}>{dateText(date)}</span>
    </>}
    <div className="web-controls" onClick={e => e.stopPropagation()} onDoubleClick={e => e.stopPropagation()}>
      <button aria-label="快速预览" title="快速预览（空格）" tabIndex={-1} onClick={preview}><Icon name="eye" /></button>
      <button aria-label="打开网站" title="打开网站（Enter）" tabIndex={-1} onClick={open}><Icon name="external" /></button>
      <button aria-label="更多操作" title="更多操作" tabIndex={selected ? 0 : -1} onClick={menu}><DotsThree size={22} weight="bold" /></button>
    </div>
  </div>
}

export function QuickLook({ site, verify, media, index, count, go, close, open, collect, copy }: {
  verify: () => void; site: Website; media: ReturnType<typeof useCovers>; index: number; count: number
  go: (index: number) => void; close: () => void; open: () => void; collect: () => void; copy: () => void
}) {
  const shot = media.covers[site.url]
  const challenge = media.status.verification.includes(site.url)
  const busy = media.pending.has(site.url) || media.status.current === site.url
  const [broken, setBroken] = useState('')
  return <aside className="web-preview" aria-label="快速预览">
    <header><h2>快速预览</h2><small>{index + 1} / {count}</small>
      <button title="上一条" disabled={!index} onClick={() => go(index - 1)}><Icon name="chevronDown" style={{ transform: 'rotate(180deg)' }} /></button>
      <button title="下一条" disabled={index === count - 1} onClick={() => go(index + 1)}><Icon name="chevronDown" /></button>
      <button aria-label="关闭预览" title="关闭预览 (Esc)" onClick={close}><Icon name="close" /></button>
    </header>
    <section>
      {shot && broken !== shot && <img className="web-snapshot" src={'cover://' + shot} alt={site.host + ' 网页预览'} onError={() => setBroken(shot)} />}
      <h2>{!shot && <SiteIcon site={site} />} {site.title}</h2>
      <div className="web-url"><span>{site.url}</span><button aria-label="复制网址" title="复制网址" onClick={copy}><Copy size={16} /></button></div>
      <dl><dt>所在文件夹</dt><dd>{site.path}</dd><dt>收藏时间</dt><dd>{dateText(site.add_date, true)}</dd>
        {site.ai_category && <><dt>AI 分类</dt><dd>{site.ai_category}</dd></>}</dl>
      <footer><button className="primary" onClick={open}><Icon name="external" />打开网站</button>
        <button onClick={collect}><Icon name="board" />收集到白板</button></footer>
      <div className="web-fetch">
        <button disabled={busy} title="将联网访问此网站并在本地保存截图" onClick={() => media.generate([site.url])}>
          <Icon name="refresh" className={busy ? 'spin' : ''} size={14} />
          {busy ? '正在生成…' : shot ? '刷新网页截图' : '联网生成网页截图'}</button>
        {!busy && <button onClick={verify}>{challenge ? '完成网站验证' : '在窗口中验证并截图'}</button>}
        {!challenge && !busy && (media.failed.has(site.url) || (shot && broken === shot)) && <span role="status">预览不可用，可重试</span>}
      </div>
    </section>
  </aside>
}
