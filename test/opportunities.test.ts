import {describe,it,expect,vi} from 'vitest'
import {mkdtemp,readdir,readFile,rm} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {Agent} from '@deepseek-ai/dsh-agent'
import {MemoryStore} from '../src/memory/store.ts'
import {applyResourceEdit,classifyOpportunity,reviewOpportunity,diagnosisRequest} from '../src/host/opportunities.ts'
import type {EvaluationConfig} from '../src/config.ts'
const c=(expected:string|null,actual:string|null,known=true)=>({requirement:'amount',source:'ledger',expected,actual,known})
describe('ordinary-turn independent acceptance',()=>{
 it('separates actionable evidence, complete success, and missing ground truth',()=>{
  expect(classifyOpportunity([])).toBe('wait')
  expect(classifyOpportunity([c('7','7'),c(null,'0',false)])).toBe('wait')
  expect(classifyOpportunity([c('7','7')])).toBe('skip')
  expect(classifyOpportunity([c('7',null),c(null,'0',false)])).toBe('learn')
 })
 it('supports independent instruction and executable edits, retaining unaffected resources',()=>{
  const base=applyResourceEdit(undefined,{kind:'edit',upsert:[{name:'rsi_ext_cents',description:'charge in cents',source:'x=>x'}]})
  const revised=applyResourceEdit(base,{kind:'edit',actorPrompt:'Confirm receipt.'})
  expect(revised.tools).toEqual(base.tools)
  expect(base.actorPrompt).toBe('')
  expect(()=>applyResourceEdit(base,{kind:'edit',upsert:[{name:'rsi_ext_total',description:'total charge',source:'x=>x',requires:['rsi_ext_missing']}]})).toThrow()
 })
 it('summarizes long record batches for diagnosis without altering the spec or short requests',()=>{
   const text='Settle records.\n```json\n'+JSON.stringify(['a','b','c','d','last-record'])+'\n```'
   const view=diagnosisRequest(text)
   expect(view.startsWith('Settle records.')).toBe(true)
   expect(view).toContain('"length":5');expect(view).not.toContain('last-record')
   expect(diagnosisRequest('Save the amount.')).toBe('Save the amount.')
 })
 it('claims each user turn once; abstains on malformed evidence and absent graders',async()=>{
  const root=await mkdtemp(join(tmpdir(),'dshrsi-op-test-'))
  try{
   const store=new MemoryStore(root,{maxFiles:32,maxFileBytes:49152,maxTotalBytes:98304},{keepHistory:false})
   await store.init()
   const stream=vi.fn(async function*(){yield {type:'text-delta',text:JSON.stringify({reason:'Different orders need the same workflow.',action:{kind:'edit',actorPrompt:'Check delivery.'}})};yield {type:'finish',reason:{kind:'stop'}}})
   const history:unknown[]=[{seq:1,type:'user/message',data:{source:{kind:'user'},content:[{type:'text',text:'Save an order'}]}}]
   const agent={session:{id:'s',header:{cwd:root},snapshotEvents:()=>history},ctx:{llm:{stream},tools:{schemas:()=>[]}}} as unknown as Agent
   const checker="const fs=require('node:fs');const q=JSON.parse(fs.readFileSync(0));console.log(JSON.stringify({binding:q.binding,checks:"+JSON.stringify([c('7','8')])+"}))"
   const run=(turn:number,command:string[])=>reviewOpportunity(agent,turn,new AbortController().signal,store,{opportunityCommand:command} as EvaluationConfig,{provider:'example',model:'example'})
   const cmd=[process.execPath,'-e',checker]
   await Promise.all([run(1,cmd),run(1,cmd)])
   expect(stream).toHaveBeenCalledTimes(1)
   await run(2,[process.execPath,'-e',"console.log('{}')"])
   const records=await Promise.all((await readdir(join(root,'opportunities'))).map(async n=>JSON.parse(await readFile(join(root,'opportunities',n),'utf8'))))
   expect(records.find(r=>r.turn===1)).toMatchObject({decision:'learn',outcome:'withheld',proposalRequests:1,inspections:1})
   expect(records.find(r=>r.turn===2)).toMatchObject({decision:'wait',proposalRequests:0})
   stream.mockImplementationOnce(async function*(){yield {type:'text-delta',text:'not-json'};yield {type:'finish',reason:{kind:'stop'}}})
   await run(3,cmd)
   const refresh=async()=>Promise.all((await readdir(join(root,'opportunities'))).map(async n=>JSON.parse(await readFile(join(root,'opportunities',n),'utf8'))))
   expect((await refresh()).find(r=>r.turn===3)).toMatchObject({proposalRequests:2,outcome:'withheld',invalidProposal:{attempt:1}})
   history.push({type:'tool/call',data:{name:'rsi_submit',callId:'a'}},{type:'tool/result',surfaceOp:'append',data:{message:{toolCallId:'a'},meta:{rsi:1,op:'submit',verdict:'PASS'}}})
   await run(4,cmd)
   expect((await refresh()).find(r=>r.turn===4)).toMatchObject({decision:'manual',inspections:0,proposalRequests:0})
   history.push({type:'turn/start',data:{turn:5}})
   await run(5,cmd)
   expect(await store.journal()).toHaveLength(0)
   await store.freeze()
   await run(6,cmd)
   expect(await readdir(join(root,'opportunities'))).toHaveLength(4)
  }finally{await rm(root,{recursive:true,force:true})}
 })
})
