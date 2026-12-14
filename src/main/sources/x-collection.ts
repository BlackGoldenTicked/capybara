import { app, net } from 'electron'
import { execFile } from 'node:child_process'
import { lookup } from 'node:dns/promises'
import { constants, createWriteStream, existsSync, rmSync } from 'node:fs'
import { copyFile, link, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { get } from 'node:https'
import type { IncomingMessage } from 'node:http'
import { BlockList, isIP } from 'node:net'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { XAttachment, XCollectionResult, XPostCapture } from '../../shared/x-browser'
import { assetDisposition } from '../../shared/x-reader-actions'
import { addCard, addLink, getDb, getAssetsDir, listBoards, listCards } from '../db'
import { fetchXPublicVideoSources } from '../lib/x-card-cache'

const run = promisify(execFile)
const collectors = new Set<string>()
const mediaHosts = new Set(['pbs.twimg.com', 'video.twimg.com'])
const fileExtensions = new Set(['.pdf', '.zip', '.gz', '.docx', '.xlsx', '.pptx', '.txt', '.md', '.csv', '.epub', '.json', '.tar', '.7z', '.mp3', '.m4a', '.ogg', '.opus', '.wav', '.flac', '.aac'])
const reserved = new BlockList()
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 3]
] as const) reserved.addSubnet(network, prefix)

export function parseXPostLocation(value: unknown): { id: string; handle: string; url: string } | undefined {
  if (typeof value !== 'string') return
  const url = URL.parse(value)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port ||
      !['x.com', 'twitter.com', 'www.x.com', 'www.twitter.com'].includes(url.hostname)) return
  const post = url.pathname.match(/^\/(?:([a-z0-9_]{1,15})\/status|i\/(?:web\/)?status)\/(\d{1,22})\/?$/i)
  if (!post) return
  const handle = post[1]?.toLowerCase() || ''
  return { id: post[2], handle, url: `https://x.com/${handle ? handle + '/status' : 'i/status'}/${post[2]}` }
}

function parseAttachment(raw: unknown): XAttachment | undefined {
  if (!raw || typeof raw !== 'object' || !('kind' in raw) || !('url' in raw) || typeof raw.url !== 'string') return
  const url = URL.parse(raw.url)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) return
  const extension = path.extname(url.pathname).toLowerCase()
  if (raw.kind === 'image' && url.hostname === 'pbs.twimg.com' && url.pathname.startsWith('/media/')) {
    url.searchParams.set('name', 'orig')
    return { kind: 'image', url: url.href }
  }
  if (raw.kind === 'video' && url.hostname === 'video.twimg.com' && ['.mp4', '.m3u8'].includes(extension)) {
    return { kind: 'video', url: url.href }
  }
  if (raw.kind === 'audioLink' && ['x.com', 'twitter.com'].includes(url.hostname) && /^\/i\/spaces\/[a-z0-9]+$/i.test(url.pathname)) {
    return { kind: 'audioLink', url: `https://x.com${url.pathname}` }
  }
  if (raw.kind === 'file' && fileExtensions.has(extension)) return { kind: 'file', url: url.href }
}

export function parseXPostCapture(raw: unknown): XPostCapture | undefined {
  if (!raw || typeof raw !== 'object' || !('url' in raw) || !('text' in raw) || typeof raw.text !== 'string') return
  const location = parseXPostLocation(raw.url)
  if (!location || ('id' in raw && raw.id !== location.id)) return
  const attachments = new Map<string, XAttachment>()
  if ('attachments' in raw && Array.isArray(raw.attachments)) {
    for (const source of raw.attachments.slice(0, 24)) {
      const asset = parseAttachment(source)
      if (asset) attachments.set(asset.url, asset)
    }
  }
  const assetOnly = 'assetOnly' in raw && raw.assetOnly === true
  if (assetOnly && (!('attachments' in raw) || !Array.isArray(raw.attachments) ||
      raw.attachments.length !== 1 || attachments.size !== 1)) return
  return {
    ...location,
    text: raw.text.slice(0, 30_000),
    publishedAt: 'publishedAt' in raw && typeof raw.publishedAt === 'string' && Number.isFinite(Date.parse(raw.publishedAt))
      ? new Date(raw.publishedAt).toISOString() : '',
    attachments: [...attachments.values()],
    assetOnly,
    unavailableVideos: !assetOnly && 'unavailableVideos' in raw && typeof raw.unavailableVideos === 'number'
      ? Math.min(12, Math.max(0, Math.trunc(raw.unavailableVideos) || 0)) : 0
  }
}

async function downloadPublicFile(url: URL, output: string, signal: AbortSignal): Promise<void> {
  // Resolve once and pin the address. File links carry no X session cookies.
  const addresses = await lookup(url.hostname, { all: true, family: 4 })
  const target = addresses.find(({ address }) => isIP(address) === 4 && !reserved.check(address))
  if (!target || addresses.some(({ address }) => reserved.check(address))) throw new Error('文件地址不可用')
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    const request = get(url, { family: 4, signal, lookup: (_host, _opts, callback) => callback(null, target.address, 4) }, resolve)
    request.once('error', reject)
  })
  if (response.statusCode !== 200) {
    response.destroy()
    throw new Error('文件链接无法直接下载')
  }
  await pipeline(response, createWriteStream(output, { flags: 'wx' }), { signal })
}

function fileName(asset: XAttachment, index: number): string {
  const source = new URL(asset.url)
  if (asset.kind === 'audioLink') return `音频链接-${index + 1}.webloc`
  if (asset.kind === 'video') return `视频-${index + 1}.mp4`
  if (asset.kind === 'image') {
    const hint = source.searchParams.get('format') || path.extname(source.pathname).slice(1)
    const format = /^(?:jpeg|jpg|png|webp|gif|avif)$/i.test(hint) ? hint.toLowerCase() : 'jpg'
    return `图片-${index + 1}.${format}`
  }
  const base = path.basename(decodeURIComponent(source.pathname)).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').slice(-110)
  return `${index + 1}-${base}`
}

async function download(asset: XAttachment, output: string): Promise<void> {
  const url = new URL(asset.url)
  if (asset.kind === 'audioLink') {
    await writeFile(output, `<?xml version="1.0" encoding="UTF-8"?><plist version="1.0"><dict><key>URL</key><string>${url.href}</string></dict></plist>`, { flag: 'wx' })
    return
  }
  const signal = AbortSignal.timeout(5 * 60_000)
  if (asset.kind === 'video' && url.pathname.toLowerCase().endsWith('.m3u8')) {
    const ffmpeg = ['/opt/homebrew/bin/ffmpeg', '/usr/local/bin/ffmpeg', '/usr/bin/ffmpeg'].find(existsSync)
    if (!ffmpeg) throw new Error('分段视频需要 FFmpeg')
    await run(ffmpeg, ['-nostdin', '-loglevel', 'error', '-protocol_whitelist', 'https,tls,tcp,crypto',
      '-i', url.href, '-c', 'copy', output], { signal, maxBuffer: 64 * 1024 })
    return
  }
  if (!mediaHosts.has(url.hostname)) return downloadPublicFile(url, output, signal)
  const response = await net.fetch(url.href, { credentials: 'omit', redirect: 'error', signal })
  if (!response.ok || !response.body) throw new Error('素材下载失败')
  const reader = response.body.getReader()
  async function* chunks() {
    try {
      for (;;) {
        const chunk = await reader.read()
        if (chunk.done) return
        yield chunk.value
      }
    } finally {
      await reader.cancel().catch(() => {})
      reader.releaseLock()
    }
  }
  await pipeline(Readable.from(chunks()), createWriteStream(output, { flags: 'wx' }), { signal })
}

function attachmentLabel(kind: XAttachment['kind']): string {
  return kind === 'image' ? '图片' : kind === 'video' ? '视频' : kind === 'audioLink' ? '音频链接' : '附件'
}

export function xDownloadDirectory(): string {
  return path.join(app.getPath('downloads'), 'Capybara X')
}

// Publish a completed file without overwriting an earlier export, even if
// Finder or another process creates the same name while we are downloading.
async function publishDownload(staged: string, root: string, prefix: string): Promise<string> {
  const { name, ext } = path.parse(staged)
  for (let n = 1; ; n++) {
    const suffix = n === 1 ? '' : ` (${n})`
    const target = path.join(root, `${prefix}-${name}${suffix}${ext}`)
    try {
      await link(staged, target).catch((error: NodeJS.ErrnoException) => {
        // Some external Downloads volumes don't support hard links.
        if (error.code !== 'ENOTSUP' && error.code !== 'EPERM' && error.code !== 'EXDEV') throw error
        return copyFile(staged, target, constants.COPYFILE_EXCL)
      })
      return target
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
    }
  }
}

function getExistingAssets(boardId: number, postId: string) {
  const assets = new Map<string, number>()
  for (const card of listCards(boardId)) {
    try {
      const data = JSON.parse(card.payload || '{}')
      if (data.xPostId === postId && typeof data.xAssetUrl === 'string' &&
          (card.kind === 'link' || (typeof data.file === 'string' && existsSync(path.join(getAssetsDir(), data.file))))) {
        assets.set(data.xAssetUrl, card.id)
      }
    } catch { /* 旧版卡片可能没有载荷 */ }
  }
  return assets
}

export async function collectXPost(raw: unknown, destination: 'local' | 'board', boardId?: number): Promise<XCollectionResult> {
  const capture = parseXPostCapture(raw)
  if (!capture) throw new Error('无法识别这条 X 帖子')
  if (destination !== 'local' && destination !== 'board') throw new Error('无效的保存位置')
  const board = destination === 'board' ? listBoards().find((candidate) => candidate.id === boardId) : undefined
  if (destination === 'board' && !board) throw new Error('请选择一个可用白板')
  const key = `${board?.id ?? 'local'}:${capture.id}`
  if (collectors.has(key)) throw new Error('正在保存这条帖子')
  collectors.add(key)

  let staging = ''
  try {
    const root = board ? getAssetsDir() : xDownloadDirectory()
    await mkdir(root, { recursive: true })
    staging = await mkdtemp(path.join(board ? root : app.getPath('temp'), '.x-collect-'))
    const prefix = `${capture.handle || 'x'}-${capture.id}`
    const assets = [...capture.attachments]
    let unavailable = capture.unavailableVideos
    if (unavailable) {
      const known = new Set(assets.map((asset) => asset.url))
      for (const url of await fetchXPublicVideoSources(capture.id)) {
        const asset = parseAttachment({ kind: 'video', url })
        if (asset && !known.has(asset.url) && unavailable > 0) {
          assets.push(asset)
          known.add(asset.url)
          unavailable--
        }
      }
    }

    const outcomes: Array<{ asset: XAttachment; file?: string }> = []
    const alreadySaved = board ? getExistingAssets(board.id, capture.id) : new Set<string>()
    // One streaming transfer at a time keeps memory independent of file size.
    for (const [index, asset] of assets.entries()) {
      const disposition = assetDisposition(asset, destination, alreadySaved.has(asset.url), false)
      if (disposition === 'reuse' || disposition === 'link') {
        outcomes.push({ asset })
        continue
      }
      let target = ''
      try {
        target = path.join(staging, fileName(asset, index))
        await download(asset, target)
        if (!(await stat(target)).size) throw new Error('下载内容为空')
        outcomes.push({ asset, file: board ? target : await publishDownload(target, root, prefix) })
      } catch {
        if (target) await rm(target, { force: true }).catch(() => {})
        outcomes.push({ asset })
        unavailable++
      }
    }

    const title = capture.text.split('\n').find((line) => line.trim())?.slice(0, 90) || (capture.handle ? `@${capture.handle} 的帖子` : 'X 帖子')
    const body = [capture.text, capture.handle ? `作者 @${capture.handle}` : '', capture.publishedAt, capture.url].filter(Boolean).join('\n\n')
    let saved = outcomes.filter((item) => item.file).length
    if (!board) {
      const files = outcomes.map(({ asset, file }) =>
        `- [${attachmentLabel(asset.kind)}${file ? '' : '（原链接）'}](${file ? encodeURIComponent(path.basename(file)) : asset.url})`)
      if (!capture.assetOnly) {
        const note = path.join(staging, '帖子.md')
        await writeFile(note, [`# ${title}`, body, ...files].join('\n\n'), 'utf8')
        await publishDownload(note, root, prefix)
      }
      if (capture.assetOnly && !saved) {
        throw new Error('无法下载所选素材，请确认原帖仍可访问')
      }
      return { directory: root, saved, unavailable }
    }

    if (!listBoards().some((entry) => entry.id === board.id)) throw new Error('目标白板已删除')
    const cards = listCards(board.id)
    const matchingCards = cards.flatMap((card) => {
      try {
        const data = JSON.parse(card.payload || '{}')
        return data.xPostId === capture.id ? [{ card, data }] : []
      } catch { return [] }
    })
    const post = matchingCards.find(({ card, data }) => card.kind === 'link' && !data.xAssetUrl)
    const y = cards.reduce((bottom, card) => Math.max(bottom, card.y + card.h), 16) + 48
    const existing = getExistingAssets(board.id, capture.id)
    const planned = outcomes.map(({ asset, file }) => ({
      asset, file, disposition: assetDisposition(asset, 'board', existing.has(asset.url), !!file)
    }))
    if (capture.assetOnly && !planned.some(item => item.disposition !== 'failed')) {
      throw new Error('未能保存所选素材，未向白板写入卡片')
    }
    // Downloads finish before this synchronous transaction. A failed link must not leave orphan cards.
    const db = getDb()
    const staged: string[] = []
    db.exec('SAVEPOINT x_collect')
    try {
      const card = post?.card || addCard({
        board_id: board.id, kind: 'link', item_id: null, x: 64, y, w: 360, h: 200,
        title, body, payload: JSON.stringify({ url: capture.url, xPostId: capture.id })
      })
      saved = 0
      for (const { asset, file, disposition } of planned) {
        if (disposition === 'failed') continue
        let id = existing.get(asset.url)
        if (id === undefined) {
          const isLink = disposition === 'link'
          const created = addCard({
            board_id: board.id, kind: asset.kind === 'audioLink' ? 'link' : asset.kind,
            item_id: null, x: 480 + saved % 3 * 300,
            y: y + Math.floor(saved / 3) * 208, w: 272, h: asset.kind === 'file' ? 96 : 176,
            title: file ? path.basename(file) : 'X Space 音频链接', body: '', _sourcePath: file,
            payload: JSON.stringify({ xPostId: capture.id, xAssetUrl: asset.url, ...(isLink && { url: asset.url }) })
          }, true)
          id = created.id
          if (file) staged.push(path.join(getAssetsDir(), String(id) + path.extname(file)))
        }
        addLink(board.id, card.id, id, attachmentLabel(asset.kind))
        saved++
      }
      db.exec('RELEASE x_collect')
      return { cardId: card.id, saved, unavailable }
    } catch (error) {
      db.exec('ROLLBACK TO x_collect; RELEASE x_collect')
      for (const file of staged) rmSync(file, { force: true })
      throw error
    }
  } finally {
    collectors.delete(key)
    if (staging) await rm(staging, { recursive: true, force: true }).catch(() => {})
  }
}
