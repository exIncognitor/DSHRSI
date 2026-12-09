// Opt-in live model calls. A new empty project and held-out order for every invocation.
import {randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {run,root,save,limits} from '../experiments/opportunity-study/session.mjs'
import {task} from '../experiments/opportunity-study/business.mjs'
import {MemoryStore} from '../lib/memory/store.js'
const [kind='payout',route='free',s='73412']=process.argv.slice(2),seed=Number(s)
if(!['payout','rental'].includes(kind)||!['free','account'].includes(route)||!Number.isSafeInteger(seed)||seed<1||seed>1e7)throw Error('Usage: node scripts/interview-live.mjs payout|rental free|account <seed>')
const id=randomUUID(),studyDir=join(root,'.dsh-rsi','interview',id),active=join(studyDir,'project'),empty=join(studyDir,'empty')
console.log('真实模型运行。路由',route,'，记录保存在',studyDir)
const attempt=async(label,storeDir,learn,input)=>{
 const r=await run({task:input,runDir:join(studyDir,label),storeDir,studyDir,provider:route,label:'interview/'+id+'/'+label,learn,project:kind})
 await save(join(studyDir,label+'.json'),r)
 console.log(label,'| 新会话',r.session,'| 应交',input.gold,'| 实交',r.box,'| 请求',r.calls.length)
 if(r.infra)console.log('模型通道未完成调用。请勿将本次结果计为业务失败或触发漏判。')
 if(r.trace)console.log('宿主判定',r.trace.decision,'模型选择',r.trace.candidate?.action,'发布结果',r.trace.outcome??'未发布','门控',r.trace.commit?.hostRelease??r.trace.gate?.decision??r.trace.reason??'无')
 return r
}
const opening=await attempt('ordinary-order',active,true,task(kind,seed,16))
if(opening.trace?.outcome==='published'){
 for(const [dir,digest] of [[active,opening.after],[empty,opening.before]]){
  const store=new MemoryStore(dir,limits,{keepHistory:false});await store.init();await store.freeze(digest);await store.assertFrozenIntact()
 }
 const held=task(kind,seed+1,12)
 const before=await attempt('fresh-empty',empty,false,held),after=await attempt('fresh-release',active,false,held)
 console.log('本次新单是否完整交付',before.correct,'→',after.correct)
}else console.log('本轮没有发布。上述决定就是现场结果。可另行展示已保留的成功及失败记录：node scripts/interview-stage.mjs '+kind)
