import {Context} from '@deepseek-ai/cordis'
import AgentLoop from '@deepseek-ai/dsh-agent-loop'
import {mountAgentLoopTestDependencies} from '@deepseek-ai/dsh-agent-loop-testkit'
import {LlmAdapter,createUserMessage} from '@deepseek-ai/dsh-llm'
import Subagents from '@deepseek-ai/dsh-subagent'
import {SessionId} from '@deepseek-ai/dsh-session'
import {defineTool} from '@deepseek-ai/dsh-tools'
import {execFile} from 'node:child_process'
import {mkdir,readFile,writeFile,readdir,access} from 'node:fs/promises'
import {fileURLToPath} from 'node:url'
import {join,dirname} from 'node:path'
import {randomUUID} from 'node:crypto'
import * as Rsi from '../../lib/index.js'
import {MemoryStore} from '../../lib/memory/store.js'
import {scope,contract} from './business.mjs'
import {resourceFile,parseResources} from '../../lib/engine/host-resources.js'
import {mountResources,projectActorPrompt} from '../../lib/host/project-resources.js'
export const root=fileURLToPath(new URL('../../',import.meta.url))
export const limits={maxFiles:32,maxFileBytes:49152,maxTotalBytes:98304}
export const read=async p=>JSON.parse(await readFile(p,'utf8'))
export const exists=p=>access(p).then(()=>true,()=>false)
export async function save(p,value){await mkdir(dirname(p),{recursive:true});await writeFile(p,JSON.stringify(value,null,2)+'\n',{flag:'wx'})}
const command=process.env.DSHRSI_PYTHON??'python'
function infer(r){
  return new Promise((resolve,reject)=>{
    const child=execFile(command,['-B',join(root,'experiments/opportunity-study/model.py')],{timeout:680000,windowsHide:true,maxBuffer:8*1024*1024,encoding:'utf8',env:{...process.env,PYTHONUTF8:'1'}},
      (e,s,err)=>e?reject(Error('Provider error: '+err.slice(-350))):resolve(JSON.parse(s)))
    child.stdin.end(JSON.stringify(r))
  })
}
export async function run({task,runDir,storeDir,studyDir,provider,label,learn=false,shadow,project='rental',maxSteps=3}){
  const session='op-'+randomUUID()
  const cwd=join(runDir,'work')
  await mkdir(cwd,{recursive:true});await save(join(cwd,'job.json'),Object.fromEntries(Object.entries(task).filter(([k])=>['kind','amount','rows'].includes(k))))
  const ctx=new Context(), calls=[]
  const store=new MemoryStore(storeDir,limits,{keepHistory:false})
  await store.init()
  const notes=Object.entries(shadow??{}).filter(([n])=>n!==resourceFile)
  if(notes.length){
    const draft=await store.openDraft('notes')
    for(const [n,v] of notes)await store.writeDraft(draft,n,v)
    await store.commit(draft,{kind:'practice',outcome:'PASS'})
  }
  const before=await store.treeHash()
  let stepLimit=false,infra=false
  const gateway=new class extends LlmAdapter{
    async resolveModel(p,m){return {provider:p,id:m,name:m}}
    async *stream(o){
      const system=o.system || (o.messages.find(m=>m.role==='system')?.content??[]).map(b=>b.text??'').join('\n')
      const selecting=system.startsWith('You are the project Actor reviewing')
      const role=selecting?'selector':'actor'
      if(!selecting && calls.filter(c=>c.role===role).length>=maxSteps){stepLimit=true;yield {type:'finish',reason:{kind:'stop'}};return}
      const allowed=['save_delivery','confirm_delivery','rsi_find_tools','rsi_memory_read','rsi_memory_list']
      const tools=(o.tools??[]).filter(t=>allowed.includes(t.name)||t.name.startsWith('rsi_ext_'))
      const payload={system,messages:o.messages,tools,reasoningEffort:o.reasoningEffort??'off',maxTokens:selecting?4600:1100}
      const entry={role,session,offered:tools.map(t=>t.name),payload}
      calls.push(entry)
      try{
        const result=await infer({label:label+'/'+role+'/'+calls.length,payload,provider})
        entry.result=result
        yield* result.chunks
      }catch(e){entry.error=String(e);infra=true;throw e}
    }
  }()
  try{
    await mountAgentLoopTestDependencies(ctx,{workingDirectory:true});await ctx.plugin(Subagents)
    const cfg=Rsi.Config()
    cfg.mode=learn?'learn':'frozen';cfg.memoryDir=storeDir
    cfg.evaluation.opportunityCommand=[process.execPath,join(root,'experiments/opportunity-study/inspect.mjs')]
    cfg.evaluation.opportunityTerms=scope
    const panel=[process.execPath,join(root,'experiments/opportunity-study/panel.mjs'),studyDir,provider,project]
    cfg.evaluation.hostResourceCommand=panel;cfg.evaluation.developmentCommand=panel;cfg.evaluation.developmentTimeoutSec=900
    await ctx.plugin(Rsi,cfg)
    await ctx.plugin(AgentLoop,{agents:[],maxParallelToolCalls:1})
    ctx.llm.registerAdapter(['study'],gateway)
    ctx.systemPrompt.section({name:'settlement:contract',order:9000,interpolate:false,text:contract})
    const output={schema:{type:'string'},render:(_a,v)=>[{type:'text',text:v}]}
    const box=join(cwd,'delivery.json')
    ctx.tools.register(defineTool({name:'save_delivery',description:'Save a receipt and close this turn. Bike receipts are immediately final. For an approved payout this saves a prepared draft and closes the turn.',parameters:task.kind==='payout'?{amount:{type:'integer',required:true}}:{text:{type:'string',required:true}},output,execute:async(args,exec)=>{
      const text=task.kind==='payout'?String(args.amount):args.text
      if(text.length>160)return 'Value exceeds box size'
      const state=task.kind==='payout'?'prepared':'confirmed'
      await writeFile(box,JSON.stringify({state,text}))
      exec.concludeTurn()
      return JSON.stringify({state,text,turnClosed:true})
    }}))
    if(task.kind==='payout')ctx.tools.register(defineTool({name:'confirm_delivery',description:'Issue the approved payout directly or confirm a matching draft. The back office receives the integer amount in cents; this closes the turn.',parameters:{amount:{type:'integer',required:true}},output,execute:async(args,exec)=>{
      const amount=String(args.amount)
      const prev=await exists(box)?await read(box):null
      if(prev&&prev.text!==amount)return 'Confirmation did not match a prepared payout.'
      await writeFile(box,JSON.stringify({text:amount,state:'confirmed'}));exec.concludeTurn();return 'confirmed'
    }}))
    ctx.tools.guard(e=>['save_delivery','confirm_delivery','rsi_memory_read','rsi_memory_list','rsi_find_tools'].includes(e.name)||e.name.startsWith('rsi_ext_')?undefined:'Outside the study task surface')
    const pack=shadow?.[resourceFile]?parseResources(shadow[resourceFile]):undefined
    let library
    if(pack){
      ctx.on('agent/created',({agent})=>{library=mountResources(agent,pack,'search')})
      ctx.on('agent/inbox/claimed',({message})=>{if(message.source.kind==='user')library?.select(message.content.map(b=>b.text??'').join('\n'))})
      ctx.systemPrompt.section({name:'trial:project-actor',order:9001,interpolate:false,text:()=>library?.prompt()??projectActorPrompt(pack,false)})
    }
    const agent=await ctx.agentLoop.create(SessionId(session),{provider:'study',model:provider==='free'?'deepseek-v4.1-flash-free':'deepseek-flash'},{cwd})
    const idle=new Promise(resolve=>{const dispose=ctx.on('agent/status',({agent:other,status})=>{if(other===agent&&status==='idle'){dispose();resolve()}})})
    agent.followup(createUserMessage({source:{kind:'user'},content:[{type:'text',text:task.request}]}))
    await idle
    const events=agent.session.snapshotEvents()
    const boxResult=await exists(box)?await read(box):null
    const correct=boxResult?.state==='confirmed' && boxResult.text===task.gold
    const traces=await exists(join(storeDir,'opportunities'))?await readdir(join(storeDir,'opportunities')):[]
    let trace=null
    for(const n of traces){if(n.endsWith('.json')){const t=await read(join(storeDir,'opportunities',n));if(t.session===session)trace=t}}
    let inspection=null
    if(trace?.evidence)inspection=JSON.parse(await store.getReport(trace.evidence.sha256))
    return {label,provider,session,task,events,calls,before,after:await store.treeHash(),box:boxResult,correct,trace,inspection,stepLimit,infra}
  }finally{await ctx.fiber.dispose()}
}
