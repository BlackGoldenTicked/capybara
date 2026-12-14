import type { XAttachment, XBrowserConfig, XHiddenPost, XPostCapture } from '../../shared/x-browser'

export type XReadingSettings = Pick<XBrowserConfig, 'quietMetrics' | 'showReadVelocity' | 'readVelocityDensity' | 'mutedKeywords' | 'keepReadingHistory'> & {
  hiddenPostIds: string[]
}

type XReadingEvent =
  | { type: 'hide_post'; post: XHiddenPost }
  | { type: 'collect_post'; post: XPostCapture }
  | { type: 'mute_account'; handle: string }
  | { type: 'preview_image'; post: XPostCapture; imageKey: string }
  | { type: 'reading_history'; posts: Pick<XPostCapture, 'url' | 'text'>[] }

/** Serialized into Electron's isolated world. Keep page helpers inside this function. */
export function installXReadingEnhancements(emit: (event: XReadingEvent) => void, interceptImages = true) {
  const menuControlSelector = [
    '[data-testid="caret"]',
    'button[aria-label="More"]',
    'button[aria-label="更多"]',
    '[role="button"][aria-label="More"]',
    '[role="button"][aria-label="更多"]'
  ].join(',')
  const menuSelector = '[role="menu"]'
  const metricSelector = [
    'a[href$="/analytics"]', '[data-testid="app-text-transition-container"]',
    '[data-testid="reply"]', '[data-testid="retweet"]', '[data-testid="unretweet"]',
    '[data-testid="like"]', '[data-testid="unlike"]', '[data-testid="bookmark"]', '[data-testid="removeBookmark"]',
    '[aria-label*="回复"]', '[aria-label*="点赞"]', '[aria-label*="轉發"]', '[aria-label*="转帖"]', '[aria-label*="书签"]', '[aria-label*="書籤"]', '[aria-label*="收藏"]',
    '[aria-label*=" repl"]', '[aria-label*=" like"]', '[aria-label*=" repost"]', '[aria-label*=" bookmark"]'
  ].join(',')
  const articleSelector = 'article, [data-testid="tweet"], [role="article"]'
  const posts = new WeakMap<HTMLElement, { post: XHiddenPost; article: Element }>()
  const observed = new Map<Element, XHiddenPost>()
  const seen = new Set<string>()
  const batch: Pick<XPostCapture, 'url' | 'text'>[] = []
  let historyEnabled = false
  let historyTimer: ReturnType<typeof setTimeout> | undefined

  const postUrl = (post: XHiddenPost) => `https://x.com/${post.handle ? post.handle + '/status' : 'i/status'}/${post.id}`
  const flushHistory = () => {
    historyTimer = undefined
    if (batch.length) emit({ type: 'reading_history', posts: batch.splice(0, 30) })
    if (batch.length) historyTimer = setTimeout(flushHistory, 1400)
  }
  const history = new IntersectionObserver((entries) => {
    if (!historyEnabled || document.visibilityState !== 'visible' || !/^\/home\/?$/.test(location.pathname)) return
    for (const entry of entries) {
      const post = observed.get(entry.target)
      const requiredHeight = Math.min(entry.boundingClientRect.height * .5, innerHeight * .45)
      if (!post || !entry.isIntersecting || entry.intersectionRect.height < requiredHeight ||
          entry.target.closest('[data-capybara-hidden]') || seen.has(post.id)) continue
      seen.add(post.id)
      if (seen.size > 750) seen.delete(seen.values().next().value || '')
      batch.push({ url: postUrl(post), text: readBody(entry.target).slice(0, 2500) })
      history.unobserve(entry.target)
      observed.delete(entry.target)
    }
    if (batch.length && !historyTimer) historyTimer = setTimeout(flushHistory, 1400)
  }, { threshold: [0, .1, .25, .5, 1] })

  function findBlockItem(menu: Element, handle: string): HTMLElement | undefined {
    return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"], [data-testid="block"], button')]
      .find((candidate) => {
        const label = normalize(candidate.getAttribute('aria-label') || candidate.textContent || '').trim()
        const target = label.match(/^(?:block|屏蔽|封锁|封鎖|拉黑)\s*(@[a-z0-9_]{1,15})\s*$/i)
        return target?.[1] === '@' + handle
      })
  }

  let pending: {
    control: HTMLElement
    post: XHiddenPost
    previousMenus: Set<Element>
    openUntil: number
    blockShortcut: boolean
    menu?: Element
  } | undefined

  const normalize = (text: string) => text.normalize('NFKC').toLowerCase()

  // Inline quotes can share an article element with the outer post.
  function owner(node: Element) {
    const article = node.closest(articleSelector)
    if (!article) return null
    const inline = node.closest('[data-testid="quoteTweet"], [role="link"]:not(a)')
    if (inline && article.contains(inline) && inline.querySelector('a[href*="/status/"]')) return inline
    return article
  }

  function readPost(article: Element): XHiddenPost | undefined {
    const analytics = article.querySelector<HTMLAnchorElement>('a[href*="/status/"][href$="/analytics"]')
    const timeLink = article.querySelector('time')?.closest('a[href*="/status/"]')
    const link = analytics || timeLink || article.querySelector('a[href*="/status/"]')
    const match = link?.getAttribute('href')?.match(/^(?:https:\/\/(?:x|twitter)\.com)?\/(?:([a-z0-9_]{1,15})\/status|i\/(?:web\/)?status)\/(\d{1,22})(?:[/?#]|$)/i)
    if (!match) return
    const handle = match[1]?.toLowerCase() || ''
    if (!handle) {
      const author = [...article.querySelectorAll('a[aria-label][href^="/"]')].find((anchor) => {
        const label = anchor.getAttribute('aria-label')?.toLowerCase()
        return !!label && /^@[a-z0-9_]{1,15}$/.test(label) && anchor.getAttribute('href')?.toLowerCase() === '/' + label.slice(1)
      })
      return { id: match[2], handle: author?.getAttribute('aria-label')?.slice(1).toLowerCase() || '', preview: '' }
    }
    return { id: match[2], handle, preview: '' }
  }

  function readBody(article: Element): string {
    const known = [...article.querySelectorAll('[data-testid="tweetText"]')].find(node => owner(node) === article)
    if (known) return known.textContent?.trim() || ''
    const candidates = article.querySelectorAll('[lang], p, div[dir="auto"]')
    return [...candidates].filter((node) => owner(node) === article &&
      !node.closest('button, [role="button"], [role="group"], header, nav, a, [data-testid="User-Name"], [data-capybara-post-action]') &&
      !node.querySelector('[lang], p, div[dir="auto"]')
    ).map((node) => node.textContent?.trim() || '').filter((text) => text && !/^@[a-z0-9_]+$/i.test(text)).join('\n')
  }

  let pointer: { x: number; y: number } | undefined
  document.addEventListener('pointermove', (event) => {
    pointer = { x: event.clientX, y: event.clientY }
  }, { passive: true })

  function capturePost(article: Element, post: XHiddenPost): XPostCapture {
    const assets = new Map<string, XAttachment>()
    const add = (kind: XAttachment['kind'], raw: string) => {
      const url = URL.parse(raw, location.href)
      if (url?.protocol === 'https:') assets.set(url.href, { kind, url: url.href })
    }
    for (const image of article.querySelectorAll('img')) {
      if (owner(image) !== article) continue
      const url = image.currentSrc || image.src
      if (url.startsWith('https://pbs.twimg.com/media/')) add('image', url)
    }
    let unavailableVideos = 0
    let loadedMedia: string[] | undefined
    for (const video of article.querySelectorAll('video')) {
      if (owner(video) !== article) continue
      const isVideo = (url: string) => /^https:\/\/video\.twimg\.com\/.+\.(mp4|m3u8)(?:[?#]|$)/i.test(url)
      const direct = [video.currentSrc, video.src, ...Array.from(video.querySelectorAll('source'), (source) => source.src)]
        .find(isVideo)
      if (direct) {
        add('video', direct)
        continue
      }
      const clipId = video.poster.match(/\/(?:ext_tw_video_thumb|amplify_video_thumb)\/(\d+)\//)?.[1]
      if (!loadedMedia) loadedMedia = performance.getEntriesByType('resource').map((resource) => resource.name).filter(isVideo)
      const observed = clipId && loadedMedia.find((url) => url.includes('/' + clipId + '/'))
      if (observed) add('video', observed)
      else unavailableVideos++
    }
    for (const anchor of article.querySelectorAll<HTMLAnchorElement>('a[href]')) {
      if (owner(anchor) !== article) continue
      const url = [anchor.getAttribute('data-expanded-url'), anchor.title, anchor.href].find((value) => value?.startsWith('https://')) || ''
      if (/^https:\/\//i.test(url) && /\.(?:pdf|zip|gz|docx|xlsx|pptx|txt|md|csv|epub|json|tar|7z)(?:[?#]|$)/i.test(url)) add('file', url)
    }
    return {
      id: post.id,
      handle: post.handle,
      url: postUrl(post),
      text: readBody(article),
      publishedAt: article.querySelector('time')?.getAttribute('datetime') || '',
      attachments: [...assets.values()],
      unavailableVideos
    }
  }

  function probeMedia(context?: { x: number; y: number; src?: string; link?: string; type?: string }): XPostCapture | undefined {
    const point = context || pointer
    const hit = point ? document.elementFromPoint(point.x, point.y) : document.activeElement
    if (!hit) return
    const article = owner(hit)
    const post = article && readPost(article)
    if (!article || !post) return
    const media = hit.closest('img, video, audio') ||
      hit.closest('[data-testid="videoPlayer"], [data-testid="videoComponent"], [data-testid="videoPlayerContainer"]')?.querySelector('video')
    const anchor = hit.closest<HTMLAnchorElement>('a[href]')
    let url = context?.src || ''
    let kind: XAttachment['kind']
    let unavailableVideos = 0
    if (media instanceof HTMLImageElement || context?.type === 'image') {
      url = url || (media instanceof HTMLImageElement ? media.currentSrc || media.src : '')
      kind = 'image'
    } else if (media instanceof HTMLVideoElement || context?.type === 'video') {
      kind = 'video'
      const video = media instanceof HTMLVideoElement ? media : article.querySelector('video')
      const direct = [url, video?.currentSrc, video?.src, video?.querySelector('source')?.src]
        .find((source) => source?.startsWith('https://video.twimg.com/'))
      if (direct) {
        url = direct
      } else {
        const clipId = video?.poster.match(/\/(?:ext_tw_video_thumb|amplify_video_thumb)\/(\d+)\//)?.[1]
        const observed = clipId && performance.getEntriesByType('resource').map((entry) => entry.name).find((source) =>
          source.startsWith('https://video.twimg.com/') && source.includes('/' + clipId + '/') && /\.(?:mp4|m3u8)(?:[?#]|$)/i.test(source))
        url = observed || ''
        if (!url && article.querySelectorAll('video').length > 1) return
        unavailableVideos = url ? 0 : 1
      }
    } else {
      url = [anchor?.getAttribute('data-expanded-url'), anchor?.title, context?.link, anchor?.href,
        media instanceof HTMLAudioElement ? media.currentSrc : '', url]
        .find((source) => source?.startsWith('https://') && /\.(?:mp3|m4a|ogg|opus|wav|flac|aac)(?:[?#]|$)/i.test(source)) || ''
      kind = 'file'
      if (!url) {
        const space = [anchor?.href, context?.link].find((link) => link && /^https:\/\/(?:x|twitter)\.com\/i\/spaces\/[a-z0-9]+(?:[?#]|$)/i.test(link))
        if (!space) return
        url = space
        kind = 'audioLink'
      }
    }
    if (kind === 'image' && !url.startsWith('https://pbs.twimg.com/media/')) return
    if (!url) return
    return {
      id: post.id, handle: post.handle, url: postUrl(post), text: readBody(article),
      publishedAt: article.querySelector('time')?.getAttribute('datetime') || '',
      attachments: url ? [{ kind, url }] : [],
      unavailableVideos, assetOnly: true
    }
  }

  function markMetricActions(article: Element): void {
    for (const candidate of article.querySelectorAll(metricSelector)) {
      const action = candidate.closest('button, [role="button"], a[href$="/analytics"]')
      if (action && article.contains(action)) action.setAttribute('data-capybara-metric-action', '')
    }
  }

  function updateReadVelocity(article: Element, post: XHiddenPost, settings: XReadingSettings): void {
    const existing = article.querySelector<HTMLElement>('[data-capybara-read-velocity]')
    if (!settings.showReadVelocity || settings.quietMetrics) {
      existing?.remove()
      return
    }
    const analytics = article.querySelector<HTMLAnchorElement>('a[href$="/analytics"]')
    const raw = analytics?.getAttribute('aria-label') || analytics?.title || ''
    const count = raw.replace(/[\u00a0\u202f]/g, ' ').match(/([\d, ]+(?:\.\d+)?)\s*([kmb万萬亿億千])?\s*(?:views?\b|次观看|次查看|次瀏覽)/i)
    const scale = new Map([['k', 1e3], ['m', 1e6], ['b', 1e9], ['万', 1e4], ['萬', 1e4], ['亿', 1e8], ['億', 1e8], ['千', 1e3]])
    const views = count ? Number(count[1].replace(/[, ]/g, '')) * (scale.get(count[2]?.toLowerCase()) || 1) : NaN
    // 新版页面有时只提供相对日期，帖子 ID 的高位仍可用于得到发布时间。
    const timestamp = Date.parse(article.querySelector('time')?.getAttribute('datetime') || '') ||
      Number(BigInt(post.id) >> 22n) + 1288834974657
    const hoursSincePost = (Date.now() - timestamp) / 3_600_000
    if (!analytics || !Number.isFinite(views) || hoursSincePost < 1 / 60) {
      existing?.remove()
      return
    }
    const compact = settings.readVelocityDensity === 'compact'
    const viewsPerHour = Math.round(views / hoursSincePost)
    const countLabel = new Intl.NumberFormat('zh-CN', { notation: 'compact', maximumFractionDigits: compact ? 0 : 1 })
      .format(viewsPerHour)
    const label = compact ? `${countLabel}/时` : `${countLabel} 浏览/小时`
    const badge = existing || document.createElement('span')
    badge.setAttribute('data-capybara-read-velocity', settings.readVelocityDensity)
    badge.title = '累计浏览量 ÷ 发布至今的小时数'
    badge.setAttribute('aria-label', `每小时 ${countLabel} 次浏览`)
    if (badge.textContent !== label) badge.textContent = label
    const footer = analytics.closest('[role="group"]')
    // 占用互动栏下方自己的行，避开 X 按固定宽度排列的互动按钮。
    if (footer && article.contains(footer)) {
      if (footer.nextElementSibling !== badge) footer.after(badge)
    } else if (badge.parentElement !== article) {
      article.append(badge)
    }
  }

  function visibleMenus(): Element[] {
    return [...document.querySelectorAll(menuSelector)]
      .filter((menu) => menu.getClientRects().length > 0 && getComputedStyle(menu).visibility !== 'hidden')
  }

  function trackMenu(control: HTMLElement, blockShortcut: boolean): void {
    const source = posts.get(control)
    if (!source) return
    if (pending?.control === control && pending.menu?.isConnected && !blockShortcut) {
      pending = undefined
      return
    }
    pending = { control, post: source.post, previousMenus: new Set(visibleMenus()), openUntil: Date.now() + 2500, blockShortcut }
  }

  document.addEventListener('click', (event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return
    if (interceptImages && event.button === 0 && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey &&
        !event.defaultPrevented && !window.getSelection()?.toString()) {
      const photo = event.target.closest('a[href*="/photo/"]')
      const image = event.target.closest('img') || photo?.querySelector('img')
      const imageUrl = image instanceof HTMLImageElement ? URL.parse(image.currentSrc || image.src) : null
      const article = owner(event.target)
      const post = article && readPost(article)
      if (article && post && imageUrl?.origin === 'https://pbs.twimg.com' && imageUrl.pathname.startsWith('/media/')) {
        const capture = capturePost(article, post)
        if (capture.attachments.some((asset) => asset.kind === 'image' && URL.parse(asset.url)?.pathname === imageUrl.pathname)) {
          event.preventDefault()
          event.stopImmediatePropagation()
          emit({ type: 'preview_image', post: capture, imageKey: imageUrl.pathname })
          return
        }
      }
    }
    const control = event.target.closest(menuControlSelector)
    if (control instanceof HTMLElement && posts.has(control)) trackMenu(control, false)
    else if (!event.target.closest(menuSelector) && !event.target.closest('[data-capybara-post-action]')) pending = undefined
  }, true)

  function refreshMenu(): void {
    const context = pending
    if (!context) return
    const menus = visibleMenus()
    if (context.menu && menus.includes(context.menu)) return
    if (context.menu || !context.control.isConnected || Date.now() > context.openUntil) {
      pending = undefined
      return
    }
    const fresh = menus.filter((menu) => !context.previousMenus.has(menu))
    if (fresh.length !== 1) return
    const menu = fresh[0]

    // React can recycle the article while the portal opens.
    if (posts.get(context.control)?.post.id !== context.post.id) {
      pending = undefined
      return
    }
    context.menu = menu
    menu.querySelector('[data-capybara-hide-post]')?.remove()
    const action = document.createElement('button')
    action.type = 'button'
    action.setAttribute('role', 'menuitem')
    action.setAttribute('data-capybara-hide-post', '')
    action.textContent = '隐藏此帖（仅 Capybara）'
    action.addEventListener('click', (event) => {
      if (!event.isTrusted || pending !== context || posts.get(context.control)?.post.id !== context.post.id) return
      event.preventDefault()
      event.stopPropagation()
      pending = undefined
      context.control.click()
      const source = posts.get(context.control)
      if (source) emit({ type: 'hide_post', post: { ...context.post, preview: readBody(source.article).slice(0, 140) } })
    })
    const collect = document.createElement('button')
    collect.type = 'button'
    collect.setAttribute('role', 'menuitem')
    collect.setAttribute('data-capybara-collect-menu', '')
    collect.textContent = '收集到白板或本地'
    collect.addEventListener('click', (event) => {
      if (!event.isTrusted || pending !== context) return
      const source = posts.get(context.control)
      if (!source || source.post.id !== context.post.id) return
      event.preventDefault()
      event.stopPropagation()
      pending = undefined
      context.control.click()
      emit({ type: 'collect_post', post: capturePost(source.article, source.post) })
    })
    menu.querySelector('[data-capybara-collect-menu]')?.remove()
    menu.append(collect, action)

    if (context.blockShortcut && context.post.handle) {
      findBlockItem(menu, context.post.handle)?.click()
    }
  }

  return {
    refreshMenu,
    probeMedia,
    captureDetail(id: string) {
      for (const article of document.querySelectorAll(articleSelector)) {
        const post = readPost(article)
        if (post?.id === id) return capturePost(article, post)
      }
    },
    async openBlock(id: string, handle: string) {
      const article = [...document.querySelectorAll(articleSelector)].find((card) => {
        const post = readPost(card)
        return post?.id === id && post.handle === handle
      })
      const control = article?.querySelector<HTMLElement>(menuControlSelector)
      if (!control) return false
      control.click()
      for (let attempt = 0; attempt < 30; attempt++) {
        await new Promise((resolve) => setTimeout(resolve, 80))
        const item = visibleMenus().map((menu) => findBlockItem(menu, handle)).find(Boolean)
        if (!item) continue
        item.click()
        return true
      }
      return false
    },
    setHistoryEnabled(enabled: boolean) {
      if (historyEnabled !== enabled) {
        historyEnabled = enabled
        if (!enabled) {
          history.disconnect()
          observed.clear()
          batch.length = 0
          clearTimeout(historyTimer)
          historyTimer = undefined
        }
      }
      for (const article of observed.keys()) {
        if (!article.isConnected) {
          history.unobserve(article)
          observed.delete(article)
        }
      }
    },
    decorate(article: Element, settings: XReadingSettings): 'manual' | 'keyword' | '' {
      const post = readPost(article)
      if (!post) return ''
      if (settings.hiddenPostIds.includes(post.id)) return 'manual'
      if (settings.mutedKeywords.length) {
        const normalizedBody = normalize(readBody(article))
        if (settings.mutedKeywords.some((word) => normalizedBody.includes(word))) return 'keyword'
      }
      if (historyEnabled && !seen.has(post.id) && observed.get(article)?.id !== post.id) {
        history.unobserve(article)
        observed.set(article, post)
        history.observe(article)
      }
      const control = article.querySelector<HTMLElement>(menuControlSelector)
      if (control) {
        posts.set(control, { post, article })
        const shortcut = control.parentElement?.querySelector<HTMLButtonElement>('[data-capybara-post-action]')
        if (!shortcut) {
          const button = document.createElement('button')
          button.type = 'button'
          button.setAttribute('data-capybara-post-action', '')
          button.title = '在 X 上拉黑作者'
          button.textContent = '拉黑'
          button.addEventListener('click', (event) => {
            if (!event.isTrusted) return
            event.preventDefault()
            event.stopPropagation()
            trackMenu(control, true)
            control.click()
          })
          const collect = document.createElement('button')
          collect.type = 'button'
          collect.setAttribute('data-capybara-post-action', '')
          collect.textContent = '收集'
          collect.title = '收集到白板或本地'
          collect.addEventListener('click', (event) => {
            if (!event.isTrusted) return
            event.preventDefault()
            event.stopPropagation()
            const source = posts.get(control)
            if (source) emit({ type: 'collect_post', post: capturePost(source.article, source.post) })
          })
          const mute = document.createElement('button')
          mute.type = 'button'
          mute.setAttribute('data-capybara-post-action', '')
          mute.textContent = '屏蔽'
          mute.title = '在 Capybara 屏蔽此作者'
          mute.addEventListener('click', (event) => {
            const source = posts.get(control)
            if (!event.isTrusted || !source?.post.handle) return
            event.preventDefault()
            event.stopPropagation()
            emit({ type: 'mute_account', handle: source.post.handle })
          })
          control.before(collect, button, mute)
        }
        const mute = control.parentElement?.querySelector<HTMLElement>('[data-capybara-post-action][title="在 Capybara 屏蔽此作者"]')
        if (mute) mute.hidden = !post.handle
      }
      if (settings.quietMetrics) markMetricActions(article)
      updateReadVelocity(article, post, settings)
      return ''
    }
  }
}
