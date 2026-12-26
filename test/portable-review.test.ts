import { describe,expect,it,vi } from 'vitest'
import { mkdtemp,rm,readdir,readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { MemoryStore } from '../src/memory/store.ts'
import { independentReview, signals, comparePanel, inspectTurn, type Panel } from '../src/host/portable-review.ts'
import { reviewOpportunity } from '../src/host/opportunities.ts'
import { contextTerms,findForRequest,projectActorPrompt } from '../src/host/project-resources.ts'
import { Config } from '../src/config.ts'

const request='Return only the sum.\n\x60\x60\x60json\n[2,3]\n\x60\x60\x60'
const oracle='x=>String(JSON.parse(x).reduce((a,b)=>a+b,0))'
const plan={channel:'answer',rule:'Sum numbers',oracle,target:'[3,5]',retention:'[1]',boundary:'[]'}
const panel:Panel=[{group:'target',request:'t',expected:'8'},{group:'retention',request:'r',expected:'1'},{group:'boundary',request:'b',expected:'0'}]
const grade={parent:{},candidate:{},parentHash:'p',candidateHash:'c'}
const reply=(...outputs:string[])=>vi.fn(async()=>outputs.shift()!)
describe('automatic evidence and release without a project grader',()=>{
  it('does not diagnose conversation, hallucinated output files or inconclusive checks',async()=>{
    expect(signals('Hello',[])).toEqual([])
    const read=vi.fn(async()=>undefined)
    const log={}
    expect(await independentReview(reply(JSON.stringify({...plan,channel:'file',file:'a.txt'})),request,'5',log,read)).toBeUndefined()
    expect(log).toMatchObject({reason:'missing-evidence'})
    for(const second of [{oracle:'x=>"0"'},{wait:'ambiguous'}]){
      expect(await independentReview(reply(JSON.stringify(plan),JSON.stringify(second)),request,'4',{},read)).toBeUndefined()
    }
  })
  it('binds two blind implementations to a distinct challenge set',async()=>{
    const ask=reply(JSON.stringify(plan),JSON.stringify({oracle}))
    const r=await independentReview(ask,request,'incorrect',{},async()=>undefined)
    expect(r?.check).toMatchObject({expected:'5',actual:'incorrect'})
    expect(r?.panel.map(x=>x.expected)).toEqual(['8','1','0'])
    expect(JSON.stringify(ask.mock.calls)).not.toContain('incorrect')
    const duplicate=reply(JSON.stringify({...plan,retention:'[2,3]'}))
    expect(await independentReview(duplicate,request,'4',{},async()=>undefined)).toBeUndefined()
  })
  it('attributes infrastructure faults separately and honors a withdrawn request',async()=>{
    const trace={}
    const ask=reply()
    await inspectTurn({} as Agent,request,[{type:'tool/result',data:{message:{isError:true,content:[{type:'text',text:'EACCES'}]}}}] as unknown as SessionEvent[],'',ask,trace)
    expect(trace).toMatchObject({reason:'environment'})
    await independentReview(ask,'我改主意了，取消之前的请求','OK',trace,async()=>undefined,[request])
    expect(trace).toMatchObject({reason:'changed-request'})
    expect(ask).not.toHaveBeenCalled()
  })
  it('requires a target gain and preserves actual retention and edge behavior',async()=>{
    for(const [outputs,expected] of [
      [['4','8','1','1','0','0'],'accept'],
      [['4','8','1','9','0','0'],'retain'],
      [['8','8','1','1','7','0'],'retain'],
      [['4','8','1','1','9','9'],'retain'],
      [['4','8','9','1','0','0'],'inconclusive'],
    ] as const){
      const trial=await comparePanel(reply(...outputs),panel,undefined,undefined,{})
      expect((await trial(grade)).decision).toBe(expected)
    }
  })
  it('avoids unrelated skills when different tasks share a JSON input type',()=>{
    const prefix='Calculate delivery distance in kilometers for these routes, return only a decimal integer.'
    const input=prefix+'\n```json\n[[1,5],[2,3]]\n```'
    const bundle={version:1 as const,actorPrompt:'',tools:[{name:'rsi_ext_distance',source:'x=>x',
      requires:[],description:'JSON array integer',contextTerms:contextTerms(input)}]}
    expect(findForRequest(bundle,input.replace('1,5','3,7'))).toHaveLength(1)
    const unrelated=input.replace(prefix,'Rank employee promotion scores as an integer.')
    expect(findForRequest(bundle,unrelated)).toHaveLength(0)
    const learned={...bundle,actorPrompt:'Call rsi_ext_distance now.'}
    expect(projectActorPrompt(learned,false,unrelated)).toBe('')
    expect(projectActorPrompt(learned,false,input)).toBe(learned.actorPrompt)
    expect(projectActorPrompt({...bundle,actorPrompt:'Check route.',promptTerms:contextTerms(input)},false,unrelated)).toBe('')
  })
  it('claims a turn once, runs a bounded trial, and mounts the accepted resource only in its project',async()=>{
    const dir=await mkdtemp(join(tmpdir(),'dshrsi-portable-'))
    try{
      const limits={maxFiles:32,maxFileBytes:49152,maxTotalBytes:98304}
      const store=new MemoryStore(dir,limits,{keepHistory:false})
      await store.init()
      const history=[{seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:request}]}},
        {type:'assistant/message',data:{message:{content:[{type:'text',text:'4'}]}}}]
      const answers=[JSON.stringify(plan),JSON.stringify({oracle}),JSON.stringify({reason:'avoid arithmetic mistakes',action:{kind:'edit',actorPrompt:'Use exact arithmetic.'}}),'4','8','1','1','0','0','4','5']
      const stream=vi.fn(async function*(){yield {type:'text-delta',text:answers.shift()};yield {type:'finish',reason:{kind:'stop'}}})
      const a={session:{id:'test',header:{cwd:dir},snapshotEvents:()=>history},ctx:{llm:{stream},tools:{schemas:()=>[]}}} as unknown as Agent
      const run=(turn:number,budget=12)=>reviewOpportunity(a,turn,new AbortController().signal,store,{...Config().evaluation,reviewRequests:budget},{model:'test',provider:'test'})
      await run(0,0)
      expect(stream).not.toHaveBeenCalled()
      await Promise.all([run(1),run(1)])
      expect(stream).toHaveBeenCalledTimes(11)
      expect((await store.hostResources())?.actorPrompt).toBe('Use exact arithmetic.')
      const records=await readdir(join(dir,'opportunities'))
      expect(records).toHaveLength(1)
      const log=JSON.parse(await readFile(join(dir,'opportunities',records[0]!),'utf8'))
      expect(log).toMatchObject({outcome:'published',replay:{gate:{gained:2,lost:0}}})
      const other=new MemoryStore(join(dir,'other'),limits,{keepHistory:false})
      await other.init()
      expect(await other.hostResources()).toBeUndefined()
      const changed=await store.openDraft('changed')
      await store.writeDraft(changed,'lessons/unreviewed.md','additional bytes')
      const trial=vi.fn()
      await expect(store.commit(changed,{kind:'task',outcome:'FAIL'},{trial,expectedTree:changed.baseHash}))
        .rejects.toThrow('Reviewed draft changed')
      expect(trial).not.toHaveBeenCalled()
      await store.discardDraft('changed')
      await store.freeze()
      await run(2)
      expect(stream).toHaveBeenCalledTimes(11)
    }finally{await rm(dir,{recursive:true,force:true})}
  })
})
