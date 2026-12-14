import crypto from 'node:crypto'
import fs from 'node:fs/promises'
import path from 'node:path'
import { getDb, getImagesDir } from '../db'

export const directory = () => path.join(getImagesDir(), 'thumbs')
const key = (url: string) => URL.parse(url)?.href ?? url
const hash = (url: string) => crypto.createHash('sha1').update(url).digest('hex')
export const failurePath = (url: string) => path.join(directory(), hash(key(url)) + '.fail')

interface Entry { filename: string | null; verification: number }
export function cacheReader() {
  const query = getDb().prepare('SELECT filename,verification FROM bookmark_thumbnails WHERE url=?')
  return (url: string) => (query.get(key(url)) as unknown as Entry | undefined) ?? null
}

export function record(url: string, filename: string | null, verification = false) {
  getDb().prepare(`INSERT INTO bookmark_thumbnails(url,filename,verification) VALUES(?,?,?)
    ON CONFLICT(url) DO UPDATE SET filename=excluded.filename, verification=excluded.verification, updated_at=unixepoch()
    WHERE filename IS NOT excluded.filename OR verification != excluded.verification`)
    .run(key(url), filename, Number(verification))
}

// Include legacy filenames computed before URL normalization. Keep query strings and hash routes distinct.
function candidates(url: string, entry: Entry | null) {
  const names = new Set<string>()
  if (entry?.filename && /^[a-f0-9]{40}\.jpg$/.test(entry.filename)) names.add(entry.filename)
  names.add(hash(key(url)) + '.jpg')
  names.add(hash(url) + '.jpg')
  return [...names]
}

async function valid(name: string) {
  const file = await fs.open(path.join(directory(), name), 'r').catch(() => null)
  if (!file) return false
  try {
    const { size } = await file.stat()
    if (size < 128) return false
    const ends = Buffer.alloc(4)
    await file.read(ends, 0, 2, 0)
    await file.read(ends, 2, 2, size - 2)
    return ends.readUInt16BE(0) === 0xffd8 && ends.readUInt16BE(2) === 0xffd9
  } catch {
    return false
  } finally {
    await file.close()
  }
}

export async function cached(url: string, files?: Set<string>, entry = cacheReader()(url)) {
  for (const name of candidates(url, entry)) {
    if ((!files || files.has(name)) && await valid(name)) return name
  }
  return null
}

export async function cachedThumbs(urls: string[]) {
  const names = new Set(await fs.readdir(directory()).catch(() => []))
  const lookup = cacheReader()
  return Object.fromEntries(urls.map(url => {
    const name = candidates(url, lookup(url)).find(name => names.has(name))
    return [url, name ? 'thumbs/' + name : null]
  }))
}

export async function saveThumb(url: string, bytes: Buffer) {
  await fs.mkdir(directory(), { recursive: true })
  const name = hash(key(url)) + '.jpg'
  const target = path.join(directory(), name)
  await fs.writeFile(target + '.part', bytes)
  await fs.rename(target + '.part', target)
  record(url, name)
  await fs.unlink(failurePath(url)).catch(() => {})
  return 'thumbs/' + name
}
