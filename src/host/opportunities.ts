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
import { manifestHash, type MemoryStore } from '../memory/store.ts'
import { TrialRefused, type DevelopmentTrial } from '../memory/trial.ts'
import { contextTerms, requestJson } from './project-resources.ts'
import { comparePanel, inspectTurn, reviewer, signals, type Panel } from './portable-review.ts'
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
  'Release semantics: a note is initially visible as a filename only and costs the next Actor a tool call to read. An edit with {"kind":"edit","actorPrompt":"..."} loads its instruction on every new project Actor. An edit with {"kind":"edit","upsert":[...]} adds or replaces executable project tools; the next Actor can discover and invoke them. An edit can combine these, remove named tools, change lookup ("description" or "typed-input"), or replace receipt. A tool is {name:"rsi_ext_name",description,source,requires:[]}. Each source is a JS function (input,skills)=>string; input is a string, and only declared dependencies are callable. The Actor invokes the tool with {use_request_json:true}. Its JS body receives the raw JSON string directly as input. Use JSON.parse(input). skills has ONLY explicitly declared project dependencies, never a use_request_json function. receipt:{tool,prefix,suffix,instruction} applies only to explicit /rsi-receipt requests. No shell, host edits, verifier edits or guarantees about actions the host cannot perform.',
  'You can author a new function even when the current library is empty. Every tool name must start with rsi_ext_ and its source must be a complete JS function expression. A proposed note or edit is only a candidate until independently graded on new inputs. A reminder that repeats the supplied contract may leave the same failure intact. Consider the actual steps a fresh Actor can take within a turn. Explain why the change can alter the failing behavior and consider prior trial outcomes. You may keep the project unchanged. The exact outer keys are "reason" and "action"; the action object contains "kind".'
].join('\n')
const edit=z.object({kind:z.literal('edit'),actorPrompt:z.string().max(4096).optional(),upsert:z.array(z.object({
  name:z.string(),description:z.string(),source:z.string(),requires:z.array(z.string()).optional()
}).strict()).max(24).optional(),remove:z.array(z.string()).max(24).optional(),lookup:z.enum(['description','typed-input']).optional(),
  receipt:z.object({tool:z.string(),prefix:z.string(),suffix:z.string(),instruction:z.string().optional()}).nullable().optional()}).strict()
const proposal=z.object({reason:z.string().trim().min(1).max(4096),action:z.discriminatedUnion('kind',[
  z.object({kind:z.literal('keep')}).strict(),z.object({kind:z.literal('note'),name:z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),text:z.string().min(1).max(4096)}).strict(),edit
])}).strict()

export function applyResourceEdit(bundle:HostResources|undefined, patch:z.infer<typeof edit>,request?:string){
  const base=bundle??{version:1 as const,tools:[],actorPrompt:''}
  const tools=new Map(base.tools.map(t=>[t.name,t]))
  for(const name of patch.remove??[])tools.delete(name)
  for(const t of patch.upsert??[])tools.set(t.name,{...t,requires:t.requires??[],...(request && requestJson(request)?{contextTerms:contextTerms(request)}:{})})
  return parseResources(JSON.stringify({...base,tools:[...tools.values()],actorPrompt:patch.actorPrompt??base.actorPrompt,
    promptTerms:patch.actorPrompt===undefined?base.promptTerms:
      request && requestJson(request)?contextTerms(request):undefined,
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
  config:EvaluationConfig,route:{provider:string,model:string}, verifierRoute=route):Promise<void>{
  const cmd=config.opportunityCommand
  if((!cmd?.length && (config.automaticReview===false || config.reviewRequests===0)) || await store.frozen())return
  const all=agent.session.snapshotEvents()
  const start=all.findLastIndex(e=>e.type==='user/message' && e.data.source.kind==='user')
  const boundary=all.findLastIndex(e=>e.type==='turn/start')
  if(start<boundary)return
  const first=all[start]
  if(first?.type!=='user/message')return
  const events=all.slice(start)
  const request=first.data.content.flatMap(b=>b.type==='text'?[b.text]:[]).join('\n')
  if(!cmd?.length && (!signals(request,events).length ||
    events.some(e=>e.type==='tool/call' && ['rsi_submit','rsi_learn','rsi_memory_commit','rsi_explore'].includes(e.data.name))))return
  // An existing release with a trusted side-effect grader owns its structured receipt path.
  if(!cmd?.length && config.hostResourceCommand?.length &&
      observedCalls(events).some(c=>c.tool.startsWith('rsi_ext_') && !c.error))return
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
    let panel:Panel|undefined
    let report:z.infer<typeof reportSchema>
    const limit=config.reviewRequests??19
    if(cmd?.length){
      report=reportSchema.parse(JSON.parse(await inspect(cmd,JSON.stringify({binding,...facts}),signal)))
    }else{
      const proof=await inspectTurn(agent,request,events,finalText,reviewer(agent,verifierRoute,signal,record,limit),record)
      if(!proof){record.decision??='wait';return}
      panel=proof.panel
      report=reportSchema.parse({binding,checks:[proof.check]})
      record.channel=proof.check.source==='final answer'?'answer':'file'
      record.proof=await store.putReport(JSON.stringify(proof))
    }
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
    // Retain one previously verified target per published release within the replay budget.
    const retained:Panel=[]
    let priorMatchingFailures=0,inspected=0
    const priorDecisions:Array<{action:unknown,outcome:unknown,gained?:number,lost?:number}>=[]
    for await(const item of await opendir(dir)){
      if(++inspected>1000)break
      if(!item.isFile()||!/^auto-[a-f0-9]{32}\.json$/.test(item.name))continue
      const old=JSON.parse(await readFile(join(dir,item.name),'utf8'))
      if(panel && old.outcome==='published' && old.proof?.sha256 && retained.length<2){
        const raw=await store.getReport(old.proof.sha256)
        if(!raw || sha256(raw)!==old.proof.sha256)throw Error('Missing retention evidence')
        const target=JSON.parse(raw).panel[0]
        if(![...panel,...retained].some(r=>r.request===target.request))retained.push({...target,group:'retention'})
      }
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
    const input=JSON.stringify({request:diagnosisRequest(request),
      ...(panel?{inputContract:'The original request is available on future calls. Runtime helpers receive its JSON string directly. Check both content and format. Prioritize the root cause of wrong content over cosmetic differences.'}:{}),priorMatchingFailures,priorDecisions:priorDecisions.slice(-8),observedToolCalls:calls,observedResults,
      turnEndedAfterTool:!facts.finalText && calls.length>0,finalText:facts.finalText,independentChecks:report.checks,
      currentResources:bundle??null,availableTaskTools:agent.ctx.tools.schemas(agent).filter(t=>!t.name.startsWith('rsi_')).slice(0,64).map(t=>({name:t.name,description:t.description.slice(0,512)}))})
    let candidate:z.infer<typeof proposal>|undefined
    let fallback:DevelopmentTrial|undefined
    const baseline=new Map<string,string>()
    const replayRecord:Record<string,unknown>={}
    if(panel){
      // Fresh target improvement is mandatory. The original failure is a separate veto,
      // never a source of promotion credit.
      panel.push({group:'boundary',request,expected:report.checks[0]!.expected!},...retained)
    }
    const remaining=()=>limit-Number(record.verificationAndReplayRequests??0)-
      Number(record.proposalRequests)-Number(replayRecord.verificationAndReplayRequests??0)
    const replayAsk=reviewer(agent,route,signal,replayRecord,limit)
    let previous=''
    for(let attempt=1;attempt<=2;attempt++){
      if(panel && remaining()<1)throw Error('Review budget exhausted')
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
          for(const tool of parsed.action.upsert??[]){
            await runResourceTool(pack,tool.name)
            const example=panel && requestJson(request)
            if(example && !pack.tools.some(other=>other.requires.includes(tool.name))){
              await runResourceTool(pack,tool.name,example)
            }
          }
        }
        candidate=parsed
      }catch(e){
        const error=(e instanceof Error?e.message:'Invalid project proposal').slice(0,2048)
        record.invalidProposal={attempt,sha256:sha256(raw),error}
        if(attempt===2)throw e
        previous='\nProject validation failed before the development trial. You may correct the proposal or choose a different action (including keep). Tool names must match ^rsi_ext_[a-z][a-z0-9_]{0,39}$ and source must be one complete JavaScript function.\n'+JSON.stringify({previous:raw.slice(0,12000),error})
        continue
      }
      if(!candidate)throw Error('No valid proposal')
      record.candidate=candidate
      const action=candidate.action
      if(action.kind==='keep'){record.outcome='kept';return}
      if(action.kind==='note'?!config.developmentCommand?.length:!config.hostResourceCommand?.length){
        if(panel && !config.requiredInspectionTool && !config.confirmationCommand?.length && config.promotionRule!=='family_sign'){
          if(record.channel==='file'){
            record.outcome='withheld';record.reason='File side effects require an isolated delivery grader';return
          }
          if(action.kind==='edit' && (action.remove?.length || action.receipt!==undefined || action.upsert?.some(t=>bundle?.tools.some(old=>old.name===t.name)))){
            record.outcome='withheld';record.reason='Existing tool or terminal behavior requires project regression coverage';return
          }
          if(remaining()<2*panel.length-baseline.size)throw Error('Review budget exhausted')
          record.replay=replayRecord
          const next=action.kind==='edit'?applyResourceEdit(bundle,action,request):bundle
          fallback=await comparePanel(replayAsk,panel,bundle,next,replayRecord,
            action.kind==='note'?action.text:undefined,baseline)
          const preview=await fallback({parent:{},candidate:{},parentHash:before,candidateHash:'preview'})
          delete replayRecord.gate
          if(attempt===1 && preview.decision!=='accept' && remaining()>=1+panel.length &&
              preview.cases.some(c=>!c.parent&&!c.candidate)){
            record.firstAttempt={candidate,comparisons:replayRecord.comparisons,decision:preview.decision}
            previous='\nThe previous proposal still failed on at least one checked input. The previous and revised Actors both failed. Reconsider your diagnosis: the content itself can fail on different inputs even when the original failure was formatting. Choose an intervention based on evidence or keep unchanged. Do not copy values. Previous proposal: '+JSON.stringify(candidate)
            fallback=undefined
            continue
          }
        }else{
          record.outcome='withheld';record.reason='No paired grader for this candidate type';return
        }
      }
      break
    }
    if(!candidate || candidate.action.kind==='keep')return
    const action=candidate.action
    signal.throwIfAborted()
    const draft=await store.openDraft(id)
    draftOpened=true
    if(draft.baseHash!==before)throw Error('Project changed during review')
    const path=action.kind==='note'?'lessons/'+action.name+'.md':resourceFile
    const content=action.kind==='note'?action.text:JSON.stringify(applyResourceEdit(bundle,action,fallback?request:undefined))
    const expectedTree=manifestHash({...draft.baseManifest,[path]:{sha256:sha256(content),bytes:Buffer.byteLength(content)}})
    await store.writeDraft(draft,path,content)
    signal.throwIfAborted()
    const committed=await store.commit(draft,{kind:'task',outcome:'FAIL',origin:id},
      fallback?{trial:fallback,expectedTree}:undefined)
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
