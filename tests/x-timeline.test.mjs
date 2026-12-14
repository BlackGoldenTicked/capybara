import assert from 'node:assert/strict'
import { test } from 'node:test'
import { TimelineFeed } from '../src/main/sources/x-timeline-store.ts'
import { parseTimelinePage, timelineRequest } from '../src/main/sources/x-timeline-source.ts'

const tweet = (id) => ({
  entryId: 'tweet-' + id,
  content: { itemContent: { itemType: 'TimelineTweet', tweet_results: { result: {
    rest_id: String(id),
    core: { user_results: { result: { core: { screen_name: 'fixture', name: 'Fixture' } } } },
    legacy: { full_text: 'Post ' + id }
  } } } }
})
const cursor = (value) => ({ entryId: 'cursor-bottom', content: { cursorType: 'Bottom', value } })
const page = (ids, input, older) => {
  const result = parseTimelinePage({ tab: 'for-you', input }, { data: { home: { home_timeline_urt: {
    instructions: [{ type:'TimelineAddEntries', entries: [...ids.map(tweet), ...(older ? [cursor(older)] : [])] }]
  } } } })
  assert.ok(result)
  return result
}
const range = (high, low) => Array.from({ length:high - low + 1 }, (_, i) => high - i)

test('reads both home operations with opaque cursors and validates response shape', () => {
  assert.deepEqual(timelineRequest('https://x.com/i/api/graphql/newHash/HomeLatestTimelineQuery?variables=%7B%22cursor%22%3A%22opaque%22%7D'),
    { tab: 'following', input: 'opaque' })
  assert.deepEqual(timelineRequest('https://api.x.com/graphql/newHash/HomeTimeline', '{"variables":{"cursor":"older-page"}}'),
    { tab: 'for-you', input: 'older-page' })
  assert.equal(timelineRequest('https://not-x.com/i/api/graphql/newHash/HomeTimeline'), undefined)
  assert.equal(parseTimelinePage({ tab: 'for-you' }, { data: {} }), undefined)
})

test('accepts the live X instruction shape without a type discriminator', () => {
  const item = tweet(20).content.itemContent
  const post = item.tweet_results.result
  post.legacy = { entities: {} }
  post.details = { full_text: 'Post 20', created_at_ms: '1797042000000' }
  post.media_entities2 = [{ id_str: 'image20', type: 'photo', media_url_https: 'https://pbs.twimg.com/media/test20',
    original_info: { width: 300, height: 700 } }]
  post.quoted_tweet_results = { rest_id: '19', result: tweet(19).content.itemContent.tweet_results.result }
  const result = parseTimelinePage({tab: 'following'}, { data: { home: { home_timeline_urt: {
    instructions: [{ __typename: 'TimelineAddEntries', entries: [
      { entry_id: 'tweet-20', content: { __typename: 'TimelineItem', content: item } },
      { entry_id: 'cursor-bottom-20', content: { __typename: 'TimelineCursor', cursor_type: 'Bottom', value: 'another-page' } }
    ] }]
  } } } })
  assert.equal(result.entries[0].key, 'tweet-20')
  assert.equal(result.entries[0].post.text, 'Post 20')
  assert.equal(result.entries[0].post.media[0].height, 700)
  assert.equal(result.entries[0].post.quoted.text, 'Post 19')
  assert.equal(result.older, 'another-page')
})

test('preserves source order, accepts overlap once, and appends history at the bottom', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page(range(150, 101), undefined, 'page-2'))
  const first = feed.publication(1, () => true, true)
  assert.equal(first.kind, 'snapshot')
  assert.equal(first.entries.length, 50)
  feed.ingest(page(range(102, 51), 'page-2', 'page-3'))
  feed.ingest(page(range(53, 1), 'page-3'))
  assert.equal(feed.ingest(page(range(102, 51), 'page-2', 'page-3')), 'ignored')
  const patch = feed.publication(1, () => true, false)
  assert.equal(patch.kind, 'patch')
  assert.equal(patch.append.length, 100)
  assert.deepEqual(feed.order, range(150, 1).map(id => 'tweet-' + id))
})

test('reports 35 then 70 available updates and accepts only visible new posts', () => {
  const feed = new TimelineFeed('for-you')
  const visible = ({post}) => post.id !== '220'
  feed.ingest(page(range(150, 100), undefined, 'base'))
  feed.ingest(page([...range(185,151),150], undefined, 'a'))
  assert.equal(feed.publication(1, visible, true).pending, 35)
  feed.ingest(page([...range(220,151),150], undefined, 'b'))
  assert.equal(feed.publication(1, () => true, true).pending, 70)
  feed.ingest(page([...range(220,151),150], undefined, 'b'))
  assert.equal(feed.publication(1, visible, true).pending, 69)
  feed.accept(visible)
  const patch = feed.publication(1, visible, false)
  assert.equal(patch.pending, 0)
  assert.equal(patch.jump, 'tweet-219')
  assert.equal(patch.kind, 'patch')
  assert.equal(patch.prepend[0].key, 'tweet-219')
  assert.equal(patch.append.length, 0)
  assert.equal(feed.order[0], 'tweet-220')
  assert.equal(feed.order.at(-1), 'tweet-100')
})

test('does not count a separated newest batch as continuous', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page([15,14,13], undefined, 'older'))
  feed.ingest(page([20,19], undefined, 'bridge'))
  assert.equal(feed.publication(1, () => true, true).pending, 0)
  assert.equal(feed.disconnected, true)
  feed.ingest(page([18,17,16,15], 'bridge', 'b2'))
  assert.equal(feed.disconnected, false)
  assert.deepEqual(feed.pending, range(20,16).map(id => 'tweet-' + id))
})

test('keeps the history edge over 60 overlapping pages, concurrent updates and stale replies', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest({...page(range(1220,1201), undefined, 'h1'), newer:'updates'})
  for (let i = 1; i <= 60; i++) {
    const high = 1220 - i * 20
    if (i === 25) feed.ingest(page([1222,1221,1220], 'updates'))
    const reply = page(range(high+2, high-19), 'h'+i, 'h'+(i+1))
    assert.equal(feed.ingest(reply),'older')
    assert.equal(feed.ingest(reply),'ignored')
  }
  assert.equal(feed.pending.length,2)
  feed.accept(()=>true)
  assert.deepEqual(feed.order,range(1222,1).map(id=>'tweet-'+id))
})

test('refresh, delayed old page, rejoin by cursor and continue past the previous oldest', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page([12,11,10],undefined,'old'))
  feed.ingest(page([14,13,12],undefined,'seek'))
  feed.ingest(page([10,9,8],'old','old-2'))
  feed.accept(()=>true)
  feed.ingest(page([12,11,10,9],'seek','old-2'))
  feed.ingest(page([7,6],'old-2','old-3'))
  assert.deepEqual(feed.order,range(14,6).map(id=>'tweet-'+id))
  assert.equal(feed.older,'old-3')
})

test('fills a displayed gap in place without treating bridge posts as older history', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page([5,4,3],undefined,'h'))
  feed.ingest(page([10,9],undefined,'b'))
  feed.accept(()=>true,true)
  feed.ingest(page([9,8,7],'b','c'))
  assert.equal(feed.gap,'tweet-5')
  feed.ingest(page([7,6,5,4,3,2],'c','d'))
  assert.equal(feed.gap,undefined)
  assert.deepEqual(feed.order,range(10,2).map(id=>'tweet-'+id))
})

test('a cursor loop stops automatic loading and keeps every committed card', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page([5,4,3],undefined,'a'))
  feed.ingest(page([3,2],'a','b'))
  feed.ingest(page([2,1],'b','a'))
  assert.equal(feed.status,'error')
  assert.equal(feed.order.length,5)
})

test('variable height columns start at the newest card and stay stable as history appends', async () => {
  const {placeCards,visibleCards,cardGap} = await import('../src/preload/x-timeline-layout.ts')
  const heights = Array.from({length:1500},(_,i)=>i%17===0?1500:100+i%13)
  const initial = placeCards(heights,2)
  const grown = placeCards([...heights,31,51,17],2)
  assert.deepEqual(grown.positions.slice(0, heights.length), initial.positions)
  assert.equal(grown.positions[0].top, 0)
  assert.equal(grown.positions[1].top, 0)
  assert.equal(grown.positions[0].column, 0)
  for(const lane of grown.lanes) for(let i=1;i<lane.length;i++) assert.equal(lane[i].top-lane[i-1].bottom,cardGap)
  for(let y=0;y<grown.height;y+=520) {
    assert.deepEqual(visibleCards(grown.lanes,y,y+770),grown.positions.filter(p=>p.bottom>=y&&p.top<=y+770).map(p=>p.index))
  }
})

test('head refresh keeps the completed history edge and marks a scroll-initiated jump', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page([5,4,3],undefined,'history'))
  feed.ingest(page([3,2,1],'history'))
  feed.ingest(page([7,6,5],undefined,'new-native-cursor'))
  assert.equal(feed.status,'end')
  assert.equal(feed.activeCursor,undefined)
  feed.accept(()=>true,false,true)
  const snapshot = feed.publication(1,()=>true,true)
  assert.equal(snapshot.jump,'tweet-7')
  assert.equal(snapshot.jumpIfAtTop,true)
  assert.deepEqual(snapshot.entries.map(entry=>entry.key),range(7,1).map(id=>'tweet-'+id))
})

test('overlap with pending head joins successive short updates without inventing a gap', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page([5,4,3], undefined, 'a'))
  feed.ingest(page([7,6,5], undefined, 'b'))
  feed.ingest(page([9,8,7], undefined, 'c'))
  assert.equal(feed.disconnected, false)
  assert.equal(feed.publication(1,()=>true,true).pending, 4)
  feed.accept(()=>true)
  assert.deepEqual(feed.order,range(9,3).map(id=>'tweet-'+id))
})

test('head and catch-up pages fill interior holes in place and only count the new prefix', () => {
  const feed = new TimelineFeed('following')
  const following = (...args) => ({...page(...args), tab:'following'})
  feed.ingest(following([9,7,6,4,3], undefined, 'old'))
  feed.ingest(following([11,10,9,8,7], undefined, 'seek'))
  assert.deepEqual(feed.pending, ['tweet-11','tweet-10'])
  feed.accept(()=>true)
  feed.ingest(following([7,6,5,4,3,2], 'seek','next'))
  feed.ingest(following([2,1],'next'))
  assert.deepEqual(feed.order,range(11,1).map(id=>'tweet-'+id))
})

test('empty update and late head cannot erase or rewind the current history cursor', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest({...page([5,4],undefined,'a'), sequence:1})
  feed.ingest({tab:'for-you',entries:[],newer:'top',sequence:2})
  assert.equal(feed.activeCursor,'a')
  feed.ingest({...page([7,6,5],undefined,'b'),sequence:4})
  assert.equal(feed.ingest({...page([6,5,4],undefined,'stale'),sequence:3}),'ignored')
  assert.equal(feed.activeCursor,'b')
  assert.equal(feed.ingest(page([4,3],'b','c')),'bridge')
  assert.equal(feed.older,'c')
})

test('when new and old cursor chains meet exactly, the next page is history', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page([6,5,4],undefined,'old'))
  feed.ingest(page([9,8],undefined,'seek'))
  feed.ingest(page([7,6,5],'seek','old'))
  feed.accept(()=>true)
  assert.equal(feed.ingest(page([3,2],'old','next')),'older')
  assert.deepEqual(feed.order,range(9,2).map(id=>'tweet-'+id))
})

test('an unknown page shape cannot terminate an existing timeline', () => {
  const parse = entries => parseTimelinePage({tab:'following',input:'a'}, {data:{home:{home_timeline_urt:{
    instructions:[{type:'TimelineAddEntries',entries}]
  }}}})
  assert.equal(parse([{entryId:'unknown',content:{opaque:true}}]), undefined)
  assert.equal(parse([]), undefined)
  assert.equal(parse([cursor('b')]).older,'b')
})

test('one invalid timestamp does not drop a whole timeline response', () => {
  const result=tweet(8)
  result.content.itemContent.tweet_results.result.details={created_at_ms:'99999999999999999'}
  const parsed=parseTimelinePage({tab:'following'}, {data:{home:{home_timeline_urt:{
    instructions:[{type:'TimelineAddEntries',entries:[result,tweet(7),cursor('next')]}]
  }}}})
  assert.equal(parsed.entries.length,2)
  assert.equal(parsed.entries[0].post.publishedAt,'')
})

test('a gap straddling a page boundary does not become new posts or disappear', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page([10,9,5,4],undefined,'old'))
  feed.ingest(page([11,10,9,8],undefined,'seek'))
  feed.accept(()=>true)
  feed.ingest(page([7,6,5,4,3],'seek','next'))
  assert.deepEqual(feed.order,range(11,3).map(id=>'tweet-'+id))
})

test('separated refresh overlaps are deduplicated and kept in source order', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page([5,4], undefined, 'base'))
  feed.ingest(page([10,9], undefined, 'a'))
  feed.ingest(page([11,10,9,8], undefined, 'b'))
  feed.ingest(page([8,7,6,5,4,3], 'b', 'next'))
  feed.accept(()=>true)
  assert.deepEqual(feed.order,range(11,3).map(id=>'tweet-'+id))
})

test('a full head replay with no bottom cursor preserves an unfinished history edge', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(page([5,4,3],undefined,'history'))
  feed.ingest(page([6,5,4,3]))
  feed.accept(()=>true)
  assert.equal(feed.ingest(page([2,1],'history')),'older')
  assert.deepEqual(feed.order,range(6,1).map(id=>'tweet-'+id))
})

const published = (id) => new Date(Date.UTC(2026,11,1,0,0,id)).toISOString()
function datedPage(tab, ids, input, older) {
  const result = page(ids,input,older)
  result.tab = tab
  for (const entry of result.entries) entry.post.publishedAt = published(Number(entry.post.id))
  return result
}
for (const tab of ['following','for-you']) {
  test(tab + ': the newest visible post leads even when X returns a ranked or reversed batch', () => {
    const feed = new TimelineFeed(tab)
    const load = (...args) => feed.ingest(datedPage(tab,...args))
    const view = () => feed.publication(1,()=>true,true)
    load([10,12,11,9],undefined,'a')
    assert.deepEqual(view().entries.map(e=>e.post.id),['12','11','10','9'])
    load([11,12,10,14,8,9,13],undefined,'b')
    assert.equal(view().pending,2)
    assert.equal(view().entries[0].post.id,'12','background does not move the head')
    feed.accept(()=>true)
    const next = view()
    assert.equal(next.jump,next.entries[0].key)
    assert.deepEqual(next.entries.map(e=>e.post.id),['14','13','12','11','10','9','8'])
    load([9,8,6,7,5],'b','c')
    assert.deepEqual(view().entries.map(e=>Number(e.post.id)),range(14,5))
    assert.equal(view().pending,0)
  })

  test(tab + ': repeated batches of 35 and 70 count only visible new posts, once per post', () => {
    const feed = new TimelineFeed(tab)
    const visible = entry => !entry.promoted && entry.post.id!=='168'
    const view = () => feed.publication(1,visible,true)
    feed.ingest(datedPage(tab,range(150,101),undefined,'older'))
    const first = datedPage(tab,[...range(185,150),95,94],undefined,'a')
    first.entries[0].promoted=true
    first.entries.splice(1,0,{...first.entries[1],key:'other-module-184'})
    feed.ingest(first)
    assert.equal(view().pending,33)
    feed.accept(visible)
    const accepted = view()
    assert.equal(accepted.entries[0].post.id,'184')
    assert.equal(accepted.entries.filter(e=>e.post.id==='184').length,1)
    feed.ingest(first)
    assert.equal(view().pending,0)
    const second = datedPage(tab,range(220,151).reverse(),undefined,'b')
    second.entries.find(e=>e.post.id==='185').promoted=true
    feed.ingest(second)
    assert.equal(view().pending,35)
    feed.accept(visible)
    const final = view()
    assert.equal(final.jump,'tweet-220')
    assert.equal(final.entries[0].post.id,'220')
    assert.equal(final.pending,0)
    assert.equal(new Set(final.entries.map(e=>e.post.id)).size,final.entries.length)
  })
}

test('native reranking of older stories cannot regress the head or create new-count badges', () => {
  const feed = new TimelineFeed('for-you')
  feed.ingest(datedPage('for-you',[200,199,198],undefined,'history'))
  feed.ingest(datedPage('for-you',[172,171,200,199],undefined,'next'))
  const info=feed.publication(1,()=>true,true)
  assert.equal(info.pending,0)
  assert.equal(info.hint,'')
  feed.accept(()=>true)
  assert.deepEqual(feed.publication(1,()=>true,true).entries.map(e=>Number(e.post.id)),[200,199,198,172,171])
})

test('when a newer top cursor wins, an earlier initial request cannot roll it back', () => {
  const feed = new TimelineFeed('following')
  const head=(ids,sequence,input,newer,older)=>({...datedPage('following',ids,input,older),newer,sequence})
  feed.ingest(head([20,19],1,undefined,'top','history'))
  feed.ingest(head([22,21,20],3,'top','next-top'))
  assert.equal(feed.ingest(head([21,20],2,undefined,'old-top','old-history')),'ignored')
  assert.equal(feed.newer,'next-top')
  assert.equal(feed.activeCursor,'history')
})

test('a refreshed native cursor that never repeats the old tail cannot swallow history', () => {
  const feed=new TimelineFeed('for-you')
  const ingest=(...args)=>feed.ingest(datedPage('for-you',...args))
  ingest([100,99,98],undefined,'old-history')
  ingest([97,96,95],undefined,'new-history')
  feed.accept(()=>true,true)
  ingest([94,93,92],'new-history','page2')
  ingest([91,90],'page2')
  const snapshot=feed.publication(1,()=>true,true)
  assert.deepEqual(snapshot.entries.map(e=>Number(e.post.id)),range(100,90))
  assert.equal(snapshot.pending,0)
})

test('history remains reachable after the first page originally supplied no bottom cursor', () => {
  const feed=new TimelineFeed('following')
  const ingest=(...args)=>feed.ingest(datedPage('following',...args))
  ingest([40,39,38])
  ingest([42,41,40],undefined,'restored')
  feed.accept(()=>true,true)
  assert.equal(feed.activeCursor,'restored')
  ingest([37,36],'restored')
  assert.deepEqual(feed.publication(1,()=>true,true).entries.map(e=>Number(e.post.id)),range(42,36))
})

test('registered history reply is accepted after a simultaneous full head replaces its cursor', () => {
  const feed=new TimelineFeed('following')
  feed.ingest(datedPage('following',[5,4,3],undefined,'old-chain'))
  feed.ingest(datedPage('following',[6,5,4,3],undefined,'new-chain'))
  assert.equal(feed.ingest(datedPage('following',[2,1],'old-chain'),()=>true,'old-chain'),'older')
  feed.accept(()=>true,true)
  assert.equal(feed.activeCursor,'new-chain')
  assert.deepEqual(feed.publication(1,()=>true,true).entries.map(e=>Number(e.post.id)),range(6,1))
})

test('top-only checks do not consume a bottom cursor when the visible head is filtered', () => {
  const feed=new TimelineFeed('following')
  const shown=e=>e.post.id!=='25'
  feed.ingest({...datedPage('following',[25,20,19],undefined,'history'),newer:'top'},shown)
  feed.ingest({...datedPage('following',[20,21,22,25],'top'),newer:'top2'},shown)
  assert.equal(feed.publication(1,shown,true).pending,2)
  assert.equal(feed.accept(shown,true),2)
  assert.equal(feed.activeCursor,'history')
  assert.equal(feed.publication(1,shown,true).entries[0].post.id,'22')
})

test('only the bookmark timeline supplies bookmark times, never a home ranking or an invalid date', async () => {
  const { bookmarkRequest, parseBookmarkPage } = await import('../src/main/sources/x-timeline-source.ts')
  assert.ok(bookmarkRequest('https://api.x.com/graphql/test/BookmarkTimeline?variables=123'))
  assert.ok(bookmarkRequest('https://x.com/i/api/graphql/test/Bookmarks'))
  for (const url of ['https://other.example/graphql/test/Bookmarks','https://x.com/i/api/graphql/test/HomeTimeline',
    'https://api.x.com/graphql/test/CreateBookmark','https://api.x.com/graphql/test/Likes']) assert.equal(bookmarkRequest(url), false)
  const saved = Date.UTC(2025,1,10)
  const entries = [tweet(12),tweet(15),tweet(18),cursor('older')]
  entries[0].sortIndex=String((BigInt(saved)<<20n)+16n)
  entries[1].sort_index=String(BigInt(Date.UTC(2050,1,1))<<20n)
  entries[2].sort_index='invalid'
  const raw={data:{bookmark_timeline_v2:{timeline:{instructions:[{entries}]}}}}
  const page=parseBookmarkPage(raw)
  assert.equal(page.older,'older')
  assert.deepEqual(page.rows.map(row=>row.savedAt),[new Date(saved).toISOString(),'',''])
  assert.equal(page.rows[0].post.publishedAt,'')
  assert.equal(parseBookmarkPage({data:{home:raw.data.bookmark_timeline_v2}}),undefined)
})

test('native pagination survives CDP eviction, split UTF-8 and ignores preflight requests', async () => {
  const { EventEmitter } = await import('node:events')
  const { observeTimeline } = await import('../src/main/sources/x-timeline-source.ts')
  const api = new EventEmitter()
  const entry=tweet(42)
  entry.content.itemContent.tweet_results.result.legacy.full_text='昨日的帖子'
  const body=Buffer.from(JSON.stringify({data:{home:{home_timeline_urt:{instructions:[
    {entries:[entry,cursor('following-page')]}
  ]}}}}))
  const split=body.indexOf('昨日')+1
  api.sendCommand=async method=>{
    if(method==='Network.streamResourceContent')return {bufferedData:body.subarray(0,split).toString('base64')}
    throw Error('body evicted')
  }
  const received=[],errors=[]
  const conn=observeTimeline({debugger:api},()=>1,page=>received.push(page),e=>errors.push(e))
  const fire=(method,p)=>api.emit('message',{},'Network.'+method,{requestId:'r',...p})
  const request=method=>fire('requestWillBeSent',{documentURL:'https://x.com/home',request:{
    method,url:'https://api.x.com/graphql/test/HomeTimeline?variables='+encodeURIComponent(JSON.stringify({cursor:'page'}))
  }})
  request('OPTIONS')
  assert.equal(conn.lastRequest('for-you'),0)
  request('GET')
  fire('responseReceived',{response:{status:200}})
  fire('dataReceived',{data:body.subarray(split).toString('base64')})
  fire('loadingFinished',{})
  await new Promise(resolve=>setImmediate(resolve))
  assert.deepEqual(errors,[])
  assert.equal(received[0].entries[0].post.text,'昨日的帖子')
  assert.equal(received[0].older,'following-page')
  assert.equal(conn.lastHead('for-you'),0)
})
