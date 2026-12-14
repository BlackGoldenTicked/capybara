const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const os = require('node:os')
const { app, BrowserWindow, session } = require('electron')
// The synthetic window can be behind the editor. Do not suspend its rAF while asserting frame timing.
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows')
app.commandLine.appendSwitch('disable-renderer-backgrounding')
app.commandLine.appendSwitch('disable-background-timer-throttling')
const project = path.resolve(__dirname, '..')
const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'capybara-timeline-replay-'))
process.chdir(directory)
app.setPath('userData',directory)
app.setPath('downloads',directory)
const wait = v => new Promise(r=>setTimeout(r,v))
setTimeout(()=>{console.error('replay deadline');app.exit(1)}, 80000).unref()
async function until(fn, label) {
  for(let i=0;i<100;i++) {
    try { const result = await fn(); if(result) return result } catch(error) { if(i===99) throw error }
    await wait(100)
  }
  throw Error(label)
}
let newest = 150
let waitForHead
let loadCount = 0
let statusLoads = 0
let followingSent=0
const headTest=process.env.CAPYBARA_TIMELINE_HEAD_TEST==='1'
const deepTest=process.env.CAPYBARA_TIMELINE_DEEP_TEST==='1'
const loadTest=deepTest||process.env.CAPYBARA_TIMELINE_LOAD_TEST==='1'
const requests=[]
let headError=false
let rateLimited=true
let releaseThird, releaseFifth
const third=new Promise(resolve=>{releaseThird=resolve})
const fifth=new Promise(resolve=>{releaseFifth=resolve})
const perfEnabled=process.env.CAPYBARA_TIMELINE_PERF === '1'
const html = `<!doctype html><body style="margin:0"><header role="banner" style="position:fixed;width:125px"><nav><a data-testid="AppTabBar_Home_Link" href="/home">Home</a></nav><button data-testid="SideNav_AccountSwitcher_Button">@fixture</button></header>
<main style="margin-left:35vw"><div data-testid="primaryColumn">
<div role="tablist" style="position:fixed;top:0;z-index:9999;width:100%"><button role="tab" aria-selected="true">For you</button><button role="tab" aria-selected="false">Following</button></div>
<button id="new" hidden>Show 35 new posts</button>
<article><div data-testid="tweetText">Only one DOM post</div><a href="/fixture/status/150"><time datetime="2026-12-01">Dec 1</time></a></article>
<div style="height:1500px"></div></div></main>
<script>
let page = 0;
let tab = 'HomeTimeline';
function load(cursor) {
  const route = '/i/api/graphql/fixture/'+tab;
  const options = cursor ? { method:'POST', headers:{ 'Content-Type':'application/json' }, body: JSON.stringify({ variables:{cursor} }) } : {};
  return fetch(route, options).then(r=>{if(!r.ok && cursor)page--;
    if(${loadTest} && cursor && r.ok)document.querySelector('main [data-testid="primaryColumn"] > div:last-child').style.height=(1500+page*1000)+'px';
    return r.json()});
}
for(const button of document.querySelectorAll('[role=tab]')) button.onclick=()=>{
  document.querySelector('[aria-selected=true]').setAttribute('aria-selected','false')
  button.setAttribute('aria-selected','true');tab=button.textContent==='Following'?'HomeLatestTimelineQuery':'HomeTimeline';page=0;load()
};
document.querySelector('#new').onclick=()=>{load();document.querySelector('#new').hidden=true;if(!${loadTest})page=0};
window.addEventListener('scroll',()=>{ window.scrollEvents=(window.scrollEvents||0)+1; if(scrollY>Math.min(550+(${loadTest}?page*1000:0), document.scrollingElement.scrollHeight-innerHeight-20) && page<${deepTest?13:loadTest?5:2}&&!window.loadingPage){window.loadingPage=true;load('page'+(++page)).finally(()=>window.loadingPage=false)} });
load();
</script>`
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 150 350"><rect width="150" height="350" fill="#387c98"/><circle cx="75" cy="40" r="24" fill="#f5bb43"/><circle cx="75" cy="300" r="24" fill="#f5bb43"/></svg>'
const body = id => ('\u6587\u7ae0 '+id+'。 ')+(id%7===0?('This is a long post with a text reading position. '.repeat(26)):'Readable full post '+id)
function tweet(id) {
 const images = id % 10 === 0 ? [1,2].map(n=>({id_str:String(id)+n,type:'photo',media_url_https:'https://pbs.twimg.com/media/sample'+n+'?format=png',original_info:{width:150,height:350}})) : []
 const quote=id===180?tweet(7180).content.itemContent.tweet_results:undefined
 if(id===7180)for(const [index,image] of images.entries()){
   image.id_str='180'+(index+1)
   image.media_url_https='https://pbs.twimg.com/media/quote'+(index+1)+'?format=png'
 }
 return {entryId:'tweet-'+id,content:{itemContent:{itemType:'TimelineTweet',tweet_results:{result:{rest_id:String(id),quoted_tweet_results:quote,core:{user_results:{result:{core:{screen_name:'fixture',name:'Fixture Author'}}}},legacy:{full_text:body(id),created_at:'Tue Dec 01 08:00:00 +0000 2026',extended_entities:{media:images}},views:{count:'200'}}}}}}
}
async function route(request) {
 const url=new URL(request.url)
 if(url.hostname==='x.com' && url.pathname.includes('/status/')){
   statusLoads++
   const id=url.pathname.split('/').pop()
   const body=`<!doctype html><style>
     body{margin:0} .shell{display:grid;grid-template-columns:72px 600px;justify-content:center}
     .columns{display:grid;grid-template-columns:600px 320px}
     main{box-sizing:border-box;width:600px;border-inline:1px solid} .sticky{position:sticky;top:0}
     #floats{position:fixed;bottom:20px;right:20px} section{min-height:1900px}
     </style><div class="shell"><div><nav><a href="/home">Home</a></nav></div>
     <div class="columns"><main><div><div class="sticky"><button>Back</button>Post</div>
     <h1 hidden>Conversation</h1><section><article id="detail"><a href="/fixture/status/${id}"><time>now</time></a>
     <p data-testid="tweetText">Full post ${id}</p><button aria-label="Ask Grok">Grok</button>
     <button id="respond">Reply</button></article><article id="reply">Native reply</article></section>
     </div></main><aside><form role="search">Search</form></aside></div></div>
     <div id="floats"><button aria-label="Grok">Grok</button><button aria-label="聊天">Chat</button></div>
     <dialog>Native dialog</dialog>
     <script>document.querySelector('#respond').onclick=()=>document.querySelector('dialog').showModal()</script>`
   return new Response(body,{headers:{'content-type':'text/html; charset=utf-8'}})
 }
 if(url.pathname.includes('/missing'))return new Response('missing',{status:404})
 if(url.hostname==='video.twimg.com')return new Response('fixture mp4 bytes',{headers:{'content-type':'video/mp4'}})
 if(url.hostname==='pbs.twimg.com' && url.pathname.endsWith('.mp3'))return new Response('fixture audio bytes')
 if(url.hostname==='pbs.twimg.com' && url.pathname.endsWith('.pdf'))return new Response('fixture document bytes')
 if(url.hostname==='pbs.twimg.com') return new Response(svg+'<!--'+url.pathname+'-->',{headers:{'content-type':'image/svg+xml'}})
 const json=(value)=>new Response(JSON.stringify(value),{headers:{'content-type':'application/json'}})
 if(url.pathname.includes('/graphql/')){
   const cursor=request.method==='POST' ? (await request.json()).variables?.cursor
     : JSON.parse(url.searchParams.get('variables')||'{}').cursor
   const following=url.pathname.endsWith('HomeLatestTimelineQuery')
   if(headTest && !following){
     requests.push(cursor||'head')
     const high=newest===400 ? (cursor?365:400) : cursor==='page2'?53:cursor==='page1'?103:newest
     const low=newest===400 ? (cursor?294:366) : cursor==='page2'?1:cursor==='page1'?51:newest===150?101:150
     const ids=Array.from({length:high-low+1},(_,i)=>high-i)
     if(!cursor && high>150)ids.reverse()
     const entries=ids.map(id=>{
       const entry=tweet(id)
       entry.content.itemContent.tweet_results.result.details={created_at_ms:String(Date.UTC(2026,11,1,0,0,id))}
       return entry
     })
     if(!cursor && high>150)entries.unshift({...entries.at(-2),entryId:'same-post-in-another-module-'+(high-1)})
     if(cursor!=='page2')entries.push({entryId:'cursor-bottom',content:{cursorType:'Bottom',value:cursor?'page2':'page1'}})
     if(!cursor&&waitForHead)await waitForHead
     return json({data:{home:{home_timeline_urt:{instructions:[{type:'TimelineAddEntries',entries}]}}}})
   }
   if(deepTest && !following){
     const n=cursor?Number(cursor.slice(4)):0
     requests.push(n)
     const ids=n===0?[100,1]:n<8?[100,1]:[101-n,100-n,1]
     const entries=ids.map(id=>{
       const entry=tweet(id)
       entry.content.itemContent.tweet_results.result.details={created_at_ms:String(Date.UTC(2026,11,1,0,0,id))}
       return entry
     })
     if(n<13)entries.push({entryId:'cursor-bottom',content:{cursorType:'Bottom',value:'page'+(n+1)}})
     return json({data:{home:{home_timeline_urt:{instructions:[{type:'TimelineAddEntries',entries}]}}}})
   }
   if(loadTest && !following){
     requests.push(cursor||'head')
     if(!cursor && headError)return new Response('{}',{status:503})
     if(cursor==='page3')await third
     if(cursor==='page4' && rateLimited){
       rateLimited=false
       return new Response('{}',{status:429,headers:{'retry-after':'2'}})
     }
     if(cursor==='page5')await fifth
     const [hi,lo,next] = ({
       head: newest===150 ? [150,150,1] : [newest,150,3],
       page1:[150,149,2], page2:[149,101,3], page3:[102,51,4], page4:[52,21,5], page5:[22,1,0]
     })[cursor||'head']
     const entries=Array.from({length:hi-lo+1},(_,i)=>tweet(hi-i))
     if(cursor==='page1')entries[1].content.itemContent.promotedMetadata={ad:true}
     if(next)entries.push({entryId:'cursor-bottom',content:{cursorType:'Bottom',value:'page'+next}})
     return json({data:{home:{home_timeline_urt:{instructions:[{type:'TimelineAddEntries',entries}]}}}})
   }
   const [high,low,next]=following ? [1900,901,undefined] : cursor==='page2' ? [53,1,undefined] : cursor==='page1'? [103,51,'page2'] : [newest,newest>150?150:101,'page1']
   const entries=Array.from({length:high-low+1},(_,i)=>tweet(high-i))
   if(next) entries.push({entryId:'cursor-bottom',content:{cursorType:'Bottom',value:next}})
   loadCount++
   if(!following&&!cursor&&waitForHead)await waitForHead
   const response=json({data:{home:{home_timeline_urt:{instructions:[{type:'TimelineAddEntries',entries}]}}}})
   if(following) followingSent=performance.now()
   return response
 }
 if(url.hostname==='x.com') return new Response(html,{headers:{'content-type':'text/html; charset=utf-8'}})
 return Response.error()
}
app.whenReady().then(async()=>{
 const partition=session.fromPartition('persist:capybara-x')
 partition.protocol.handle('https',route)
 session.defaultSession.protocol.handle('https', route)
 await partition.cookies.set({url:'https://x.com',name:'auth_token',value:'fixture-no-real-credentials',secure:true})
 const win=await until(()=>BrowserWindow.getAllWindows()[0],'application window')
 win.setSize(1440,950)
 win.show()
 app.focus({steal:true})
 win.focus()
 const host=win.webContents
 const inHost=(code)=>host.executeJavaScript(code)
 await inHost("window.capybara.invoke('x-browser:setConfig',{autoImportBookmarks:false,hideSidebar:true,hideNavigation:true,followTheme:false})")
 await inHost("[...document.querySelectorAll('.side-item')].find(el=>el.children[1]?.textContent.trim()==='X')?.click()")
 const view=await until(()=>win.contentView.children.find(child=>child.webContents&&child.webContents!==host),'app X view')
 const wc=view.webContents
 wc.setBackgroundThrottling(false)
 host.setBackgroundThrottling(false)
 const cdp=(m,p={})=>wc.debugger.sendCommand(m,p)
 const shadow=async()=>{
   await cdp('DOM.enable')
   await cdp('DOM.getDocument',{depth:1})
   const node=await wc.executeJavaScript("!!document.getElementById('capybara-x-reader')")
   if(!node)return
   const {result}=await cdp('Runtime.evaluate',{expression:"document.getElementById('capybara-x-reader')"})
   const {node:description}=await cdp('DOM.describeNode',{objectId:result.objectId,depth:2,pierce:true})
   if(!description.shadowRoots?.length)return
   return (await cdp('DOM.resolveNode',{backendNodeId:description.shadowRoots[0].backendNodeId})).object.objectId
 }
 let root=await until(shadow,'card reader overlay')
 const exec=async(fn,...args)=> {
   const {result,exceptionDetails}=await cdp('Runtime.callFunctionOn',{objectId:root,functionDeclaration:fn.toString(),arguments:args.map(value=>({value})),awaitPromise:true,returnByValue:true})
   if(exceptionDetails)throw Error(exceptionDetails.text)
   return result.value
 }
 const inspect=()=>exec(function(){
   const scroll=this.querySelector('.scroller')
   const top=scroll.getBoundingClientRect().top
   const all=[...this.querySelectorAll('.card')]
   const card=all.find(el=>{
     const rect=el.getBoundingClientRect()
     return rect.bottom>top+2 && rect.top<top+scroll.clientHeight
   })
   return {
     cols:getComputedStyle(this.querySelector('.list')).getPropertyValue('--cols').trim(),
     visible: all.filter(el=>el.getBoundingClientRect().bottom>top && el.getBoundingClientRect().top < scroll.getBoundingClientRect().bottom).map(el=>el.dataset.key),
     first:card?.dataset.key, y:card?.getBoundingClientRect().top-top,
     keys:all.map(el=>el.dataset.key), top:scroll.scrollTop, bar:this.querySelector('.bar').textContent
   }
 })
 const columns=async n=>{await inHost("window.capybara.invoke('x-browser:setConfig',{readerColumns:"+n+"})");return until(async()=>{const current=await inspect();return current.cols===String(n)&&current},'layout '+n)}
 const wheel=async delta=>{
   await exec(function(delta){
     const scroll=this.querySelector('.scroller')
     scroll.dispatchEvent(new WheelEvent('wheel',{deltaY:delta}))
     scroll.scrollTop+=delta
   },delta)
 }
 const click=async (selector,button='left')=>{
   const point=await exec(function(s){const r=this.querySelector(s).getBoundingClientRect();return{x:r.left+r.width/2,y:r.top+r.height/2}},selector)
   wc.focus()
   for(const type of ['mouseDown','mouseUp']) wc.sendInputEvent({type,x:Math.round(point.x),y:Math.round(point.y),button,clickCount:1})
   await wait(100)
 }
 const invoke=(name,...args)=>inHost('window.capybara.invoke(...'+JSON.stringify([name,...args])+')')
 if(headTest){
   const primary=()=>exec(function(){return this.querySelector('.primary').textContent})
   const show=async count=>{
     await wc.executeJavaScript("document.querySelector('#new').textContent='Show "+count+" new posts';document.querySelector('#new').hidden=false")
     await until(async()=> (await primary()).includes('X 提示更新'),'hint visible')
     assert.equal(await primary(),'X 提示更新 '+count+' 条','native count has an explicit source, separate from verified additions')
   }
   const latest=async id=>{
     await until(async()=>{
       const s=await inspect()
       return s.top<=2 && s.first==='tweet-'+id && (await primary())==='检查更新'
     },'expected head '+id)
     const rows=await exec(function(){return [...this.querySelectorAll('.card')].map(el=>Number(el.dataset.postId))})
     assert.ok(rows.length>2 && rows.every((v,i)=>v===id-i),JSON.stringify(rows))
   }
   const reload=async (selector,id)=>{
     const origin=await wc.executeJavaScript('performance.timeOrigin')
     const count=requests.length
     await click(selector)
     await until(async()=>await wc.executeJavaScript('performance.timeOrigin')!==origin,'real refresh after native control failed to load')
     root=await until(shadow,'new reader document')
     await latest(id)
     assert.equal(requests.length,count+1,'exactly one fallback request')
   }
   await latest(150)
   await wheel(3000)
   await wait(250)
   const saved=(await inspect()).first
   const back=async()=>{
     assert.equal(await exec(function(){return this.querySelector('.bar button:nth-child(2)').hidden}),false)
     await click('.bar button:nth-child(2)')
     await until(async()=> (await inspect()).visible.includes(saved),'same reading position')
     assert.ok((await inspect()).top>2000)
   }
   newest=185
   await show(35)
   await click('.primary')
   await latest(185)
   await back()
   newest=220
   await show(70)
   await click('.bar button:nth-child(3)')
   await latest(220)
   await back()
   console.log('PASS native 35/70 notices, repeated latest → return → latest and reverse-order data')
   await columns(2)
   newest=255
   await wc.executeJavaScript('load()')
   await until(async()=> (await primary())==='有 35 条新推文','verified 35 posts')
   newest=290
   await wc.executeJavaScript('load()')
   await wc.executeJavaScript('load()')
   await until(async()=> (await primary())==='有 70 条新推文','verified 70 after replay')
   assert.ok((await inspect()).visible.includes(saved))
   await click('.primary')
   await latest(290)
   await back()
   console.log('PASS verified 35 → 70, no repeated or duplicate-module counts, newest first in double columns')
   newest=291
   await reload('.bar button:nth-child(3)',291)
   await back()
   await show(70)
   await wc.executeJavaScript("document.querySelector('#new').onclick=()=>{document.querySelector('#new').hidden=true};true")
   newest=292
   await reload('.primary',292)
   await back()
   console.log('PASS return-to-latest without a notice fetches a real head, stale native button gets one fallback')
   await show(35)
   await click('.primary')
   await latest(292)
   assert.ok((await inspect()).bar.includes('暂无新推文'))
   await back()
   let releaseOld
   waitForHead=new Promise(resolve=>{releaseOld=resolve})
   newest=293
   const count=requests.length
   await wc.executeJavaScript('void load()')
   await until(()=>requests.length===count+1,'old request in flight')
   await show(70)
   let releaseNew
   waitForHead=new Promise(resolve=>{releaseNew=resolve})
   newest=294
   await click('.primary')
   await until(()=>requests.length===count+2,'explicit request in flight')
   releaseOld()
   await wait(1750)
   assert.ok((await primary()).includes('正在检查'),'late response must not complete explicit check')
   assert.equal(requests.length,count+2,'slow real response must not cause fallback')
   releaseNew()
   waitForHead=undefined
   await latest(294)
   await back()
   console.log('PASS no-change check, delayed prior request, slow new request and return anchor')
   const pages=requests.length
   for(let i=0;i<3;i++){await wheel(1000000);await wait(350)}
   await until(async()=> (await inspect()).visible.includes('tweet-1'),'history remains reachable')
   assert.deepEqual(requests.slice(pages),['page1','page2'])
   await wheel(-1000000)
   await latest(294)
   console.log('PASS only history fetched at bottom, latest still first after reading to the end')
   newest=295
   await wc.executeJavaScript('load()')
   await until(async()=> (await primary())==='有 1 条新推文','one cached update')
   newest=297
   await wc.executeJavaScript("document.querySelector('#new').hidden=false")
   await wait(150)
   const heads=requests.length
   await invoke('x-browser:navigate','reload')
   await latest(297)
   assert.deepEqual(requests.slice(heads),['head'])
   newest=400
   await show(35)
   await click('.primary')
   await latest(400)
   await wait(250)
   assert.deepEqual(requests.slice(heads),['head','head'],'no history fetch while displaying a new, unjoined head')
   await exec(function(){
     const s=this.querySelector('.scroller')
     s.scrollTop=0
   })
   await until(async()=>{
     const found=await exec(function(){
       const gap=this.querySelector('.gap button')
       if(gap){gap.scrollIntoView({block:'center'});return true}
       this.querySelector('.scroller').scrollTop+=420
     })
     return found
   },'display the join boundary')
   await click('.gap button')
   await until(async()=>await exec(function(){return !this.querySelector('.gap') && this.querySelector('.edge').textContent.includes('继续加载')}),'bridge completed')
   assert.deepEqual(requests.slice(heads),['head','head','page1'])
   await wheel(-1000000)
   await latest(400)
   console.log('PASS toolbar checked past cached data, disjoint refresh showed latest before fetching missing history')
   app.exit(0)
   return
 }
 if(deepTest){
   await until(()=>requests.length>=6,'duplicate overlap traversed')
   for(let i=0;i<15 && requests.length<14;i++){await wheel(100000);await wait(350)}
   assert.deepEqual(requests,Array.from({length:14},(_,i)=>i))
   await until(()=>exec(function(){return this.querySelector('.edge').textContent.includes('最早处')}),'last response received')
   await wheel(100000)
   await until(async()=>(await inspect()).keys.includes('tweet-87'),'bottom still loaded with stationary tail')
   await wc.executeJavaScript("document.querySelector('#new').textContent='显示 72 个帖子';document.querySelector('#new').hidden=false")
   await until(async()=>(await inspect()).bar.includes('X 提示更新 72 条'),'Chinese native count')
   console.log('PASS 13 cursor hops through seven duplicate pages and a fixed oldest post, Chinese 72 post notice')
   app.exit(0)
   return
 }
 if(loadTest){
   const footer=()=>exec(function(){const el=this.querySelector('.edge');return {label:el.textContent,disabled:el.querySelector('button')?.disabled}})
   const bottom=async()=>{await wheel(100000);await wait(250)}
   await until(async()=>requests.length===3 && (await inspect()).keys.includes('tweet-149'),'auto-fill short filtered pages')
   assert.deepEqual(requests,['head','page1','page2'])
   assert.equal((await inspect()).first,'tweet-150')
   console.log('PASS one-card first page, duplicates and promoted-only additions auto-fill')
   await bottom()
   await until(()=>requests.includes('page3'),'loading third page')
   newest=151
   await wc.executeJavaScript('load()')
   await until(async()=> (await inspect()).bar.includes('1 条新推文'),'parallel head arrived')
   assert.match((await footer()).label,/正在加载历史/)
   for(let i=0;i<8;i++)await wheel(800)
   assert.equal(requests.filter(id=>id==='page3').length,1)
   await click('.primary')
   await until(async()=> (await inspect()).bar.includes('历史加载后'),'manual refresh queued')
   releaseThird()
   await until(async()=> (await inspect()).first==='tweet-151','top accepts queued update')
   await click('.bar button:nth-child(2)')
   await until(async()=> (await inspect()).top>2500,'back to history')
   assert.deepEqual(requests,['head','page1','page2','page3','head'])
   console.log('PASS concurrent head did not finish pagination, one request per cursor and queued refresh')
   headError=true
   await wc.executeJavaScript("document.querySelector('#new').hidden=false")
   await until(async()=> (await inspect()).bar.includes('X 提示更新'),'native update notice')
   await click('.primary')
   await until(async()=> (await inspect()).bar.includes('加载失败'),'failed update visible at top')
   assert.ok((await inspect()).top>2500)
   assert.doesNotMatch((await footer()).label,/失败/)
   headError=false
   await bottom()
   await until(async()=> (await inspect()).bar.includes('限流'),'rate limit feedback')
   assert.equal((await footer()).disabled,true)
   await wheel(400)
   assert.equal(requests.filter(id=>id==='page4').length,1)
   await until(async()=> (await footer()).disabled===false,'history retry unlocked')
   await click('.edge button')
   await until(()=>requests.filter(id=>id==='page4').length===2,'one manual retry')
   await until(async()=> (await footer()).label.includes('继续加载'),'fourth page appended')
   console.log('PASS refresh failure keeps history scrollable and 429 respects Retry-After')
   await bottom()
   await until(()=>requests.includes('page5'),'fifth page')
   const before=(await inspect()).first
   await invoke('x-browser:switchTimeline','following')
   await until(async()=> (await inspect()).first==='tweet-1900','following switched')
   const followingAtSwitch=await inspect()
   releaseFifth()
   await wait(400)
   const followingAfter=await inspect()
   assert.equal(followingAfter.first,'tweet-1900',JSON.stringify({followingAtSwitch,followingAfter}))
   await invoke('x-browser:switchTimeline','for-you')
   await until(async()=> (await inspect()).visible.includes(before),'reading anchor on return')
   await bottom()
   await until(async()=> (await inspect()).visible.includes('tweet-1'),'late history retained')
   console.log('PASS late history isolated by tab and retained after returning')
   const saved=(await inspect()).first
   newest=153
   const origin=await wc.executeJavaScript('performance.timeOrigin')
   await invoke('x-browser:navigate','reload')
   await until(async()=> (await wc.executeJavaScript('performance.timeOrigin'))!==origin,'native reload without a hint')
   root=await until(shadow,'reader restored after reload')
   await until(async()=> (await inspect()).first==='tweet-153','new head after reload')
   assert.ok(await exec(function(){return !this.querySelector('.bar button:nth-child(2)').hidden}))
   await click('.bar button:nth-child(2)')
   await until(async()=> (await inspect()).visible.includes(saved),'saved reading position across document reload')
   console.log('PASS manual check without a native hint restores the prior reading position')
   app.exit(0)
   return
 }
 const one=await until(async()=>{const state=await inspect();return state.first && state},'first screen')
 assert.equal(one.first,'tweet-150','newest post starts at the top')
 assert.ok(one.top<=2)
 const two=await columns(2)
 assert.ok(two.visible.length>=2)
 assert.ok(two.visible.includes(one.first))
 assert.ok(Math.abs(two.y-one.y)<=4 || one.first!==two.first)
 await wait(150)
 const layout=await exec(function(){
   const rect=this.querySelector('.list').getBoundingClientRect()
   const lanes={}
   const gaps=[]
   for(const el of this.querySelectorAll('.card')){
     const r=el.getBoundingClientRect()
     if(lanes[r.x]) gaps.push(r.top-lanes[r.x])
     lanes[r.x]=r.bottom
   }
   return {gaps,columns:Object.keys(lanes).length,offset:(rect.left+rect.right-innerWidth)/2,covered:document.elementFromPoint(innerWidth/2,12)===this.host}
 })
 assert.equal(layout.columns,2)
 assert.ok(layout.covered && Math.abs(layout.offset)<=2,JSON.stringify(layout))
 assert.ok(layout.gaps.length>=3&&layout.gaps.every(g=>Math.abs(g-12)<1),JSON.stringify(layout))
 assert.equal(loadCount,1)
 console.log('PASS shared initial timeline and zero requests while switching columns',one.visible.length,two.visible.length)
 await until(async()=>{
   if(loadCount>=3)return true
   await wheel(3400)
   await wait(200)
   return loadCount>=3
 },'two historical pages').catch(async error=>{
   console.error(loadCount,await inspect(),await wc.executeJavaScript('[scrollY,window.scrollEvents,page,document.visibilityState]'))
   throw error
 })
 await wait(250)
 await wheel(100000)
 await wait(350)

 await until(async()=>(await inspect()).keys.includes('tweet-1'),'oldest card in history')
 const keysInBoth = async n => {
   await columns(n)
   const keys = new Set()
   await exec(function(){this.querySelector('.scroller').scrollTop=0})
   await until(async()=>(await inspect()).first==='tweet-150','settled at newest before traversal')
   for(let i=0;i<120;i++){
     await wait(30)
     const current=await inspect()
     current.keys.forEach(k=>keys.add(k))
     if(current.keys.includes('tweet-1'))break
     await exec(function(){const scroller=this.querySelector('.scroller'); scroller.scrollTop += scroller.clientHeight*.8})
   }
   return [...keys].sort()
 }
 const single=await keysInBoth(1)
 const double=await keysInBoth(2)
 assert.equal(single.length,150)
 assert.deepEqual(single,double)
 console.log('PASS both layouts reached the same 150 posts through downward pagination')
 // Pin a character in a long article and compare its exact viewport position.
 await columns(1)
 await exec(function(){const scroll=this.querySelector('.scroller'); scroll.scrollTop=scroll.scrollHeight})
 await wait(250)
 const anchorY=(index=320)=>exec(function(index){
   const body=this.querySelector('[data-key="tweet-70"] .body')
   const range=document.createRange()
   range.setStart(body.firstChild,index)
   range.setEnd(body.firstChild,index+1)
   return range.getBoundingClientRect().top-this.querySelector('.scroller').getBoundingClientRect().top
 },index)
 await until(()=>exec(function(){
   const body=this.querySelector('[data-key="tweet-70"] .body')
   if(!body){
     this.querySelector('.scroller').scrollTop-=600
     return false
   }
   body.scrollIntoView({block:'start',behavior:'instant'})
   return true
 }),'long post for anchor measurement')
 await wait(150)
 await wheel((await anchorY())+1)
 await wait(180)
 const index=await exec(function(){
   const text=this.querySelector('[data-key="tweet-70"] .body').firstChild
   const start=this.querySelector('.scroller').getBoundingClientRect().top
   const range=document.createRange()
   for(let i=0;i<text.length;i++){
     range.setStart(text,i)
     range.setEnd(text,i+1)
     if(range.getBoundingClientRect().bottom>start+2)return i
   }
 })
 const startY=await anchorY(index)
 const originalY=await anchorY()
 const drifts=[]
 for(const [readerColumns,hideNavigation] of [[1,false],[1,true],[2,true],[1,true]]){
   await invoke('x-browser:setConfig',{readerColumns,hideNavigation})
   await wait(230)
   const y=await anchorY(index)
   drifts.push(y-startY)
   assert.ok(Math.abs(y-startY)<=4,'anchor drift '+(y-startY)+' px, '+readerColumns+' columns, hidden '+hideNavigation)
 }
 assert.equal(loadCount,3)
 assert.ok(Math.abs((await anchorY())-originalY)<=4,'roundtrip at character 320')
 console.log('PASS long article anchor across navigation and column changes',drifts)
 await columns(2)
 async function benchmark(size) {
   const count=loadCount
   const perf=[]
   for (let i=0;i<50;i++) {
     const n = i%2 ? 2 : 1
     const start = performance.now()
     await inHost("window.capybara.invoke('x-browser:setConfig',{readerColumns:"+n+"})")
     await exec(function (target) {
       return new Promise((resolve,reject)=>{
         let remaining = 60
         let previous
         function frame(){
           const list=this.querySelector('.list')
           const scroll=this.querySelector('.scroller')
           const state = scroll.scrollTop + ':' + list.style.height
           if (getComputedStyle(list).getPropertyValue('--cols').trim()===String(target) && state===previous) return resolve(true)
           previous=state
           if (!remaining--) return reject(Error('layout did not settle'))
           requestAnimationFrame(frame.bind(this))
         }
         requestAnimationFrame(frame.bind(this))
       })
     },n)
     perf.push(performance.now()-start)
   }
   perf.sort((a,b)=>a-b)
   console.log(size,'posts, 50 single/double layout changes, P50/P95 ms including test IPC:', Math.round(perf[24]), Math.round(perf[47]))
   assert.equal(loadCount,count,'layout switches do not request data')
   assert.ok((await inspect()).keys.length<60,'bounded mounts')
 }
 if(perfEnabled)await benchmark(150)
 await exec(function(){this.querySelector('.scroller').scrollTop=2600})
 const before=await until(async()=>{
   const state=await inspect()
   return state.top>2000 && state.first
 },'historical viewport has painted')
 await wc.executeJavaScript("document.querySelector('#new').hidden=false")
 await until(async()=>(await inspect()).bar.includes('X 提示更新'),'overlay sees unverified native notice')
 assert.equal((await inspect()).first,before)
 newest=185
 await invoke('x-browser:navigate','reload')
 await until(async()=>{const state=await inspect();return state.first==='tweet-185'&&state.top<=2},'latest refresh appears at the top')
 assert.ok((await inspect()).bar.includes('回到刚才位置'))
 await click('.bar button:nth-child(2)')
 await until(async()=>(await inspect()).first===before,'restore old reading position')
 const switching=inHost("window.capybara.invoke('x-browser:switchTimeline','following')")
 for(let i=0;i<1000;i++){
   if((await inspect()).visible.some(k=>Number(k.slice(6))>=901))break
   await wait(5)
 }
 const ready=performance.now()
 await switching
 assert.ok(followingSent && (await inspect()).visible.some(k=>Number(k.slice(6))>=901),'following separately loaded')
 console.log('1000 post response to first visible cards ms, including IPC:',Math.round(ready-followingSent))
 if(perfEnabled)await benchmark(1000)
 await inHost("window.capybara.invoke('x-browser:switchTimeline','for-you')")
 await until(async()=>(await inspect()).first===before,'recommended anchor restored')
 console.log('PASS native update, read new posts, return, and tab isolation')
 await exec(function(){
   const scroll=this.querySelector('.scroller')
   scroll.scrollTop=0
 })
 await until(()=>exec(function(){
   const r=this.querySelector('.scroller').getBoundingClientRect()
   const button=this.querySelector('[data-key="tweet-180"] [data-media]')
   if (!button) return false
   button.scrollIntoView({block:'center',behavior:'instant'})
   const b=button.getBoundingClientRect()
   return b.bottom>r.top&&b.top<r.bottom
 }), 'media thumbnail brought into view').catch(async error=>{console.error(await inspect());throw error})
 const shape = await exec(function(){
   const image=this.querySelector('[data-key="tweet-180"] [data-media] img')
   return { width:image.width,height:image.height,naturalWidth:image.naturalWidth,naturalHeight:image.naturalHeight }
 })
 assert.ok(Math.abs(shape.height/shape.width-350/150)<0.05)
 await click('[data-key="tweet-180"] [data-media]')
 await until(()=>inHost("document.querySelector('.x-photo-count')?.textContent.trim() === '1 / 2'"),'global image preview')
 await inHost("window.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight'}))")
 await until(()=>inHost("document.querySelector('.x-photo-count')?.textContent.trim() === '2 / 2'"),'next image')
 await inHost("document.querySelector('.x-photo-stage').click()")
 await until(()=>inHost("!document.querySelector('.x-photo-preview')"),'preview dismissed by clicking outside image')
 console.log('PASS proportional thumbnail, whole-window preview, keyboard pagination and outside dismissal')
 const openPhoto=async()=>{
   await click('[data-key="tweet-180"] [data-media]')
   await until(()=>inHost("!!document.querySelector('.x-photo-preview')"),'gallery reopened')
 }
 function escape(contents){
   for(const type of ['keyDown','keyUp'])contents.sendInputEvent({type,keyCode:'Escape'})
 }
 await openPhoto()
 assert.ok(await inHost("!!document.activeElement?.closest('.x-photo-preview')"),'gallery has keyboard focus')
 if(win.isFocused()) assert.ok(host.isFocused(),'window sends keys to the gallery')
 await inHost("document.querySelector('.x-photo-layout footer .primary').click()")
 await until(()=>inHost("!!document.querySelector('.x-collect-dialog:modal')"),'nested collection dialog')
 escape(host)
 await until(()=>inHost("!document.querySelector('.x-collect-dialog') && !!document.querySelector('.x-photo-preview:modal')"),'first Escape only closes collection')
 escape(host)
 await until(()=>inHost("!document.querySelector('.x-photo-preview')"),'Escape dismisses gallery')
 await wait(250)
 await openPhoto()
 const point=await inHost(`(()=>{
   const btn=document.querySelector('.x-photo-layout header button')
   const r=btn.getBoundingClientRect()
   return {x:Math.round(r.x+r.width/2),y:Math.round(r.y+r.height/2),label:btn.textContent}
 })()`)
 assert.equal(point.label,'查看原帖')
 assert.equal(statusLoads,0,'opening a gallery never spins up a hidden X detail page')
 for(const type of ['mouseDown','mouseUp'])host.sendInputEvent({type,x:point.x,y:point.y,button:'left',clickCount:1})
 const original=await until(()=>win.contentView.children.find(child=>child!==view&&child.webContents?.getURL().includes('/status/180')),'opens matching native post')
 async function verifyOriginal(child,id){
   const page=child.webContents
   await until(()=>child.getVisible() && page.executeJavaScript('!!document.querySelector("#reply")'),'native post and replies')
   const shape=await page.executeJavaScript(`(()=>{
     const main=document.querySelector("main")
     const hidden=[...document.querySelectorAll("nav,aside,form,#floats,.sticky,[aria-label*=Grok]")].every(e=>!e.getClientRects().length)
     return [main.offsetWidth===innerWidth,main.offsetLeft,parseFloat(getComputedStyle(main).borderLeftWidth),hidden,document.querySelector("#reply").offsetWidth>0,document.querySelector("article p").textContent]
   })()`)
   assert.deepEqual(shape,[true,0,0,true,true,'Full post '+id])
   assert.ok(child.getBounds().height>100)
   assert.equal(child.getBounds().width,await inHost("document.querySelector('.x-native-post-frame').clientWidth"))
 }
 await verifyOriginal(original,180)
 original.webContents.focus()
 await original.webContents.executeJavaScript("document.querySelector('#respond').click()")
 escape(original.webContents)
 await until(()=>original.webContents.executeJavaScript("!document.querySelector('dialog').open"),'native dialog gets Escape first')
 assert.ok(await inHost("!!document.querySelector('.x-native-post:modal')"))
 escape(original.webContents)
 await until(()=>inHost("!document.querySelector('.x-post-preview')"),'Escape closes focused original')
 await until(async()=>(await inspect()).visible.includes('tweet-180'),'reading position after closing')
 console.log('PASS Escape dismisses gallery, original button opens matching post and Escape restores timeline')
 const quote='[data-key="tweet-180"] .quote'
 const center=async selector=>{
   await exec(function(s){this.querySelector(s).scrollIntoView({block:'center',behavior:'instant'})},selector)
   await wait(180)
 }
 await center(quote)
 await click(quote+' .body')
 const quotedView=await until(()=>win.contentView.children.find(child=>child!==view&&child.webContents?.getURL().includes('/status/7180')),'quoted body opens native quote')
 await verifyOriginal(quotedView,7180)
 assert.equal(statusLoads,2,'one post page per open, no duplicate background extraction')
 for(const type of ['mouseDown','mouseUp'])host.sendInputEvent({type,x:35,y:300,button:'left',clickCount:1})
 await until(()=>inHost("!document.querySelector('.x-post-preview')"),'click outside dismisses quote')
 await until(()=>!win.contentView.children.includes(quotedView),'native child removed')
 await center('[data-key="tweet-180"] [data-focus="open"]')
 await click('[data-key="tweet-180"] [data-focus="open"]')
 const direct=await until(()=>win.contentView.children.find(child=>child!==view&&child.webContents?.getURL().includes('/status/180')),'direct original button')
 await verifyOriginal(direct,180)
 assert.equal(statusLoads,3)
 await inHost("document.querySelector('.x-native-post-layout header button').click()")
 await until(()=>inHost("!!document.querySelector('.x-post-preview-text')"),'optional quick preview still available')
 await until(()=>!win.contentView.children.includes(direct),'no native overlay on quick view')
 escape(host)
 await until(()=>inHost("!document.querySelector('.x-post-preview')"),'quick preview closed')
 console.log('PASS native original from card, quote and gallery, full-width replies, hidden chrome, nested Escape and backdrop')
 await center(quote)
 await click(quote+' .asset:nth-child(2)')
 await until(()=>inHost("document.querySelector('.x-photo-stage img')?.src.includes('/quote2?')"),'quote image 2 despite shared media keys')
 await inHost("document.querySelector('.x-photo-prev').click()")
 await until(()=>inHost("document.querySelector('.x-photo-stage img')?.src.includes('/quote1?')"),'mouse gallery previous')
 for(const keyCode of ['End','Home','PageDown']){
   for(const type of ['keyDown','keyUp'])host.sendInputEvent({type,keyCode})
 }
 await until(()=>inHost("document.querySelector('.x-photo-stage img')?.src.includes('/quote2?')"),'keyboard reaches correct quoted image')
 await inHost("document.querySelector('.x-photo-layout footer button').click()")
 await until(()=>inHost("document.querySelector('.x-photo-layout footer [role=status]')?.textContent.includes('已下载')"),'gallery local download')
 const downloads=path.join(directory,'Capybara X')
 function verifyLocal(){
   const files=fs.readdirSync(downloads,{withFileTypes:true})
   for(const file of files) {
     assert.ok(file.isFile(),file.name)
     assert.match(file.name,/^fixture-7180-图片-1(?: \(\d+\))?\.png$/)
     assert.equal(fs.readFileSync(path.join(downloads,file.name),'utf8'),svg+'<!--/media/quote2-->')
   }
   return files.length
 }
 assert.equal(verifyLocal(),1)
 for(const type of ['keyDown','keyUp'])host.sendInputEvent({type,keyCode:'D',modifiers:['alt','shift']})
 await until(()=>verifyLocal()===2,'keyboard saves the currently visible quote')
 escape(host)
 await until(()=>inHost("!document.querySelector('.x-post-preview')"),'quote gallery dismissed')
 await center(quote)
 await click(quote+' .asset:nth-child(2)','right')
 await until(()=>exec(function(){return !!this.querySelector('.menu')}),'context menu')
 await click('.menu button:nth-child(2)')
 await until(()=>verifyLocal()===3,'context menu saves the same image')
 const board=await invoke('boards:create','isolated replay board')
 const collect=(post,dest='board')=>invoke('x-browser:collectPost',post,dest,board.id)
 const target={url:'https://x.com/fixture/status/7180',id:'7180',text:'post',unavailableVideos:0,
   attachments:[{kind:'image',url:'https://pbs.twimg.com/media/quote2?format=png'},
     {kind:'video',url:'https://video.twimg.com/sample.mp4'},{kind:'audioLink',url:'https://x.com/i/spaces/test'}]}
 const a=await collect(target)
 const b=await collect(target)
 assert.equal(a.saved,3)
 assert.equal(a.cardId,b.cardId)
 const cards=await invoke('boards:cards',board.id)
 assert.equal(cards.length,4)
 const links=await invoke('boards:links',board.id)
 assert.equal(links.length,3)
 assert.ok(links.every(link=>link.from_id===a.cardId))
 for(const card of cards){
   const payload=JSON.parse(card.payload)
   assert.equal(payload.xPostId,'7180')
   if(payload.file)assert.equal(fs.readFileSync(path.join(app.getPath('userData'),'board-assets',payload.file),'utf8'),
     card.kind==='video'?'fixture mp4 bytes':svg+'<!--/media/quote2-->')
 }
 const broken={...target,id:'99',url:'https://x.com/fixture/status/99',assetOnly:true,
   attachments:[{kind:'image',url:'https://pbs.twimg.com/media/missing'}]}
 await assert.rejects(collect(broken))
 await assert.rejects(collect(broken,'local'))
 assert.equal(verifyLocal(),3)
 // Preserve old exports and unrelated files. Repeated full-post downloads must
 // link to this batch's actual filenames, including any collision suffixes.
 const old=path.join(downloads,'fixture-7180-old')
 fs.mkdirSync(old)
 fs.writeFileSync(path.join(old,'帖子.md'),'previous version')
 fs.writeFileSync(path.join(downloads,'fixture-7180-视频-2.mp4'),'existing file')
 const batch={...target,attachments:[...target.attachments,
   {kind:'file',url:'https://pbs.twimg.com/media/sound.mp3'},
   {kind:'file',url:'https://pbs.twimg.com/media/document.pdf'}]}
 for(const n of [1,2]){
   const result=await collect(batch,'local')
   assert.equal(result.directory,downloads)
   assert.equal(result.saved,5)
   assert.equal(result.unavailable,0)
   const suffix=n===1?'':' (2)'
   const note=fs.readFileSync(path.join(downloads,'fixture-7180-帖子'+suffix+'.md'),'utf8')
   for(const [name,content] of [
     ['图片-1 ('+(n+3)+').png',svg+'<!--/media/quote2-->'],
     ['视频-2 ('+(n+1)+').mp4','fixture mp4 bytes'],
     ['音频链接-3'+suffix+'.webloc','https://x.com/i/spaces/test'],
     ['4-sound'+suffix+'.mp3','fixture audio bytes'],
     ['5-document'+suffix+'.pdf','fixture document bytes']
   ]){
     const filename='fixture-7180-'+name
     assert.ok(note.includes(']('+encodeURIComponent(filename)+')'),note)
     assert.ok(fs.readFileSync(path.join(downloads,filename),'utf8').includes(content))
   }
 }
 assert.equal(fs.readFileSync(path.join(downloads,'fixture-7180-视频-2.mp4'),'utf8'),'existing file')
 assert.equal(fs.readFileSync(path.join(old,'帖子.md'),'utf8'),'previous version')
 assert.deepEqual(fs.readdirSync(downloads,{withFileTypes:true}).filter(f=>!f.isFile()).map(f=>f.name),['fixture-7180-old'])
 console.log('PASS flat downloads, collisions, old exports, relative links, MP3, video, Space, image and PDF')
 assert.equal((await invoke('boards:cards',board.id)).length,4)
 const {DatabaseSync}=require('node:sqlite')
 const isolated=app.getPath('userData')
 assert.equal(fs.realpathSync(isolated),fs.realpathSync(path.join(directory,".capybara-userData")))
 const db=new DatabaseSync(path.join(isolated,'capybara.db'))
 const storage=path.join(isolated,'board-assets')
 const filesBefore=fs.readdirSync(storage).sort()
 try {
   db.exec("CREATE TRIGGER break_link BEFORE INSERT ON board_links BEGIN SELECT RAISE(ABORT,'fixture link failure'); END")
   await assert.rejects(collect({...target,id:'7100',url:'https://x.com/fixture/status/7100'}),/fixture link failure/)
   assert.deepEqual(fs.readdirSync(storage).sort(),filesBefore)
   assert.equal((await invoke('boards:cards',board.id)).length,4)
   assert.equal((await invoke('boards:links',board.id)).length,3)
 } finally {
   db.exec('DROP TRIGGER IF EXISTS break_link')
   db.close()
 }
 console.log('PASS transaction rollback after forced SQLite link failure')
 console.log('PASS quoted click, keyboard, original media bytes, board replay, local and board failures')
 newest=190
 await wc.executeJavaScript("document.querySelector('#new').hidden=false")
 await until(async()=>(await inspect()).bar.includes('X 提示更新'),'second native hint')
 const countBefore=loadCount
 await wheel(100000)
 await wait(350)
 assert.ok((await inspect()).bar.includes('X 提示更新'),'scrolling down leaves the update pending')
 assert.equal(loadCount,countBefore,'no refresh at the historical edge')
 await wheel(-100000)
 await until(async()=>{const state=await inspect();return state.first==='tweet-190'&&state.top<=2},'returning upward accepts the next batch at the top')
 await wheel(-100000)
 await wait(300)
 assert.equal(loadCount,countBefore+1,'one load at top, no reload loop')
 console.log('PASS returning to the top accepts one new batch and stops')
 newest=195
 let releaseHead
 waitForHead=new Promise(resolve=>{releaseHead=resolve})
 await wc.executeJavaScript("document.querySelector('#new').hidden=false")
 await until(async()=>(await inspect()).bar.includes('X 提示更新'),'third native hint')
 await wheel(-250)
 await until(()=>loadCount===countBefore+2,'automatic refresh request started')
 await wheel(3200)
 const reading=await until(async()=>{
   const state=await inspect()
   return state.top>2000 && state.first
 },'reading history while refresh is in flight')
 assert.ok(reading)
 releaseHead()
 waitForHead=undefined
 await until(async()=>!(await inspect()).bar.includes('正在检查更新') && (await inspect()).bar.includes('检查更新'),'delayed refresh merged')
 const afterDelayed=await inspect()
 assert.ok(afterDelayed.visible.includes(reading),'delayed automatic refresh preserves history anchor')
 assert.ok(afterDelayed.top>2000)
 await wheel(-100000)
 await until(async()=>(await inspect()).first==='tweet-195','delayed latest posts are at the top')
 console.log('PASS delayed automatic refresh preserves the reading position')
 if (process.env.CAPYBARA_TIMELINE_SCREENSHOT) {
   fs.writeFileSync(process.env.CAPYBARA_TIMELINE_SCREENSHOT, (await wc.capturePage()).toPNG())
 }
 app.exit(0)
}).catch(error=>{console.error(error);app.exit(1)})
require(project+'/out/main/index.js')
