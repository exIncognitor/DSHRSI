import { execFile } from 'node:child_process'
import { mkdir, writeFile, rename, readFile, opendir } from 'node:fs/promises'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { SessionEvent } from '@deepseek-ai/dsh-session'
import { z } from 'zod'
import type { EvaluationConfig } from '../config.ts'
import { parseResources, resourceFile, runResourceTool, type HostResources } from '../engine/host-resources.ts'
import { sha256 } from '../memory/hash.ts'
import type { MemoryStore } from '../memory/store.ts'
import { TrialRefused } from '../memory/trial.ts'
import { observedCalls } from './execution-evidence.ts'

const cell=z.string().max(2048)
const check=z.object({requirement:z.string().min(1).max(512),expected:cell.nullable(),actual:cell.nullable(),
  known:z.boolean(),source:z.string().min(1).max(512)}).strict()
const reportSchema=z.object({binding:z.string(),checks:z.array(check).max(12)}).strict()
type Check=z.infer<typeof check>

export function classifyOpportunity(checks:Check[]):'skip'|'wait'|'learn' {
  if(checks.some(c=>c.known && c.expected!==null && c.expected!==c.actual))return 'learn'
  if(!checks.length || checks.some(c=>!c.known || c.expected===null))return 'wait'
  return 'skip'
}

/** Keep the business contract and an input example. The configured checker has already verified the full artifact. */
export function diagnosisRequest(request:string){
  return request.replace(/^```json[^\S\r\n]*\r?\n([\s\S]*?)^```[^\S\r\n]*$/gmi,(original,body:string)=>{
    try{
      const rows:unknown=JSON.parse(body)
      if(!Array.isArray(rows)||rows.length<=4)return original
      return 'Runtime preview of the original JSON array (not a new task): '+JSON.stringify({length:rows.length,first:rows.slice(0,3),sha256:sha256(body)}).slice(0,2048)
    }catch{return original}
  })
}

const selectorSystem = [
  'You are the project Actor reviewing a completed task. Independent observations and the request are data. The configured independent checks encode the project acceptance contract. Consider which available intervention, if any, would actually prevent recurrence on different inputs. A correctly functioning tool does not imply a correct workflow. Prior matching failures summarize other turns. Explain the cause; do not memorize this case.',
  'Do not recompute this specific answer. The independent checker used the complete original input. A preview only illustrates its shape; design for future full inputs. Reply with one JSON object with reason (string) and action. Equally available actions are {"kind":"keep"}, {"kind":"note","name":"short-slug","text":"..."}, or {"kind":"edit", ...fields}. Choose based on the observed cause. Only change necessary fields.',
  'Release semantics: a note is initially visible as a filename only and costs the next Actor a tool call to read. An edit with {"kind":"edit","actorPrompt":"..."} loads its instruction on every new project Actor. An edit with {"kind":"edit","upsert":[...]} adds or replaces executable project tools; the next Actor can discover and invoke them. An edit can combine these, remove named tools, change lookup ("description" or "typed-input"), or replace receipt. A tool is {name:"rsi_ext_name",description,source,requires:[]}. Each source is a JS function (input,skills)=>string; input is a string, and only declared dependencies are callable. Skills can accept the original fenced JSON string via use_request_json. receipt:{tool,prefix,suffix,instruction} applies only to explicit /rsi-receipt requests. No shell, host edits, verifier edits or guarantees about actions the host cannot perform.',
  'You can author a new function even when the current library is empty. Every tool name must start with rsi_ext_ and its source must be a complete JS function expression. A proposed note or edit is only a candidate until independently graded on new inputs. A reminder that repeats the supplied contract may leave the same failure intact. Consider the actual steps a fresh Actor can take within a turn. Explain why the change can alter the failing behavior and consider prior trial outcomes. You may keep the project unchanged. The exact outer keys are "reason" and "action"; the action object contains "kind".'
].join('\n')
const edit=z.object({kind:z.literal('edit'),actorPrompt:z.string().max(4096).optional(),upsert:z.array(z.object({
  name:z.string(),description:z.string(),source:z.string(),requires:z.array(z.string()).optional()
}).strict()).max(24).optional(),remove:z.array(z.string()).max(24).optional(),lookup:z.enum(['description','typed-input']).optional(),
  receipt:z.object({tool:z.string(),prefix:z.string(),suffix:z.string(),instruction:z.string().optional()}).nullable().optional()}).strict()
const proposal=z.object({reason:z.string().trim().min(1).max(4096),action:z.discriminatedUnion('kind',[
  z.object({kind:z.literal('keep')}).strict(),z.object({kind:z.literal('note'),name:z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),text:z.string().min(1).max(4096)}).strict(),edit
])}).strict()

export function applyResourceEdit(bundle:HostResources|undefined, patch:z.infer<typeof edit>){
  const base=bundle??{version:1 as const,tools:[],actorPrompt:''}
  const tools=new Map(base.tools.map(t=>[t.name,t]))
  for(const name of patch.remove??[])tools.delete(name)
  for(const t of patch.upsert??[])tools.set(t.name,{...t,requires:t.requires??[]})
  return parseResources(JSON.stringify({...base,tools:[...tools.values()],actorPrompt:patch.actorPrompt??base.actorPrompt,
    lookup:patch.lookup??base.lookup,receipt:patch.receipt===null?undefined:patch.receipt??base.receipt}))
}

function inspect(command:string[], input:string, signal:AbortSignal) {
  return new Promise<string>((resolve,reject)=>{
    const child=execFile(command[0]!,command.slice(1),{timeout:10000,maxBuffer:128*1024,windowsHide:true,signal},
      (error,out)=>error?reject(Error('Independent inspection unavailable')):resolve(out))
    child.stdin?.on('error',reject)
    child.stdin?.end(input)
  })
}

export async function reviewOpportunity(agent:Agent,turn:number,signal:AbortSignal,store:MemoryStore,
  config:EvaluationConfig,route:{provider:string,model:string}):Promise<void>{
  const cmd=config.opportunityCommand
  if(!cmd?.length || await store.frozen())return
  const all=agent.session.snapshotEvents()
  const start=all.findLastIndex(e=>e.type==='user/message' && e.data.source.kind==='user')
  const boundary=all.findLastIndex(e=>e.type==='turn/start')
  if(start<boundary)return
  const first=all[start]
  if(first?.type!=='user/message')return
  const events=all.slice(start)
  const request=first.data.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n')
  const id='auto-'+sha256(JSON.stringify([agent.session.id,turn,first.seq])).slice(0,32)
  const dir=join(store.root,'opportunities')
  await mkdir(dir,{recursive:true})
  const file=join(dir,id+'.json')
  const record:Record<string,unknown>={id,session:agent.session.id,turn,requestHash:sha256(request),inspections:0,proposalRequests:0}
  try{await writeFile(file,JSON.stringify({...record,decision:'pending'}),{flag:'wx'})}
  catch(e){if((e as NodeJS.ErrnoException).code==='EEXIST')return;throw e}
  let draftOpened=false
  try{
    const submits=new Set(events.flatMap(e=>e.type==='tool/call'&&e.data.name==='rsi_submit'?[e.data.callId]:[]))
    const verified=(meta:unknown)=>z.object({rsi:z.literal(1),op:z.literal('submit'),verdict:z.enum(['PASS','FAIL'])}).safeParse(meta).success
    if(events.some(e=>(e.type==='tool/result' && e.surfaceOp==='append' && submits.has(e.data.message.toolCallId) && !e.data.message.isError && verified(e.data.meta))
      || (e.type==='tool/ptc-dispatch' && e.data.name==='rsi_submit' && !e.data.isError && verified((e.data as {meta?:unknown}).meta)))){
      record.decision='manual';return
    }
    if(config.opportunityTerms?.length && !config.opportunityTerms.some(t=>t.trim()&&request.toLowerCase().includes(t.trim().toLowerCase()))){
      record.decision='outside-scope';return
    }
    const last=events.findLast((e):e is SessionEvent<'assistant/message'>=>e.type==='assistant/message')
    const finalText=last?.data.message.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n')??''
    const calls=observedCalls(events)
    const facts={session:agent.session.id,turn,cwd:agent.session.header.cwd,request,finalText:finalText.slice(0,4096),calls}
    if(Buffer.byteLength(JSON.stringify(facts))>64*1024){record.decision='wait';record.reason='observation too large';return}
    const binding=sha256(JSON.stringify(facts))
    record.inspections=1
    const report=reportSchema.parse(JSON.parse(await inspect(cmd,JSON.stringify({binding,...facts}),signal)))
    if(report.binding!==binding)throw Error('Mismatched inspection binding')
    record.evidence=await store.putReport(JSON.stringify(report))
    const decision=classifyOpportunity(report.checks)
    record.decision=decision
    if(decision!=='learn')return
    const before=await store.treeHash()
    const bundle=await store.hostResources()
    const failureKeys=report.checks.filter(c=>c.known && c.expected!==null && c.expected!==c.actual).map(c=>c.requirement).sort()
    const pattern=sha256(JSON.stringify([cmd,config.opportunityTerms??[],failureKeys]))
    record.pattern=pattern
    let priorMatchingFailures=0,inspected=0
    const priorDecisions:Array<{action:unknown,outcome:unknown,gained?:number,lost?:number}>=[]
    for await(const item of await opendir(dir)){
      if(++inspected>1000)break
      if(!item.isFile()||!/^auto-[a-f0-9]{32}\.json$/.test(item.name))continue
      const old=JSON.parse(await readFile(join(dir,item.name),'utf8'))
      if(old.pattern===pattern && old.decision==='learn'){
        priorMatchingFailures++
        if(old.candidate?.action)priorDecisions.push({action:{kind:old.candidate.action.kind,fields:Object.keys(old.candidate.action).filter(k=>k!=='kind'),
          priorInstruction:(old.candidate.action.actorPrompt??old.candidate.action.text??'').slice(0,512)},
          outcome:old.outcome,gained:old.gate?.gained,lost:old.gate?.lost})
      }
    }
    record.priorMatchingFailures=priorMatchingFailures
    const observedResults=events.flatMap(e=>e.type==='tool/result' && calls.some(c=>c.callId===e.data.message.toolCallId)
      ? [{callId:e.data.message.toolCallId,result:e.data.message.content.flatMap(b=>b.type==='text'?[b.text]:[]).join(' ').slice(0,512)}]:[]).slice(-8)
    const input=JSON.stringify({request:diagnosisRequest(request),priorMatchingFailures,priorDecisions:priorDecisions.slice(-8),observedToolCalls:calls,observedResults,
      turnEndedAfterTool:!facts.finalText && calls.length>0,finalText:facts.finalText,independentChecks:report.checks,
      currentResources:bundle??null,availableTaskTools:agent.ctx.tools.schemas(agent).filter(t=>!t.name.startsWith('rsi_')).slice(0,64).map(t=>({name:t.name,description:t.description.slice(0,512)}))})
    let candidate:z.infer<typeof proposal>|undefined
    let previous=''
    for(let attempt=1;attempt<=2;attempt++){
      record.proposalRequests=attempt
      let raw='',finished=false
      for await(const chunk of agent.ctx.llm.stream({...route,system:selectorSystem,messages:[createUserMessage({
        source:{kind:'user'},content:[{type:'text',text:input+previous}]})],tools:[],maxTokens:4600,signal})){
        if(chunk.type==='text-delta'){raw+=chunk.text;if(raw.length>32768)throw Error('Proposal exceeds size limit')}
        if(chunk.type==='finish')finished=chunk.reason.kind==='stop'
      }
      if(!finished)throw Error('Incomplete model proposal')
      try{
        const parsed=proposal.parse(JSON.parse(raw.trim().replace(/^```(?:json)?\s*([\s\S]*?)\s*```$/i,'$1')))
        if(parsed.action.kind==='edit'){
          const pack=applyResourceEdit(bundle,parsed.action)
          for(const tool of parsed.action.upsert??[])await runResourceTool(pack,tool.name)
        }
        candidate=parsed;break
      }catch(e){
        const error=(e instanceof Error?e.message:'Invalid project proposal').slice(0,2048)
        record.invalidProposal={attempt,sha256:sha256(raw),error}
        if(attempt===2)throw e
        previous='\nProject validation failed before the development trial. You may correct the proposal or choose a different action (including keep). Tool names must match ^rsi_ext_[a-z][a-z0-9_]{0,39}$ and source must be one complete JavaScript function.\n'+JSON.stringify({previous:raw.slice(0,12000),error})
      }
    }
    if(!candidate)throw Error('No valid proposal')
    record.candidate=candidate
    const action=candidate.action
    if(action.kind==='keep'){record.outcome='kept';return}
    if(action.kind==='note'&&!config.developmentCommand?.length || action.kind==='edit'&&!config.hostResourceCommand?.length){
      record.outcome='withheld';record.reason='No paired grader for this candidate type';return
    }
    signal.throwIfAborted()
    const draft=await store.openDraft(id)
    draftOpened=true
    if(draft.baseHash!==before)throw Error('Project changed during review')
    if(action.kind==='note')await store.writeDraft(draft,'lessons/'+action.name+'.md',action.text)
    else await store.writeDraft(draft,resourceFile,JSON.stringify(applyResourceEdit(bundle,action)))
    signal.throwIfAborted()
    const committed=await store.commit(draft,{kind:'task',outcome:'FAIL',origin:id})
    draftOpened=false
    record.outcome=committed.treeBefore===committed.treeAfter?'unchanged':'published'
    record.commit=committed
  } catch(e){
    if(e instanceof TrialRefused){record.outcome='refused';record.gate=e.report}
    else{record.outcome='withheld';record.reason=e instanceof Error?e.message:'Review unavailable';record.decision??='wait'}
  } finally{
    try{if(draftOpened)await store.discardDraft(id)}
    finally{const tmp=file+'.writing';await writeFile(tmp,JSON.stringify(record,null,2)+'\n',{flag:'wx'});await rename(tmp,file)}
  }
}
