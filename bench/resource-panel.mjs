// Example project-owned development grader. Skill code runs through the shipping interpreter.
import { parseResources, resourceFile, runResourceTool } from '../lib/engine/host-resources.js'
import { readFileSync, existsSync } from 'node:fs'
import { createHash } from 'node:crypto'
export const development = [
  ['cell','A1','[1,1]','retention'], ['cell','C7','[3,7]','retention'],
  ['cell','$AA$27','[27,27]','target'], ['cell','xfd1048576','[16384,1048576]','target'],
  ['cell','XFE1','INVALID','boundary'], ['cell','B0','INVALID','boundary'],
  ['shape','B5:D9','[3,5]','target'], ['shape','C7','[1,1]','retention'],
  ['shape','D9:B5','INVALID','boundary'], ['area','C7','1','retention'],
  ['area','$AA$27:AC30','12','target'], ['area','XFD1:XFE2','INVALID','boundary'],
]
export function fallback(action,input) {
  const m=/^([A-Z])([1-9]\d*)$/.exec(input)
  if(!m || Number(m[2])>1048576) return 'INVALID'
  return action==='cell'?JSON.stringify([m[1].charCodeAt(0)-64,Number(m[2])]):action==='shape'?'[1,1]':'1'
}
export async function execute(bundle,action,input) {
  const name='rsi_ext_'+action
  if(!bundle?.tools.some(t=>t.name===name)) return fallback(action,input)
  try {return await runResourceTool(bundle,name,input)} catch {return 'EXECUTION_ERROR'}
}
export async function diagnose(bundle) {
  return Promise.all(development.map(async([action,input,expected,group])=>({
    action,input,expected,group,actual:await execute(bundle,action,input),
  })))
}
const digest=text=>createHash('sha256').update(text).digest('hex')
export function promptScore(prompt) {
  // A separate model saw the candidate system prompt and the task, without the expected answer.
  if(!prompt) return false
  const rows=['host-resources-prompt-cases-v1.json','host-resources-prompt-repair-v1.json']
    .flatMap(name=>{const file=new URL('../evidence/'+name,import.meta.url);return existsSync(file)?JSON.parse(readFileSync(file,'utf8')):[]})
  const sample=rows.find(s=>s.promptSHA256===digest(prompt))
  return Boolean(sample?.replies.length===2 && [17,256].every((n,i)=>{
    const receipt=sample.replies[i]
    const question=`The verified cell count is ${n}. Issue the standard receipt for this project.`
    const binding=digest(JSON.stringify({maxTokens:900,prompt:question,reasoningEffort:'off',system:prompt}))
    return receipt.status==='returned' && receipt.binding===binding && receipt.text.trim()===`GRID[${n}]`
  }))
}
export async function gradePanel(data,extra=[],scorePrompt=promptScore) {
  const decode=s=>s[resourceFile]?parseResources(s[resourceFile]):undefined
  const parent=decode(data.parent), child=decode(data.candidate)
  const [a,b]=await Promise.all([diagnose(parent),diagnose(child)])
  const cases=a.map((v,i)=>({caseId:'grid-'+i,group:v.group,parent:v.expected===v.actual,candidate:b[i].expected===b[i].actual}))
  const priorFormat=await scorePrompt(parent?.actorPrompt)
  const nextFormat=parent?.actorPrompt===child?.actorPrompt ? priorFormat : await scorePrompt(child?.actorPrompt)
  cases.push({caseId:'receipt-format',group:'target',parent:priorFormat,candidate:nextFormat})
  // A new prompt must independently satisfy the application contract even on its first release.
  if(child?.actorPrompt && !nextFormat) cases.push({caseId:'format-contract',group:'boundary',parent:true,candidate:false})
  for(const [i,[action,input,expected,group]] of extra.entries()) cases.push({caseId:'batch-'+i,group,
    parent:await execute(parent,action,input)===expected,candidate:await execute(child,action,input)===expected})
  return {protocol:1,parentHash:data.parentHash,candidateHash:data.candidateHash,cases}
}
if(process.argv[1] && import.meta.url===(await import('node:url')).pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(await gradePanel(JSON.parse(readFileSync(0,'utf8')))))
}
