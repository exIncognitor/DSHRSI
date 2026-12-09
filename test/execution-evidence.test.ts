import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect,it } from 'vitest'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { executionEvidence } from '../src/host/execution-evidence.ts'
import { sha256 } from '../src/memory/hash.ts'
import { MemoryStore } from '../src/memory/store.ts'
import { resourceFile } from '../src/engine/host-resources.ts'

it('binds a report and actual results to one request and one submission',()=>{
  const report='artifact check\nVERDICT: FAIL'
  const task={type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'invoice'}]}}
  const call={type:'tool/call',data:{name:'read_delivery',callId:'a',arguments:'{}'}}
  const result={type:'tool/result',surfaceOp:'append',data:{message:{toolCallId:'a',content:[{type:'text',text:'private business result'}]}}}
  const verdict={type:'tool/result',data:{meta:{rsi:1,op:'submit',verdict:'FAIL',report:{sha256:sha256(report)}}}}
  const events=[task,call,result,task,call,result,verdict,call,result].map((e,seq)=>({...e,seq})) as unknown as SessionEvent[]
  const evidence=executionEvidence(events,6,report)
  expect(evidence?.observations.map(r=>r.tool)).toEqual(['read_delivery'])
  expect(JSON.stringify(evidence)).not.toContain('private business result')
  expect(executionEvidence(events,6,'another report')).toBeUndefined()
  expect(executionEvidence(events,5,report)).toBeUndefined()
})

it('retains an interactive resource draft without an independently witnessed inspection',async()=>{
  const root=await mkdtemp(join(tmpdir(),'dshrsi-witness-'))
  try{
    const store=new MemoryStore(root,{maxFiles:4,maxFileBytes:4096,maxTotalBytes:8192},
      {keepHistory:false,requiredInspectionTool:'inspect_delivery',hostResourceTrial:async()=>{throw Error('Should not grade an unwitnessed task')}})
    await store.init()
    const draft=await store.openDraft('task')
    await store.writeDraft(draft,resourceFile,JSON.stringify({version:1,actorPrompt:'a',tools:[]}))
    const before=await store.treeHash()
    await expect(store.commit(draft,{kind:'task',outcome:'FAIL'})).rejects.toThrow('independent inspection')
    expect(await store.treeHash()).toBe(before)
    expect(await store.reopenDraft('task')).toBeDefined()
  } finally{await rm(root,{recursive:true,force:true})}
})
