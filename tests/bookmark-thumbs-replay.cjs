// npm run build && node_modules/.bin/electron tests/bookmark-thumbs-replay.cjs
const { app, BrowserWindow, session, nativeImage } = require('electron')
const { DatabaseSync } = require('node:sqlite')
const { createHash } = require('node:crypto')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const assert = require('node:assert/strict')

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'capy-previews-'))
process.chdir(base)
os.homedir = () => base
const root = path.join(base, 'Library', 'Application Support', 'Google', 'Chrome')
for (const profile of ['Default', 'Profile 1']) {
  fs.mkdirSync(path.join(root, profile), { recursive: true })
  fs.writeFileSync(path.join(root, profile, 'Bookmarks'), JSON.stringify({ roots: {
    bookmark_bar: { children: (profile === 'Default' ? ['unselected'] : ['visible', 'protected']).map(name =>
      ({ type: 'url', name, url: 'https://fixture.invalid/' + name })) }
  } }))
}
app.setPath('userData', base)
app.setPath('downloads', base)
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
setTimeout(() => { console.error('Preview replay deadline'); app.exit(1) }, 90000).unref()

const url = name => 'https://fixture.invalid/' + name
async function until(fn, label) {
  for (let i = 0; i < 320; i++) {
    if (await fn()) return
    await new Promise(resolve => setTimeout(resolve, 100))
  }
  throw new Error('timeout: ' + label)
}

app.whenReady().then(async () => {
  const requests = []
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (_, cb) => cb({ cancel: true }))
  session.fromPartition('bookmark-capture').protocol.handle('https', request => {
    const name = new URL(request.url).pathname.slice(1)
    requests.push(name)
    if (name === 'protected') return new Response('<title>Just a moment...</title><body id="challenge-stage">Cloudflare Verify you are human</body>', { headers: { 'content-type': 'text/html' } })
    if (name === 'stalled') return new Promise(() => {})
    return new Response('<body style="font:80px system-ui;background:linear-gradient(blue,red)">Website ' + name + '</body>',
      { status: name === 'error' ? 503 : 200, headers: { 'content-type': 'text/html' } })
  })
  await until(() => BrowserWindow.getAllWindows().length, 'window')
  const wc = BrowserWindow.getAllWindows()[0].webContents
  const data = app.getPath('userData')
  assert.ok(fs.realpathSync(data).startsWith(fs.realpathSync(base) + '/'))
  const db = new DatabaseSync(path.join(data, 'capybara.db'))
  const dir = path.join(data, 'images', 'thumbs')
  fs.mkdirSync(dir, { recursive: true })
  const file = (name, ext = '.jpg') => path.join(dir, createHash('sha1').update(url(name)).digest('hex') + ext)
  const insert = db.prepare('INSERT INTO bookmark_links(folder_id,title,url,add_date) VALUES(1,?,?,?)')
  for (const name of ['cached','broken','legacy','error','retry']) insert.run(name, url(name), 1)
  insert.run('invalid', 'file:///invalid', 2)
  const cached = nativeImage.createFromBitmap(Buffer.alloc(64 * 64 * 4, 255), { width: 64, height: 64 }).toJPEG(80)
  fs.writeFileSync(file('cached'), cached)
  fs.writeFileSync(file('broken'), 'bad')
  fs.writeFileSync(file('legacy', '.fail'), '')
  fs.writeFileSync(file('retry', '.fail'), JSON.stringify({ attempts: 2, after: Date.now() + 600000 }))
  await until(() => requests.length > 0, 'automatic startup without opening library')
  const invoke = (name, ...args) => wc.executeJavaScript('window.capybara.invoke(' +
    ['bookmarks:' + name, ...args].map(value => JSON.stringify(value)).join(',') + ')')
  const idle = async () => (await invoke('thumbStatus')).pending === 0
  await until(idle, 'drain startup queue')
  assert.deepEqual([...requests].sort(), ['broken', 'error', 'legacy'])
  assert.equal((await invoke('thumbStatus')).deferred, 2)
  assert.equal(fs.existsSync(file('legacy', '.fail')), false)
  assert.equal(JSON.parse(fs.readFileSync(file('error', '.fail'))).attempts, 1)
  assert.deepEqual(fs.readFileSync(file('cached')), cached)
  for (const name of ['broken', 'legacy']) assert.equal(nativeImage.createFromPath(file(name)).getSize().width, 640)
  await invoke('pauseThumbs', true)
  for (const name of ['visible','other']) await invoke('add', 1, name, url(name))
  await until(async () => (await invoke('thumbStatus')).pending === 2, 'queue while paused')
  assert.equal(requests.length, 3)
  await invoke('prioritize', [url('visible')])
  await invoke('pauseThumbs', false)
  await until(idle, 'resume newly saved websites')
  assert.deepEqual(requests.slice(3), ['visible', 'other'])
  assert.equal(fs.readdirSync(dir).filter(f => f.endsWith('.part')).length, 0)
  assert.equal(Object.values(await invoke('thumbs', [url('visible'), url('other')])).filter(Boolean).length, 2)
  console.log('PASS startup and queue')
  assert.equal(db.prepare('SELECT filename FROM bookmark_thumbnails WHERE url=?').get(url('cached')).filename, path.basename(file('cached')))
  fs.unlinkSync(file('other'))
  await invoke('tree')
  await until(() => fs.existsSync(file('other')), 'opening library repairs missing files')
  assert.equal(requests.at(-1), 'other')
  if (process.platform === 'darwin') {
    const profiles = await invoke('detectBrowsers')
    assert.deepEqual(profiles.map(p => p.id).sort(), ['chrome:Default','chrome:Profile 1'])
    const id = db.prepare('SELECT id FROM bookmark_links WHERE url=?').get(url('visible')).id
    await invoke('deleteLink', id)
    const opts = { profileId: 'chrome:Profile 1', groupByProfile: true }
    assert.equal((await invoke('importFromBrowser', opts)).added, 2)
    assert.equal((await invoke('importFromBrowser', opts)).added, 0)
    await until(async () => (await invoke('thumbStatus')).verification.includes(url('protected')), 'challenge detected')
    assert.equal(fs.existsSync(file('protected')), false)
    assert.equal(requests.filter(n => n === 'visible').length, 1)
    assert.equal(requests.includes('unselected'), false)
    await invoke('verifyThumb', url('protected'))
    const child = BrowserWindow.getAllWindows().find(win => win.webContents !== wc && win.isVisible())
    assert.ok(child)
    await until(() => !child.webContents.isLoadingMainFrame(), 'interactive verification window')
    await child.webContents.loadURL(url('verified'))
    await until(() => fs.existsSync(file('protected')), 'verified page saved')
    await until(() => child.isDestroyed(), 'verification finished')
    assert.equal((await invoke('thumbStatus')).verification.length, 0)
  }
  console.log('PASS repair and profile reuse')
  await invoke('prioritize', [url('stalled')])
  await invoke('add', 1, 'stalled', url('stalled'))
  await until(() => requests.includes('stalled'), 'start hung request')
  await invoke('add', 1, 'after', url('after'))
  await until(() => fs.existsSync(file('after')), 'other pages continue after timeout')
  assert.ok(fs.existsSync(file('stalled', '.fail')))
  assert.deepEqual(requests.slice(-2), ['stalled', 'after'])
  console.log('PASS rescan, profile import, challenge, manual verification, timeout recovery, startup, local reuse, broken JPEG, legacy retry, HTTP failure backoff, pause, priority, additions')
  db.close()
  app.exit(0)
}).catch(e => { console.error(e); app.exit(1) })
require(path.resolve(__dirname, '../out/main/index.js'))
