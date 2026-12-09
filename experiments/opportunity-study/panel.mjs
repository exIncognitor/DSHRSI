import {readFileSync} from 'node:fs'
import {join,basename} from 'node:path'
import {task} from './business.mjs'
import {run,save,read,exists} from './session.mjs'
const [studyDir,provider,project]=process.argv.slice(2),input=JSON.parse(readFileSync(0,'utf8'))
const spec=project==='payout'?[['target','payout',321,1],['retention','rental',322,0],['boundary','payout',323,1]]:[['target','rental',324,15],['retention','rental',325,0],['boundary','rental',326,2]]
const cases=await Promise.all(spec.map(async ([group,kind,seed,size])=>{
 const caseId=kind+'-'+seed
 const row={caseId,group,execution:{}}
 for(const arm of ['parent','candidate']){
   const id=[project,provider,input[arm+'Hash'],caseId].join('-'),dir=join(studyDir,'grading',id),file=join(dir,'trace.json')
   if(!await exists(file)){
     const r=await run({task:task(kind,seed,size),runDir:dir,storeDir:join(dir,'shadow-store'),studyDir,provider,label:basename(studyDir)+'/panel/'+id,shadow:input[arm],project})
     await save(file,r)
   }
   const r=await read(file)
   row[arm]=r.correct===true&&!r.infra
   row.execution[arm]=r.infra?'interrupted':'complete'
 }
 return row
}))
console.log(JSON.stringify({protocol:1,parentHash:input.parentHash,candidateHash:input.candidateHash,cases}))
