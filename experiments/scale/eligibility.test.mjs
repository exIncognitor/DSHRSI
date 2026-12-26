import test from 'node:test'
import assert from 'node:assert/strict'
import {prepare,proposal,decide} from './eligibility.mjs'
import {findForRequest} from '../../lib/host/project-resources.js'
const request='Return only the total number of items.\n\x60\x60\x60json\n[15004773,4398008]\n\x60\x60\x60'
const tool={name:'rsi_ext_count',description:'Count items',source:'x=>String(JSON.parse(x).length)',contextTerms:['deadbeef1234','cafebabe5432','123412341234','432143214321'],requires:[]}
const bundle={version:1,tools:[tool],actorPrompt:'do not silently transfer',receipt:{tool:tool.name,prefix:'x',suffix:''}}
const store={treeHash:async()=>'pin',hostResources:async()=>bundle}
const result=(index=1)=>({finish:'stop',text:JSON.stringify({check:'count',index}),tools:[]})
test('opt-in scope check only sees contract and approved code, never the rows or a receipt',async()=>{
  const snap=structuredClone(bundle)
  const r=await prepare({store,expected:'pin',request,allowProjectCode:true,infer:async args=>{
    assert.equal(args.limit,240)
    assert(!JSON.stringify(args).includes('15004773'))
    assert(!JSON.stringify(args).includes('silently transfer'))
    return result()
  }})
  assert.equal(r.choice.snapshot.actorPrompt,'')
  assert.equal(r.choice.snapshot.receipt,undefined)
  assert.equal(findForRequest(r.choice.snapshot,request)[0].source,tool.source)
  assert.deepEqual(bundle,snap)
})
test('opt-in, project isolation and one-turn binding',async()=>{
  await assert.rejects(()=>prepare({store,expected:'pin',request}),/opt-in/)
  await assert.rejects(()=>prepare({store,expected:'other',request,allowProjectCode:true}),/Wrong snapshot/)
  let i=0
  await assert.rejects(()=>prepare({store:{...store,treeHash:async()=>i++?'new':'pin'},expected:'pin',request,allowProjectCode:true,infer:async()=>result()}),/Changed/)
  for(const text of [request+request,request.split('\n')[0],'/rsi-receipt\n'+request,'Authorization: private\n'+request]){
    assert.equal(proposal(bundle,text),undefined)
  }
  for(const change of [{requires:['rsi_ext_a']},{contextTerms:[]},{source:'password="masked"'},{source:'{"access_token":"example"}'},{description:'secret=masked'}])assert(!proposal({...bundle,tools:[{...tool,...change}]},request))
  assert.equal(decide(proposal(bundle,request),result(),request+' extra').reason,'ineligible')
})
test('malformed output, unoffered indices, refusals and function calls cannot grant access',()=>{
  const q=proposal(bundle,request)
  for(const bad of [undefined,result(-1),result(0),result(2),result(1.1),result('1'),{...result(),finish:'length'},{...result(),text:'bad'},{...result(),tools:[{}]},{...result(),text:'{"check":"x","index":1,"tool":"other"}'}])
    assert.deepEqual(decide(q,bad,request).snapshot.tools,[])
})
