const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { app, BrowserWindow, session } = require('electron')
const project = path.resolve(__dirname, '..')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capybara-bookmarks-'))
process.chdir(dir)
app.setPath('userData',dir)
const wait = v => new Promise(r=>setTimeout(r,v))
async function until(fn) {
  for(let i=0;i<320;i++) {
    if(await fn())return
    await wait(100)
  }
  throw Error('timeout: '+fn)
}
let round=0
const page = second => {
  const entries=(second?[1,3]:[2,1]).map(id=>({
    entry_id: 'tweet-'+id,
    sort_index: String((BigInt(Date.UTC(2026,0,id===3?1:id===2?3:round===1?2:4))<<20n)+10n),
    content: {content: {tweet_results: {result: {
      rest_id:String(id), core:{user_results:{result:{core:{screen_name:'fixture'}}}},
      details:{created_at_ms: Date.UTC(2024,0,5-id),full_text:'test '+id},
      media_entities2:id===2?[{type:'video',media_url_https:'https://pbs.twimg.com/fixture.jpg',
        variants:[{content_type:'video/mp4',url:'https://video.twimg.com/fixture.mp4'}]}]:[]
    }}}}
  }))
  if(!second)entries.push({entry_id:'cursor-bottom',content:{value:'second'}})
  return {data:{bookmark_timeline_v2:{timeline:{instructions:[{entries}]}}}}
}
const route=async r=>{
  const u=new URL(r.url)
  if(u.pathname.endsWith('/BookmarkTimeline'))return Response.json(page(u.searchParams.has('cursor')))
  if(u.hostname!=='x.com')return Response.error()
  return new Response(`<!doctype html><nav><a href="/i/history">History</a></nav>
    <script>
    const source='/i/api/graphql/test/BookmarkTimeline'
    setTimeout(()=>{document.querySelector('a').onclick=async e=>{
      e.preventDefault()
      history.pushState({},'', '/i/history')
      await fetch(source)
      document.body.style.height='3000px'
      window.addEventListener('scroll',()=>fetch(source+'?cursor=second'),{once:true})
    }}, 450)
    </script>`,{headers:{'content-type':'text/html'}})
}
app.whenReady().then(async()=>{
  const partition=session.fromPartition('persist:capybara-x')
  partition.protocol.handle('https',route)
  session.defaultSession.protocol.handle('https',route)
  await partition.cookies.set({url:'https://x.com',name:'auth_token',value:'fixture',secure:true})
  await until(()=>BrowserWindow.getAllWindows().length)
  const host=BrowserWindow.getAllWindows()[0].webContents
  const run=code=>host.executeJavaScript(code)
  await run("window.capybara.invoke('x-browser:setConfig',{autoImportBookmarks:false})")
  await run("[...document.querySelectorAll('.side-item')].find(el=>el.children[1]?.textContent.trim()==='X').click()")
  await until(()=>run("!!document.querySelector('.xhub-tab')"))
  await run("document.querySelectorAll('.xhub-tab')[1].click()")
  for(round=1;round<=2;round++){
    await run("[...document.querySelectorAll('.xhub-btn')].find(b=>b.textContent.includes('同步书签')).click()")
    await until(()=>run("!!document.querySelector('.x-card video') && !document.querySelector('.xhub-btn:disabled')"))
    const rows=await run("window.capybara.invoke('items:list','all','','x_bookmark')")
    assert.deepEqual(rows.map(r=>r.url.slice(-1)),round===1?['2','1','3']:['1','2','3'])
    assert.equal(rows[0].x_bookmarked_at.slice(0,10),round===1?'2026-01-03':'2026-01-04')
    assert.equal(rows[0].published_at.slice(0,4),'2024')
    assert.equal(rows.find(r=>r.kind==='video').media_url,'https://video.twimg.com/fixture.mp4')
    await until(()=>run("document.querySelector('.x-card .xc-text')?.textContent === 'test "+(round===1?2:1)+"'"))
  }
  console.log('PASS bookmarks button, two pages, repeated row, video, publication vs saved dates, same-count reorder')
  app.exit(0)
}).catch(e=>{console.error(e);app.exit(1)})
require(project+'/out/main/index.js')
