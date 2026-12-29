import test from 'node:test'
import assert from 'node:assert/strict'
import {manifest,compare} from '../../scripts/trial-plan.mjs'
import {mkdir,mkdtemp,rm,symlink,writeFile} from 'node:fs/promises'
import {join} from 'node:path'
import {tmpdir} from 'node:os'
import {evidenceFolder,projectMarkers,residuals,reviewPage} from '../../scripts/trial-review.mjs'
import example from '../../scripts/trial.example.json' with {type:'json'}

test('trial output rejects links back into the source tree and permits siblings',async t=>{
  const home=await mkdtemp(join(tmpdir(),'trial-folder-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const root=join(home,'source'),alias=join(home,'alias')
  await mkdir(root)
  await symlink(root,alias,'junction')
  for(const path of [root,join(root,'private'),join(alias,'private')]){
    await assert.rejects(evidenceFolder(path,root),/outside source/)
  }
  assert.ok((await evidenceFolder(join(home,'source-copy'),root)).endsWith('source-copy'))
})

test('trial output rejects sibling repositories and linked worktrees through aliases',async t=>{
  const home=await mkdtemp(join(tmpdir(),'trial-sibling-'))
  t.after(()=>rm(home,{recursive:true,force:true}))
  const root=join(home,'source')
  await mkdir(root)
  for(const type of ['repo','worktree']){
    const sibling=join(home,type),nested=join(sibling,'nested'),alias=join(home,type+'-alias')
    await mkdir(nested,{recursive:true})
    if(type==='repo')await mkdir(join(sibling,'.git'))
    else await writeFile(join(sibling,'.git'),'gitdir: ../other')
    await symlink(nested,alias,'junction')
    for(const path of [sibling,nested,alias,join(alias,'new'),join(nested,'new','deeper')]){
      await assert.rejects(evidenceFolder(path,root),/outside source/)
    }
  }
})

function fixture({busy=false,drift=false}={}){
  const original={ 'face.jawWidth':0 }
  let state={...original},resets=0
  /** @type {unknown[]} */
  const calls=[]
  async function call(name,args){
    calls.push(name)
    switch(name){
      case 'list_controls':return {controls:args.ids.map(id=>({id,value:state[id]??0}))}
      case 'set_controls':
        if(busy)throw Error('busy')
        for(const c of args.changes){
          assert.equal(c.expected,state[c.id]??0)
          if(Math.abs(c.value)>8)throw Error('invalid')
          state[c.id]=c.value
        }
        return
      case 'get_preview':case 'set_preview':return {renderStyle:'realistic'}
      case 'capture':return {cameraKey:drift&&resets?'changed':'fixed'}
      default:throw Error('Unexpected call '+name)
    }
  }
  return {
    call,
    calls,
    // Absent reviewers, named so that the type matches what compare takes.
    review: undefined,
    reopenCandidate: undefined,
    frame: () => null,
    geometry: () => ({low: 0}),
    reset() {
      state = {...original}
      resets += 1
    },
    check(count){assert.deepEqual(state,original);assert.equal(resets,count);assert(!calls.includes('save_project'))}}
}
test('trial recipes are versioned and reject paths, unknown fields and pose edits',()=>{
  for(const bad of [{base:'D:/private'},{version:2},{reference:'photo.jpg'},
    {face:[{id:'expression.blink',expected:0,value:1}]},{renderer:{renderStyle:'anime',expected:{}}}]){
    assert(!manifest.safeParse({...example,...bad}).success)
  }
  assert(manifest.safeParse({...example,hair:{changes:{hold:50}},outfit:[{id:'shirt',visible:false}],
    renderer:{renderStyle:'anime',animeFace:false}}).success)
})
test('matched review always discards candidate and records gaps',async()=>{
  const io=fixture(),result=await compare(manifest.parse(example),io)
  assert.equal(io.calls.filter(n=>n==='capture').length,24)
  assert.equal(Object.keys(result.motion).length,8)
  assert(result.untested.includes('hair guides'))
  io.check(2)
})
for(const problem of ['busy','invalid','drift','stale']){
  test('trial rejects '+problem+' without retaining edits',async()=>{
    const io=fixture({[problem]:true}),plan=manifest.parse(example)
    if(problem==='invalid')plan.face[0].value=10
    if(problem==='stale')plan.face[0].expected=.9
    await assert.rejects(compare(plan,io),new RegExp(problem,'i'))
    if(problem==='stale')assert.deepEqual(io.calls,['list_controls'])
    io.check(problem==='stale'?0:problem==='busy'?1:2)
  })
}
test('hair and outfit use current revisions and report unavailable coverage',async()=>{
  const io=fixture(),calls=[]
  const plan=manifest.parse({...example,hair:{changes:{hold:45}},outfit:[{id:'shirt',visible:true}],garment:'shirt'})
  const result=await compare(plan,{...io,call:async(name,args)=>{
    switch(name){
      case 'list_hairstyles':return {current:{revision:'groom'}}
      case 'groom_hair':assert.equal(args.expected,'groom');calls.push(name);return
      case 'list_outfit':return {version:'layers'}
      case 'set_outfit_visibility':assert.equal(args.version,'layers');calls.push(name);return
      case 'measure_hair_guides':return {locks:[{peakMm:4},{peakMm:12}]}
      case 'garment_fit_map':return {panels:[{id:'front'}]}
      case 'check_garment_motion':throw Error('Dynamic review interrupted or unavailable.')
      default:return io.call(name,args)
    }
  }})
  assert.deepEqual(calls,['groom_hair','set_outfit_visibility'])
  assert.deepEqual(result.candidateHair,{locks:2,peakMm:12})
  assert.equal(result.baselineGarment.panels.length,1)
  assert(result.untested.includes('candidate garment motion unavailable'))
  io.check(2)
})
test('a permission refusal halts the trial',async()=>{
  const io=fixture()
  await assert.rejects(compare({...example,guides:true},{...io,call:(name,args)=>{
    if(name==='measure_hair_guides')throw Error('Permission denied')
    return io.call(name,args)
  }}),/Permission denied/)
  io.check(1)
})

test('native points use captured translation, crop and image Y direction',()=>{
  const identity=[1,0,0,0,0,1,0,0,0,0,1,0,0,0,0,1]
  const world=identity.with(12,1)
  const cameras={front:[512,512,...world,...identity].join(',')}
  const {front}=projectMarkers(cameras,[{id:'nose',xyz:[1,.5,0]},{id:'outside',xyz:[3,0,0]}])
  assert.deepEqual(front,[{id:'nose',x:256,y:128}])
  assert.throws(()=>projectMarkers({front:'broken'},[]),/Invalid capture/)
  for (const values of [
    [1024, 512, ...world, ...identity],
    [512, 512, ...world, ...identity.with(0, Number.NaN)]
  ]) {
    assert.throws(() => projectMarkers({front: values.join(',')}, []), /Invalid capture camera/u)
  }
})

test('reference distances omit missing, unconfirmed and clipped points and weight confidence',()=>{
  const points=['a','b','c','d','e'].map(id=>({id,region:'eye',x:3,y:4}))
  const target={x:0,y:0,confidence:1}
  const targets={a:target,b:{...target,x:3,y:4,confidence:.25},c:{...target,confidence:0},e:target}
  assert.deepEqual(residuals(points,points.slice(0,4).map(p=>({...p,x:0,y:0})),targets),
    [{region:'eye',count:2,weight:1.25,baseline:4,candidate:1}])
})

test('extended review pairs diagonals, checks materials and reopens before discarding',async()=>{
  for(const drift of [false,true]){
    const io=fixture(),plan=manifest.parse({...example,review:true})
    let opened=0
    const result=compare(plan,{...io,review:(_,side)=>({materials:{version:1,skin:drift?side:'fixed'}}),
      reopenCandidate:()=>opened++})
    if(drift)await assert.rejects(result,/Material drift/)
    else{
      const report=await result
      assert(report.candidateReview.reopened)
      assert.equal(Object.keys(report.motion).length,14)
      assert.equal(io.calls.filter(name=>name==='capture').length,36)
    }
    assert.equal(opened,1)
    io.check(2)
  }
  await test('standalone generated review executes the same residual calculation and escapes markup', async () => {
    const baseline = [{id: 'nose', region: 'face', label: '</script>', x: 3, y: 4}],
      candidate = [{id: 'nose', region: 'face', x: 0, y: 0}],
      targets = {nose: {x: 0, y: 0, confidence: 1}},
      report = {
        baselineReview: {views: {front: baseline}},
        candidateReview: {views: {front: candidate}},
        cameras: {},
        preview: {animeFaceActive: true}
      },
      source = reviewPage('export const compute = REVIEW_FUNCTION\nexport const data = REVIEW_DATA', report)
    assert.ok(!source.includes('</script>'))
    /** @type {unknown} */
    const generated = await import(`data:text/javascript,${encodeURIComponent(source)}`)
    assert.ok(
      typeof generated === 'object' && generated !== null && 'compute' in generated && 'data' in generated
    )
    const compute = generated.compute
    assert.ok(typeof compute === 'function')
    /** @type {unknown} */
    const actual = Reflect.apply(compute, null, [baseline, candidate, targets])
    assert.deepEqual(actual, residuals(baseline, candidate, targets))
    assert.deepEqual(generated.data, {
      baseline: {front: baseline},
      candidate: {front: candidate},
      cameras: {},
      illustrated: true
    })
  })
})
