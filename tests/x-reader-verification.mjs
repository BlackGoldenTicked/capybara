// Exhaustive finite-state and input checks against production TypeScript, with negative controls.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { stripTypeScriptTypes } from 'node:module'
import * as api from '../src/shared/x-reader-actions.ts'

const source = readFileSync(new URL('../src/shared/x-reader-actions.ts', import.meta.url), 'utf8')
const kinds = ['image', 'video', 'file', 'audioLink']
const actions = ['image', 'open', 'collect', 'download', 'mute', 'block', 'hide']
const make = (id, keys, kind) => ({
  id, unavailableVideos: 2,
  media: keys.map((key, i) => ({kind, key, url: 'https://example.test/' + id + '/' + i}))
})

function ownership({resolveTarget, attachmentSelection}) {
  let checked = 0
  const lists = [[],['a'],['b'],['a','b'],['b','a'],['a','a']]
  for (const outer of lists) for (const inner of [null,...lists]) {
    for (const kind of kinds) {
      const post = make('1',outer,kind)
      if (inner) post.quoted = make('2',inner,kind)
      const entry = {key:'current',post}
      for (const key of ['current','stale']) for (const postId of ['1','2','3']) {
        for (const media of [undefined,'a','b','stale','']) {
          const result = resolveTarget(entry,{key,postId,media})
          const intended = postId === '1' ? post : postId === '2' ? post.quoted : undefined
          const matches = intended?.media.filter(m=>m.key===media) ?? []
          if (!intended || key !== entry.key || (media !== undefined && matches.length !== 1)) {
            assert.equal(result,undefined,'stale, missing, or ambiguous targets must be rejected')
            checked++
            continue
          }
          assert.equal(result?.post,intended,'quote must resolve to the quoted post')
          assert.equal(result.media,matches[0])
          for(const action of actions){
            const selection=attachmentSelection(result.post,result.media,action)
            if(action==='image' && matches[0]?.kind!=='image') assert.equal(selection,undefined)
            else if(media && ['collect','download'].includes(action)){
              assert.deepEqual(selection.attachments,matches,'single download selected another asset')
              assert.equal(selection.unavailableVideos,0,'a single item cannot trigger unrelated video lookup')
              assert.equal(selection.assetOnly,true)
            } else {
              assert.equal(selection.attachments,intended.media)
              assert.equal(selection.assetOnly,false)
            }
            checked++
          }
        }
      }
    }
  }
  return checked
}

function gallery({nextImage}) {
  // Each step checks the invariant and closure. Any finite input sequence follows by induction.
  let checked=0
  const transitions = {ArrowLeft:-1,PageUp:-1,ArrowRight:1,PageDown:1,Home:-100,End:100,Escape:0}
  for(let n=0;n<=24;n++)for(let i=-1;i<=n;i++)for(const [command,delta] of Object.entries(transitions)){
    const next=nextImage(i,n,command)
    if(i<0 || i>=n)assert.equal(next,-1)
    else {
      assert.ok(next>=0 && next<n,'index out of bounds')
      const expected=i+delta
      assert.equal(next,expected<0?0:expected>=n?n-1:expected,'wrong page')
    }
    checked++
  }
  return checked
}

function keyboard({previewKey}) {
  let checked=0
  const navigation=['ArrowLeft','ArrowRight','Home','End','PageUp','PageDown']
  for(const key of [...navigation,'Escape','Enter','Tab','k','Other','KeyB','KeyD']) for(let flags=0;flags<256;flags++){
    const [top,photo,altKey,ctrlKey,metaKey,shiftKey,isComposing,repeat]=Array.from({length:8},(_,i)=>!!(flags&(1<<i)))
    const cmd=previewKey({key,code:key,altKey,ctrlKey,metaKey,shiftKey,isComposing,repeat},top,photo)
    const eligible=(flags & 125)===1
    const expected=eligible && ((key==='Escape'&&!repeat)||(photo&&navigation.includes(key)))
    const shortcut=top&&photo&&altKey&&shiftKey&&!ctrlKey&&!metaKey&&!isComposing&&!repeat && (key==='KeyB' || key==='KeyD')
    assert.equal(cmd,shortcut?(key==='KeyB'?'collect':'download'):expected?key:undefined,'wrong keyboard recipient: '+key+' flags='+flags)
    checked++
  }
  return checked
}

function persistence({assetDisposition}) {
  let checked=0
  for(const kind of kinds) for(const destination of ['local','board']) for(const exists of [true,false]) for(const downloaded of [true,false]){
    const actual=assetDisposition({kind,url:'fixture'},destination,exists,downloaded)
    const expected=destination==='local'?(downloaded?'file':'failed'):
      exists?'reuse':kind==='audioLink'?'link':downloaded?'file':'failed'
    assert.equal(actual,expected,'wrong persistence outcome')
    checked++
  }
  return checked
}

for(const [name,property,before,after] of [
  ['post identity',ownership,'return { post, media: undefined }','return { post: entry.post, media: undefined }'],
  ['gallery bounds',gallery,'Math.min(length - 1, index + 1)','index + 1'],
  ['keyboard isolation',keyboard,'!topmost || ',''],
  ['download isolation',ownership,'single ? [media] : post.media','post.media'],
  ['persistence consistency',persistence,"downloaded ? 'file' : 'failed'","'file'"]
]){
  test(name+' and its negative control',async t=>{
    const count=property(api)
    t.diagnostic(count+' cases')
    const broken=source.replace(before,after)
    assert.notEqual(broken,source,'refresh the mutation after refactoring')
    const text=stripTypeScriptTypes(broken,{mode:'strip'})
    const mutant=await import('data:text/javascript;base64,'+Buffer.from(text).toString('base64'))
    assert.throws(()=>property(mutant),assert.AssertionError,'checker missed broken '+name)
  })
}
